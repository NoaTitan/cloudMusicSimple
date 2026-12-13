import { defaultSoundQuality, normalizeChorus, type PlayerAction, type PlayMode, type Playlist, type PlaylistDetail, type PlaylistRecommendations, type Session, type Song, type SoundQuality, type TrackList } from '../shared/music.ts'
import { normalizeLyrics } from '../shared/lyrics.ts'
import { callNeteaseEndpoint, type NeteaseResult } from './netease-client.ts'
import type { LibraryCacheStore } from './library-cache.ts'
import { NetworkPlayer, type PlaybackListener, type SoundSource } from './network-player.ts'
import { ServiceError } from './player.ts'
import { communitySessionFile } from './session-file.ts'

type Json = Record<string, unknown>
type Result = NeteaseResult
const record = (data: unknown): Json => data && typeof data === 'object' && !Array.isArray(data) ? data as Json : {}
const list = (data: unknown) => Array.isArray(data) ? data as unknown[] : []
const string = (data: unknown) => typeof data === 'string' ? data : undefined
const number = (data: unknown) => typeof data === 'number' && Number.isFinite(data) ? data : undefined
const idOf = (data: unknown) => /^(?!0$)\d{1,20}$/.test(String(data)) ? String(data) : undefined

function mediaUrl(value: unknown, audio = false) {
  try {
    const url = new URL(String(value))
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) return
    const netease = /(^|\.)music\.(126\.net|163\.com)$/.test(url.hostname)
    const cdn = /^m\d+(c)?\.music\.126\.net$/.test(url.hostname)
    if (!(audio ? cdn : netease)) return
    url.protocol = 'https:'
    return url.href
  } catch { /* An absent or foreign resource is unavailable. */ }
}

export function sessionCookie(result: Result) {
  const source = result.cookie?.length ? result.cookie.join(';') : string(record(result.body).cookie) ?? ''
  const values = new Map<string, string>()
  for (const pair of source.split(';')) {
    const entry = /^\s*(MUSIC_U|MUSIC_R_T|__csrf|NMTID)=([^\r\n]*)$/.exec(pair)
    if (entry?.[2]) values.set(entry[1], entry[2])
  }
  return values.has('MUSIC_U') ? [...values].map(([key, value]) => key + '=' + value).join('; ') : ''
}

export function likeParams(id: string, uid: string, liked: boolean) {
  return { id, uid, like: liked ? 'true' : 'false' } as const
}

export function communitySong(value: unknown, suppliedRights?: unknown): Song | undefined {
  const song = record(value)
  const id = idOf(song.id)
  const title = string(song.name)
  if (!id || !title) return
  const album = record(song.al ?? song.album)
  const artists = list(song.ar ?? song.artists).map(artist => string(record(artist).name)).filter(Boolean)
  const rights = record(suppliedRights ?? song.privilege)
  const cover = mediaUrl(album.picUrl ?? song.picUrl)
  const duration = number(song.dt ?? song.duration)
  const restricted = number(rights.st)
  return {
    id, title, album: string(album.name) ?? '—', artist: artists.join(' / ') || '未知歌手',
    duration: (duration ?? 0) / 1000, artwork: cover ? { url: cover } : undefined,
    availability: restricted !== undefined && restricted < 0 ? 'unavailable' : 'unknown',
  }
}

export function communitySource(value: unknown): SoundSource | undefined {
  const entry = record(value)
  if (entry.code !== 200) return
  const url = mediaUrl(entry.url, true)
  if (!url) return
  if (entry.freeTrialInfo == null) return { url }
  const trial = record(entry.freeTrialInfo)
  const start = number(trial.start)
  const end = number(trial.end)
  if (start === undefined || end === undefined || start < 0 || end <= start) return
  return { url, trial: { start, end } }
}

export function playlistItem(value: unknown): Playlist | undefined {
  const playlist = record(value)
  const id = idOf(playlist.id)
  const title = string(playlist.name)
  if (!id || !title) return
  const cover = mediaUrl(playlist.coverImgUrl ?? playlist.picUrl)
  const subscribed = typeof playlist.subscribed === 'boolean' ? playlist.subscribed : undefined
  return {
    id, title, count: number(playlist.trackCount), description: string(playlist.description), artwork: cover ? { url: cover } : undefined,
    ...(subscribed === undefined ? {} : { subscribed }),
  }
}

