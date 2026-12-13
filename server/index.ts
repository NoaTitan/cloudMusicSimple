import type { IncomingMessage, ServerResponse } from 'node:http'
import { defaultDesktopLyricsSettings, defaultSoundQuality, maxBackgroundBytes, parsePreferences, type DesktopLyricsSettings, type PlayerAction, type PlayMode, type Preferences, type TrackList } from '../shared/music.ts'
import { backgroundContentType, backgroundFile, type BackgroundImage } from './background-file.ts'
import { CommunityMusic } from './community.ts'
import type { PlaybackListener } from './network-player.ts'
import { libraryCache } from './library-cache.ts'
import { setSessionProtector } from './session-file.ts'
import { ServiceError } from './player.ts'
import { mergeSettings, settingsFile, type Settings } from './settings-file.ts'

export const playerHost = '127.0.0.1'
export let playerPort = 5173
export let playerOrigin = `http://${playerHost}:${playerPort}`

/** Point the API at the port the process actually listens on. */
export function setPlayerPort(port: number) {
  playerPort = port
  playerOrigin = `http://${playerHost}:${port}`
}
// The desktop server owns the only cache instance, so a browser test build cannot write the user's library.
const community = new CommunityMusic(libraryCache)
let liveOperation: Promise<unknown> = Promise.resolve()
let currentSettings: Settings = { playMode: 'loop' }
let settingsWrite: Promise<void> = Promise.resolve()
const settingsReady = settingsFile.load().then(settings => {
  currentSettings = settings
  community.setPlayMode(settings.playMode)
  // Restore the preferred stream level before any playback request can resolve a URL.
  void community.setSoundQuality(settings.preferences?.soundQuality ?? defaultSoundQuality)
}).catch(() => undefined)

function persistSettings(patch: Partial<Settings>) {
  const work = settingsWrite.catch(() => undefined).then(async () => {
    const next = mergeSettings(currentSettings, patch)
    await settingsFile.save(next)
    currentSettings = next
  })
  settingsWrite = work
  return work
}

function persistMode(mode: PlayMode) {
  void persistSettings({ playMode: mode }).catch(() => undefined)
}

/** Return a copy so window management cannot mutate the persisted settings in place. */
export async function getDesktopLyricsSettings(): Promise<DesktopLyricsSettings> {
  await settingsReady
  const settings = currentSettings.desktopLyrics ?? defaultDesktopLyricsSettings
  return { ...settings, bounds: settings.bounds ? { ...settings.bounds } : undefined }
}

/** Keep desktop lyrics writes ordered with play mode and interface preference updates. */
export async function saveDesktopLyricsSettings(settings: DesktopLyricsSettings) {
  await settingsReady
  await persistSettings({ desktopLyrics: settings })
}

export function closeAudio() { community.close() }

/** Deliver controls and mpv events immediately without increasing the fallback sampling rate. */
export function setPlaybackListener(listener?: PlaybackListener) {
  community.setPlaybackListener(listener)
}

/** Bring the player transport up while the interface is idle, so the first song starts without the spawn delay. */
export async function warmupPlayer() {
  await community.warmup()
}

/** Preload and verify the saved session while the window initializes so the first UI check completes sooner. */
export async function warmupSession() {
  await settingsReady
  await community.warmupSession()
}

// The desktop build hands over the native credential store; the Node server keeps DPAPI.
export { setSessionProtector }

/** Let the Electron main process share one playback sampler across all renderer windows. */
export async function samplePlayback(queueVersion: string | null) {
  await settingsReady
  return community.playback(queueVersion)
}

function send(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
  res.end(JSON.stringify(value))
}

async function readBody(req: IncomingMessage, tooLarge: string, limit = 65536): Promise<string> {
  let body = ''
  for await (const chunk of req) {
    body += chunk
    if (body.length > limit) throw new ServiceError(413, 'INVALID_INPUT', tooLarge)
  }
  return body
}

async function readLike(req: IncomingMessage): Promise<{ id: string; liked: boolean }> {
  let value: unknown
  try { value = JSON.parse(await readBody(req, '请求内容太大')) }
  catch (error) {
    if (error instanceof ServiceError) throw error
    throw new ServiceError(400, 'INVALID_INPUT', '喜欢请求无效')
  }
  const like = value && typeof value === 'object' ? value as { id?: unknown; liked?: unknown } : {}
  if (typeof like.id === 'string' && /^[\w-]{1,128}$/.test(like.id) && typeof like.liked === 'boolean') {
    return { id: like.id, liked: like.liked }
  }
  throw new ServiceError(400, 'INVALID_INPUT', '喜欢请求无效')
}