function playlistItems(value: unknown): Playlist[] {
  const seen = new Set<string>()
  const items: Playlist[] = []
  for (const row of list(value)) {
    const item = playlistItem(row)
    if (!item || seen.has(item.id)) continue
    seen.add(item.id)
    items.push(item)
    // Keep the first screen compact and consistent across recommendation sources.
    if (items.length === 12) break
  }
  return items
}

function errorFor(code: unknown) {
  return code === 301 || code === 401
    ? new ServiceError(401, 'AUTH', '网易云登录已失效，请重新扫码')
    : new ServiceError(502, 'UPSTREAM', '网易云请求暂时失败，请稍后重试')
}

export class CommunityMusic {
  private cookie = ''
  private account?: { id: string; profile: Session['profile']; checkedAt: number }
  private qr?: { key: string; authorization: NonNullable<Session['authorization']> }
  private expired = false
  private checking?: Promise<Session>
  private issuing?: Promise<Session>
  private generation = 0
  private restoring?: Promise<void>
  private saving: Promise<unknown> = Promise.resolve()
  private catalog = new Map<string, Song>()
  private player = new NetworkPlayer(id => this.resolveSound(id))
  private soundQuality: SoundQuality = defaultSoundQuality
  private readonly catalogLimit = 8000
  /** Playlist context for the live heart-mode queue. Cleared when the user picks another list. */
  private heart?: { playlistId: string; startId: string }
  private readonly heartStartCount = 10
  private readonly heartRefillCount = 5
  /**
   * Optional so tests and the plain browser build never touch the user's data directory by accident;
   * the desktop server injects the shared instance.
   */
  private readonly cache?: LibraryCacheStore

  constructor(cache?: LibraryCacheStore) {
    this.cache = cache
    this.player.setExtender(() => this.extendHeart())
  }

  /**
   * Cache writes are best effort and unordered with respect to the response, because the caller
   * already has the fresh data and a slow disk must not delay the interface.
   */
  private async rememberLibrary(accountId: string, patch: Parameters<LibraryCacheStore['save']>[1]) {
    if (!this.cache) return
    try { await this.cache.save(accountId, patch) }
    catch { /* A failed write only costs the next cold start its preview. */ }
  }

  private forgetLibrary() {
    if (!this.cache) return
    void this.cache.clear().catch(() => undefined)
  }

  private async call(name: string, options: Json = {}, cookie = this.cookie) {
    try {
      return await callNeteaseEndpoint(name, { ...options, cookie })
    } catch (error) {
      if (error instanceof ServiceError) throw error
      const code = record(record(error).body).code
      throw errorFor(code)
    }
  }

  private async data(name: string, options: Json = {}) {
    const generation = this.generation
    const cookie = this.cookie
    try {
      const data = record((await this.call(name, options, cookie)).body)
      if (data.code !== 200) throw errorFor(data.code)
      return data
    } catch (error) {
      if (generation === this.generation && cookie === this.cookie && error instanceof ServiceError && error.code === 'AUTH') {
        await this.clearSession(true)
      }
      throw error
    }
  }

  private async restore() {
    this.restoring ??= communitySessionFile.load().then(cookie => { this.cookie = cookie })
    await this.restoring
  }

  private async profile() {
    if (!this.account || Date.now() - this.account.checkedAt > 60 * 1000) {
      const generation = this.generation
      const info = await this.data('user_account')
      if (generation !== this.generation) throw errorFor(401)
      const profile = record(info.profile)
      const id = idOf(profile.userId ?? record(info.account).id)
      if (!id) { await this.clearSession(true); throw errorFor(401) }
      // A cached library belongs to one account; another account's data must never be shown.
      if (this.account && this.account.id !== id) this.forgetLibrary()
      this.account = {
        id, checkedAt: Date.now(), profile: {
          name: string(profile.nickname) ?? '网易云账号', avatar: mediaUrl(profile.avatarUrl),
        },
      }
    }
    return this.account
  }

  private updateSavedSession(cookie?: string) {
    const operation = this.saving.then(() => cookie ? communitySessionFile.save(cookie) : communitySessionFile.clear())
    this.saving = operation.catch(() => undefined)
    return operation
  }