export async function readPlaylistSubscription(req: IncomingMessage): Promise<{ subscribed: boolean }> {
  let value: unknown
  try { value = JSON.parse(await readBody(req, '歌单收藏请求无效', 4096)) }
  catch (error) {
    if (error instanceof ServiceError) throw error
    throw new ServiceError(400, 'INVALID_INPUT', '歌单收藏请求无效')
  }
  const subscription = value && typeof value === 'object' ? value as { subscribed?: unknown } : {}
  if (typeof subscription.subscribed !== 'boolean') throw new ServiceError(400, 'INVALID_INPUT', '歌单收藏请求无效')
  return { subscribed: subscription.subscribed }
}

export async function readPreferencesBody(req: IncomingMessage): Promise<Preferences> {
  let value: unknown
  try { value = JSON.parse(await readBody(req, '界面设置请求无效', 4096)) }
  catch (error) {
    if (error instanceof ServiceError) throw error
    throw new ServiceError(400, 'INVALID_INPUT', '界面设置无效')
  }
  const preferences = parsePreferences(value)
  if (!preferences) throw new ServiceError(400, 'INVALID_INPUT', '界面设置无效')
  return preferences
}

class ImageResponse {
  readonly image: BackgroundImage
  readonly head: boolean
  readonly notModified: boolean

  constructor(image: BackgroundImage, head = false, notModified = false) {
    this.image = image
    this.head = head
    this.notModified = notModified
  }
}

const maxBackgroundBody = Math.ceil(maxBackgroundBytes * 4 / 3) + 4096

async function readBackground(req: IncomingMessage): Promise<Buffer> {
  let value: unknown
  try { value = JSON.parse(await readBody(req, '图片太大，请换一张 8 MB 以内的图片', maxBackgroundBody)) }
  catch (error) {
    if (error instanceof ServiceError) throw error
    throw new ServiceError(400, 'INVALID_INPUT', '背景图请求无效')
  }
  const data = value && typeof value === 'object' ? (value as { data?: unknown }).data : undefined
  if (typeof data !== 'string' || !data.length || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
    throw new ServiceError(400, 'INVALID_INPUT', '背景图请求无效')
  }
  return Buffer.from(data, 'base64')
}

const maxIds = 5000
const isId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value)

export async function readAction(req: IncomingMessage): Promise<PlayerAction> {
  let action
  try { action = JSON.parse(await readBody(req, '队列太大，请分批添加', 1048576)) }
  catch (error) {
    if (error instanceof ServiceError) throw error
    throw new ServiceError(400, 'INVALID_INPUT', '播放请求无效')
  }
  switch (action?.type) {
    case 'play':
    case 'play-all':
    case 'enqueue':
      if (!Array.isArray(action.ids) || !action.ids.length || !action.ids.every(isId)) break
      if (action.ids.length > maxIds) throw new ServiceError(413, 'INVALID_INPUT', `列表太大，一次最多播放 ${maxIds} 首`)
      if (action.start !== undefined && (action.type === 'enqueue' || !isId(action.start))) break
      return action
    case 'select':
      if (Number.isInteger(action.index) && action.index >= 0 && action.index < maxIds) return action
      break
    case 'seek':
      if (Number.isFinite(action.position) && action.position >= 0 && action.position <= 86400) return action
      break
    case 'mode':
      if (action.mode === 'loop' || action.mode === 'shuffle' || action.mode === 'repeat-one') return action
      break
    case 'pause':
    case 'resume':
    case 'next':
    case 'previous':
    case 'heart':
      return action
  }
  throw new ServiceError(400, 'INVALID_INPUT', '播放请求无效')
}

const trackList = (songs: TrackList['songs']): TrackList => ({ songs, total: songs.length, incomplete: false })