  private resetSession(expired: boolean) {
    ++this.generation
    // Signing out (or losing the session) makes the cached library unusable for the next launch.
    this.forgetLibrary()
    this.cookie = ''
    this.account = undefined
    this.qr = undefined
    this.heart = undefined
    this.catalog.clear()
    this.player.reset()
    this.expired = expired
  }

  private async clearSession(expired: boolean) {
    this.resetSession(expired)
    await this.updateSavedSession().catch(() => undefined)
  }

  session(): Promise<Session> {
    this.checking ??= this.check().finally(() => { this.checking = undefined })
    return this.checking
  }

  /**
   * Read the cached library for the validated account without touching the network.
   * The account id lives in the adapter rather than in the public session contract, and the
   * renderer probe must still answer promptly when the session is gone or the file is unusable.
   */
  async startupCache() {
    if (!this.cache) return null
    try { await this.session() } catch { return null }
    const accountId = this.account?.id
    return accountId ? this.cache.load(accountId).catch(() => null) : null
  }

  /** Preload and validate the saved session during startup so the first UI check reuses the in-flight promise. */
  async warmupSession(): Promise<void> {
    await this.session().catch(() => undefined)
  }

  private async check(): Promise<Session> {
    await this.restore()
    if (this.cookie) {
      try { return { status: 'ready', profile: (await this.profile()).profile } }
      catch (error) { if (!(error instanceof ServiceError && error.code === 'AUTH')) throw error }
    }
    const qr = this.qr
    if (!qr) return { status: this.expired ? 'expired' : 'signed-out' }
    if (Date.now() >= qr.authorization.expiresAt) {
      this.qr = undefined
      this.expired = true
      return { status: 'expired' }
    }
    const result = await this.call('login_qr_check', { key: qr.key, noCookie: true }, '')
    if (this.qr !== qr) return { status: 'signed-out' }
    const code = record(result.body).code
    if (code === 803) {
      const cookie = sessionCookie(result)
      if (!cookie) throw new ServiceError(502, 'AUTH_REPLY', '网易云已确认扫码，暂未返回有效登录状态，请重新生成二维码')
      this.cookie = cookie
      this.qr = undefined
      const account = await this.profile()
      if (this.cookie === cookie) await this.updateSavedSession(cookie).catch(() => undefined)
      return { status: 'ready', profile: account.profile }
    }
    if (code === 800) {
      this.expired = true
      this.qr = undefined
      return { status: 'expired' }
    }
    if (code !== 801 && code !== 802) throw errorFor(code)
    return { status: 'authorizing', authorization: qr.authorization }
  }

  login(): Promise<Session> {
    this.issuing ??= this.issueCode().finally(() => { this.issuing = undefined })
    return this.issuing
  }

  private async issueCode(): Promise<Session> {
    await this.restore()
    if (this.cookie) return this.session()
    const generation = ++this.generation
    this.qr = undefined
    const response = record((await this.call('login_qr_key', { noCookie: true }, '')).body)
    const key = string(record(response.data).unikey)
    if (!key) throw errorFor(response.code)
    const code = record(record((await this.call('login_qr_create', { key }, '')).body).data)
    const url = string(code.qrurl)
    if (!url || !/^https:\/\/music\.163\.com\/login\?/.test(url)) throw errorFor(undefined)
    // QR rendering is only needed when authorizing; lazy-load to keep cold startup lean.
    const { default: QRCode } = await import('qrcode')
    const image = await QRCode.toDataURL(url, { errorCorrectionLevel: 'M', width: 256, margin: 4 })
    if (generation !== this.generation) return { status: 'signed-out' }
    this.qr = { key, authorization: { image, expiresAt: Date.now() + 2 * 60 * 1000 } }
    return { status: 'authorizing', authorization: this.qr.authorization }
  }

  async logout(): Promise<Session> {
    await this.restore()
    try { await this.updateSavedSession() }
    catch { throw new ServiceError(500, 'SESSION_STORE', '无法删除本机的登录记录，请重试') }
    this.resetSession(false)
    return { status: 'signed-out' }
  }