async function route(req: IncomingMessage): Promise<unknown> {
  const hostHeader = `${playerHost}:${playerPort}`
  if (req.headers.host !== hostHeader ||
      (req.headers.origin && req.headers.origin !== playerOrigin) ||
      (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) {
    throw new ServiceError(403, 'ORIGIN', '请通过本机播放器地址访问')
  }
  if (req.method === 'POST' && (!req.headers['content-type']?.startsWith('application/json') || req.headers.origin !== playerOrigin)) {
    throw new ServiceError(403, 'ORIGIN', '请求来源无效')
  }
  const url = new URL(req.url ?? '/', playerOrigin)
  const key = `${req.method} ${url.pathname}`
  switch (key) {
    case 'GET /api/health':
      return { app: 'cloud-music-simple' }
    case 'GET /api/preferences':
      return { preferences: currentSettings.preferences ?? null }
    case 'POST /api/preferences': {
      const preferences = await readPreferencesBody(req)
      const previousQuality = currentSettings.preferences?.soundQuality ?? defaultSoundQuality
      await persistSettings({ preferences })
      // Reload the live stream when quality changes so the new preference takes effect immediately.
      if (preferences.soundQuality !== previousQuality) {
        const work = liveOperation.then(async () => {
          await community.setSoundQuality(preferences.soundQuality)
        })
        liveOperation = work.catch(() => undefined)
        await work
      }
      return { preferences }
    }
    case 'GET /api/background':
    case 'HEAD /api/background': {
      const image = await backgroundFile.load()
      if (!image) throw new ServiceError(404, 'NOT_FOUND', '还没有设置背景图')
      const head = req.method === 'HEAD'
      const notModified = !head && req.headers['if-none-match'] === image.etag
      return new ImageResponse(image, head, notModified)
    }
    case 'POST /api/background': {
      const image = await backgroundFile.save(await readBackground(req))
      return { type: image.type, bytes: image.data.length, etag: image.etag }
    }
    case 'POST /api/background/clear':
      await backgroundFile.clear()
      return { ok: true }
    case 'GET /api/session':
      return community.session()
    case 'GET /api/startup-cache':
      // Read-only probe for the renderer's first paint; an absent entry is a normal answer.
      return { cache: await community.startupCache() }
    case 'POST /api/session/login':
      return community.login()
    case 'POST /api/session/logout':
      return community.logout()
    case 'GET /api/playback':
      return community.playback(url.searchParams.get('queueVersion'))
    case 'POST /api/playback':
    case 'POST /api/playback/control': {
      const action = await readAction(req)
      const snapshot = key === 'POST /api/playback'
      if (!snapshot && action.type !== 'seek') {
        throw new ServiceError(400, 'INVALID_INPUT', '此接口仅用于进度控制')
      }
      const work = liveOperation.then(() => community.act(action, snapshot))
      liveOperation = work.catch(() => undefined)
      const result = await work
      if (action.type === 'mode') persistMode(action.mode)
      return result
    }
    case 'GET /api/likes':
      return { ids: await community.likedIds() }
    case 'POST /api/likes': {
      const like = await readLike(req)
      return community.setLiked(like.id, like.liked)
    }
    case 'GET /api/lyrics':
      return community.lyrics(url.searchParams.get('id') ?? '')
    case 'GET /api/chorus':
      return community.chorus(url.searchParams.get('id') ?? '')
    case 'GET /api/daily':
      return community.daily()
    case 'GET /api/favorites':
      return community.favorite()
    case 'GET /api/playlists':
      return community.collected()
    case 'GET /api/discover/playlists':
      return community.discoverPlaylists()
    case 'GET /api/search': {
      const query = (url.searchParams.get('q') ?? '').trim().slice(0, 100)
      return query ? community.search(query) : trackList([])
    }
  }
  const subscription = /^\/api\/playlists\/([\w-]{1,128})\/subscription$/.exec(url.pathname)
  if (req.method === 'POST' && subscription) {
    const { subscribed } = await readPlaylistSubscription(req)
    return community.setPlaylistSubscribed(subscription[1], subscribed)
  }
  const match = /^\/api\/playlists\/([\w-]{1,128})$/.exec(url.pathname)
  if (req.method === 'GET' && match) return community.playlist(match[1])
  throw new ServiceError(404, 'NOT_FOUND', '找不到这个页面或歌单')
}

export async function serveApi(req: IncomingMessage, res: ServerResponse) {
  try {
    await settingsReady
    const value = await route(req)
    if (value instanceof ImageResponse) {
      const headers = {
        'Content-Type': backgroundContentType(value.image.type),
        'Cache-Control': 'no-cache',
        'ETag': value.image.etag,
        'X-Content-Type-Options': 'nosniff',
      }
      if (value.notModified) {
        res.writeHead(304, headers).end()
        return
      }
      res.writeHead(200, { ...headers, 'Content-Length': value.image.data.length })
      if (!value.head) res.end(value.image.data)
      else res.end()
      return
    }
    send(res, 200, value)
  } catch (error) {
    if (error instanceof ServiceError) send(res, error.status, { code: error.code, message: error.message })
    else send(res, 500, { code: 'LOCAL', message: '本机播放器请求失败，请稍后重试' })
  }
}