  private async requireAccount() {
    await this.restore()
    if (!this.cookie) throw errorFor(401)
    return this.profile()
  }

  private normalize(items: unknown[], privileges: unknown[] = []) {
    const rightsById = new Map(privileges.map(value => [idOf(record(value).id), value]))
    return items.map(value => communitySong(value, rightsById.get(idOf(record(value).id))))
      .filter((value): value is Song => Boolean(value))
  }

  private touchCatalog(id: string) {
    const song = this.catalog.get(id)
    if (song) {
      this.catalog.delete(id)
      this.catalog.set(id, song)
    }
    return song
  }

  private pruneCatalog(protectedIds: Iterable<string> = []) {
    if (this.catalog.size <= this.catalogLimit) return
    const keep = new Set([...this.player.queueIds(), ...protectedIds])
    for (const id of this.catalog.keys()) {
      if (this.catalog.size <= this.catalogLimit) break
      if (keep.has(id)) continue
      this.catalog.delete(id)
    }
  }

  private rememberSongs(songs: Song[], protectedIds: Iterable<string> = []) {
    for (const song of songs) {
      this.catalog.delete(song.id)
      this.catalog.set(song.id, song)
    }
    this.pruneCatalog(protectedIds)
  }

  private tracks(songs: Song[], total = songs.length): TrackList {
    this.rememberSongs(songs)
    return { songs, total, incomplete: songs.length < total }
  }

  /** Fetch only missing metadata, with bounded concurrency and stable input order. */
  private async fetchSongs(ids: string[]) {
    const found = new Map<string, Song>()
    const batches: string[][] = []
    for (let offset = 0; offset < ids.length; offset += 200) batches.push(ids.slice(offset, offset + 200))
    let cursor = 0
    await Promise.all(Array.from({ length: Math.min(3, batches.length) }, async () => {
      while (cursor < batches.length) {
        const batch = batches[cursor++]
        const result = await this.data('song_detail', { ids: batch.join(',') })
        for (const song of this.normalize(list(result.songs), list(result.privileges))) found.set(song.id, song)
      }
    }))
    return found
  }

  private async ensureTracks(ids: string[]) {
    const unique = [...new Set(ids)]
    const missing = unique.filter(id => !this.catalog.has(id))
    if (!missing.length) return
    const found = await this.fetchSongs(missing)
    this.rememberSongs([...found.values()], unique)
  }

  async daily() {
    const account = await this.requireAccount()
    const result = await this.data('recommend_songs')
    const items = list(record(result.data).dailySongs ?? result.recommend)
    const tracks = this.tracks(this.normalize(items, list(result.privileges)), items.length)
    void this.rememberLibrary(account.id, { daily: tracks })
    return tracks
  }

  async search(keyword: string) {
    await this.requireAccount()
    const result = record((await this.data('cloudsearch', { keywords: keyword, type: 1, limit: 40, offset: 0 })).result)
    const songs = this.normalize(list(result.songs))
    return this.tracks(songs)
  }

  async likedIds() {
    const account = await this.requireAccount()
    const ids = list((await this.data('likelist', { uid: account.id })).ids).map(idOf).filter((id): id is string => Boolean(id))
    void this.rememberLibrary(account.id, { likedIds: ids })
    return ids
  }

  /** Read the system playlist because the like-membership endpoint is unordered. */
  async favorite(): Promise<TrackList> {
    const found = await this.favoritePlaylist()
    if (found) {
      const ids = this.newestTrackIds(found.raw)
      const total = Math.max(ids.length, number(found.raw.trackCount) ?? 0)
      if (ids.length) return this.details(ids, total)
      if (total) throw errorFor(undefined)
    }

    // A missing index can look like an empty collection. Confirm before clearing the view.
    if ((await this.likedIds()).length) throw errorFor(undefined)
    return this.tracks([])
  }

  /** Owned liked-songs playlist. Heart mode needs its id as the recommendation context. */
  private async favoritePlaylist() {
    const account = await this.requireAccount()
    for await (const rows of this.userPlaylistPages(account.id)) {
      const system = rows.find(row => row.specialType === 5
        && idOf(row.userId ?? record(row.creator).userId) === account.id && idOf(row.id))
      const id = system ? idOf(system.id) : undefined
      if (!id) continue
      return { id, raw: record((await this.data('playlist_detail', { id })).playlist) }
    }
  }

  /** Stable ordering keeps playlist order for ties and tracks with no addition time. */
  private newestTrackIds(raw: Json) {
    const tracks = list(raw.trackIds).map(record)
    tracks.sort((a, b) => Math.max(0, number(b.at) ?? 0) - Math.max(0, number(a.at) ?? 0))
    return tracks.map(track => idOf(track.id)).filter((id): id is string => Boolean(id))
  }

  private async intelligence(id: string, playlistId: string, startId: string, count: number) {
    const result = await this.data('playmode_intelligence_list', { id, pid: playlistId, sid: startId, count })
    // The upstream list can be longer than count, so callers keep only the batch they asked for.
    return this.normalize(list(result.data).map(item => record(item).songInfo ?? item))
  }

  private takePlayable(songs: Song[], count: number, blocked: ReadonlySet<string> = new Set()) {
    const chosen: Song[] = []
    const seen = new Set(blocked)
    for (const song of songs) {
      if (song.availability === 'unavailable' || seen.has(song.id)) continue
      seen.add(song.id)
      chosen.push(song)
      if (chosen.length === count) break
    }
    return chosen
  }

  private clearHeart() {
    this.heart = undefined
    this.player.setHeart(false)
  }

  private async startHeart(snapshot: boolean) {
    const found = await this.favoritePlaylist()
    const seed = this.player.currentTrackId() ?? (found ? this.newestTrackIds(found.raw)[0] : undefined)
    if (!found || !seed) throw new ServiceError(422, 'NO_AUDIO', '红心歌曲为空，无法开始心动模式')
    const songs = this.takePlayable(await this.intelligence(seed, found.id, seed, this.heartStartCount), this.heartStartCount)
    if (!songs.length) throw new ServiceError(422, 'NO_AUDIO', '暂时没有可播放的心动推荐')
    this.heart = { playlistId: found.id, startId: seed }
    this.player.setHeart(true)
    this.rememberSongs(songs)
    try {
      const result = await this.player.act({ type: 'play-all', ids: songs.map(song => song.id) }, this.catalog, snapshot)
      this.pruneCatalog()
      return result
    } catch (error) {
      this.clearHeart()
      throw error
    }
  }

  /** A failed refill must leave the current track playing; the next boundary asks again. */
  private async extendHeart() {
    const session = this.heart
    const id = this.player.currentTrackId()
    if (!session || !id) return []
    try {
      const seen = new Set(this.player.queueIds())
      const fresh = this.takePlayable(
        await this.intelligence(id, session.playlistId, session.startId, this.heartRefillCount),
        this.heartRefillCount,
        seen,
      )
      this.rememberSongs(fresh, [...seen, ...fresh.map(song => song.id)])
      return fresh
    } catch { return [] }
  }

  async setLiked(id: string, liked: boolean) {
    const account = await this.requireAccount()
    if (!idOf(id)) throw new ServiceError(400, 'INVALID_INPUT', '曲目编号无效')
    await this.data('song_like', likeParams(id, account.id, liked))
    return { id, liked }
  }

  async setPlaylistSubscribed(id: string, subscribed: boolean) {
    await this.requireAccount()
    if (!idOf(id)) throw new ServiceError(400, 'INVALID_INPUT', '歌单编号无效')
    // String toggles keep the wrapper from injecting its stale static checkToken into the body.
    await this.data('playlist_subscribe', { id, t: subscribed ? '1' : '0' })
    return { id, subscribed }
  }

  async lyrics(id: string) {
    if (!idOf(id)) throw new ServiceError(400, 'INVALID_INPUT', '曲目编号无效')
    return normalizeLyrics(await this.data('lyric_new', { id }))
  }

  async chorus(id: string) {
    if (!idOf(id)) throw new ServiceError(400, 'INVALID_INPUT', '曲目编号无效')
    return normalizeChorus(await this.data('song_chorus', { id }))
  }

  setPlayMode(mode: PlayMode) { this.player.setPlayMode(mode) }

  /** Apply a preferred stream level; reload the current track when the choice actually changes. */
  setSoundQuality(quality: SoundQuality) {
    if (this.soundQuality === quality) return Promise.resolve()
    this.soundQuality = quality
    return this.player.reloadCurrent()
  }

  private async *userPlaylistPages(uid: string) {
    const limit = 200
    let offset = 0
    for (let page = 0; page < 10; page++) {
      const response = await this.data('user_playlist', { uid, limit, offset })
      const rows = list(response.playlist).map(record)
      yield rows
      if (rows.length === 0 || response.more !== true) break
      offset += rows.length
    }
  }

  async collected() {
    const account = await this.requireAccount()
    const all = new Map<string, Playlist>()
    for await (const rows of this.userPlaylistPages(account.id)) {
      for (const row of rows) {
        const item = playlistItem(row)
        const owner = idOf(row.userId ?? record(row.creator).userId)
        if (item && (row.subscribed === true || (owner && owner !== account.id))) all.set(item.id, item)
      }
    }
    const playlists = [...all.values()]
    void this.rememberLibrary(account.id, { playlists })
    return playlists
  }

  async discoverPlaylists(): Promise<PlaylistRecommendations> {
    await this.requireAccount()
    const [daily, personalized, highQuality] = await Promise.all([
      this.data('recommend_resource'),
      this.data('personalized', { limit: 12 }),
      this.data('top_playlist_highquality', { limit: 12 }),
    ])
    return {
      daily: playlistItems(daily.recommend),
      personalized: playlistItems(personalized.result),
      highQuality: playlistItems(highQuality.playlists),
    }
  }

  async playlist(id: string): Promise<PlaylistDetail> {
    await this.requireAccount()
    if (!idOf(id)) throw new ServiceError(400, 'INVALID_INPUT', '歌单编号无效')
    const result = await this.data('playlist_detail', { id })
    const raw = record(result.playlist)
    const playlist = playlistItem(raw)
    if (!playlist) throw new ServiceError(404, 'NOT_FOUND', '找不到这个歌单')
    const ids = list(raw.trackIds).map(value => idOf(record(value).id)).filter((item): item is string => Boolean(item))
    const details = ids.length
      ? await this.details(ids, playlist.count)
      : this.tracks(this.normalize(list(raw.tracks), list(result.privileges)), playlist.count)
    return { playlist, ...details }
  }

  private async details(ids: string[], total = ids.length): Promise<TrackList> {
    const found = await this.fetchSongs(ids)
    return this.tracks(ids.map(id => found.get(id)).filter((song): song is Song => Boolean(song)), total)
  }

  private async resolveSound(id: string) {
    await this.requireAccount()
    if (!this.catalog.has(id)) await this.ensureTracks([id])
    const song = this.touchCatalog(id)
    if (!song || song.availability === 'unavailable') throw new ServiceError(422, 'NO_AUDIO', '这首曲目暂无可播放的网易云音源')
    // song_url_v1 defaults to xeapi; this package build has no xeapi key, so force weapi.
    const reply = await this.data('song_url_v1', { id, level: this.soundQuality, crypto: 'weapi' })
    const entry = list(reply.data).find(item => idOf(record(item).id) === id)
    const audio = communitySource(entry)
    if (!audio) throw new ServiceError(422, 'NO_AUDIO', '网易云未向当前账号提供这个版本的可用音源')
    return audio
  }

  playback(queueVersion: string | null) { return this.player.poll(queueVersion) }
  setPlaybackListener(listener?: PlaybackListener) { this.player.setPlaybackListener(listener) }
  async act(action: PlayerAction, snapshot: boolean) {
    if (action.type === 'heart') return this.startHeart(snapshot)
    if (action.type === 'play' || action.type === 'play-all' || action.type === 'enqueue') await this.ensureTracks(action.ids)
    // Drop heart mode before the replacement queue is built, so the new snapshot is not refilled.
    if (action.type === 'play' || action.type === 'play-all') this.clearHeart()
    const result = await this.player.act(action, this.catalog, snapshot)
    // The new queue replaces the old one, so previously protected IDs can now be evicted.
    this.pruneCatalog()
    return result
  }
  /** Bring the player transport up while the interface is idle, so the first song starts without the spawn delay. */
  async warmup() {
    await this.player.warmup()
  }
  close() {
    this.heart = undefined
    this.player.reset()
  }
}
