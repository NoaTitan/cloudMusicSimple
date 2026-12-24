import assert from 'node:assert/strict'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { test, type TestContext } from 'node:test'
import { emptyPlayback, normalizeChorus, parseSoundQuality, playbackPosition, prefersReducedMotion, type PlayMode, type Song } from '../shared/music.ts'
import { CommunityMusic, communitySong, communitySource, likeParams, playlistItem, sessionCookie } from '../server/community.ts'
import { playerHost, playerOrigin, playerPort, readAction, readPlaylistSubscription, readPreferencesBody, serveApi } from '../server/index.ts'
import type { MpvEvent } from '../server/mpv.ts'
import { heartQueueLimit, NetworkPlayer } from '../server/network-player.ts'
import { playableTracks, PlayOrder, ServiceError } from '../server/player.ts'
import { mergeSettings, parseSettings } from '../server/settings-file.ts'
import { defaultPreferences, preferencesKey, readPreferences } from '../src/preferences.ts'

const songs: Song[] = Array.from({ length: 4 }, (_, index) => ({
  id: 'song-' + (index + 1),
  title: '曲目 ' + (index + 1),
  artist: '歌手',
  album: '专辑',
  duration: 32,
  availability: 'available',
}))
const ids = songs.map(song => song.id)

test('playback position interpolates only while playing and clamps to duration', () => {
  const playback = { ...emptyPlayback(), position: 5, duration: 20, sampledAt: 1000, playing: true }
  assert.equal(playbackPosition(playback, 3500), 7.5)
  assert.equal(playbackPosition(playback, 20_000), 20)
  assert.equal(playbackPosition({ ...playback, playing: false }, 3500), 5)
  assert.equal(playbackPosition({ ...playback, buffering: true }, 3500), 5)
  assert.equal(playbackPosition(playback, 3500, true), 0)
})

function createPlayer(count = songs.length, mode?: PlayMode, queueLimit?: number) {
  const catalog = new Map(songs.slice(0, count).map(song => [song.id, song]))
  let emit: (event: MpvEvent) => void = () => {}
  const mpv = {
    started: true,
    async send(command: (string | number | boolean)[]) {
      return command[0] === 'get_property'
        ? { 'time-pos': 5, duration: 32, pause: false, 'paused-for-cache': false }[String(command[1])]
        : undefined
    },
    close() {},
  }
  const player = new NetworkPlayer(
    async () => ({ url: 'https://m701.music.126.net/fixture.mp3' }),
    event => { emit = event; return mpv },
    mode,
    queueLimit,
  )
  return { player, catalog, emit: (event: MpvEvent) => emit(event) }
}

test('unplayable entries are filtered without losing valid queue ordering', () => {
  const [song, other] = songs
  const catalog = new Map([[song.id, song], [other.id, { ...other, availability: 'unavailable' as const }]])
  assert.deepEqual(playableTracks([other.id, song.id], catalog), [song])
  assert.throws(() => playableTracks([other.id], catalog), (error: unknown) => error instanceof ServiceError && error.code === 'NO_AUDIO')
})

test('community results normalize playlist track metadata and upstream restrictions', () => {
  const entry = {
    id: 141, name: '曲目', dt: 155000,
    artists: [{ name: '歌手' }], album: { name: '专辑', picUrl: 'http://p2.music.126.net/image.jpg' },
  }
  const song = communitySong(entry)
  assert.ok(song)
  assert.equal(song.duration, 155)
  assert.equal(song.availability, 'unknown')
  assert.equal(song.artwork?.url, 'https://p2.music.126.net/image.jpg')
  assert.equal(communitySong(entry, { st: -200 })?.availability, 'unavailable')
  assert.equal(communitySong({ ...entry, id: '../../bad' }), undefined)
})

test('saved preferences survive reload, with safe defaults for corrupt or unavailable storage', () => {
  const written = { performanceMode: true, backgroundVeil: 35, sidebarCollapsed: true, showTranslation: true, soundQuality: 'exhigh' as const }
  assert.deepEqual(readPreferences({ getItem: key => key === preferencesKey ? JSON.stringify(written) : null }), written)
  assert.deepEqual(readPreferences({ getItem: () => '{"volume":900,"performanceMode":"true"}' }), defaultPreferences)
  assert.deepEqual(readPreferences({ getItem: () => '{"opaque":true,"reducedMotion":true}' }), { ...defaultPreferences, performanceMode: true })
  assert.deepEqual(readPreferences({ getItem: () => '{"opaque":true,"performanceMode":false}' }), defaultPreferences)
  assert.deepEqual(readPreferences({ getItem: () => '{"reducedMotion":true,"performanceMode":false}' }), defaultPreferences)
  assert.equal(readPreferences({ getItem: () => '{"showTranslation":true}' }).showTranslation, true)
  assert.equal(readPreferences({ getItem: () => '{"showTranslation":"true"}' }).showTranslation, false)
  assert.equal(readPreferences({ getItem: () => '{"soundQuality":"lossless"}' }).soundQuality, 'lossless')
  assert.equal(readPreferences({ getItem: () => '{"soundQuality":"dolby"}' }).soundQuality, defaultPreferences.soundQuality)
  assert.deepEqual(readPreferences({ getItem: () => '{"backgroundVeil":500}' }), { ...defaultPreferences, backgroundVeil: 80 })
  assert.deepEqual(readPreferences({ getItem: () => '{"backgroundVeil":"40"}' }), defaultPreferences)
  assert.deepEqual(readPreferences({ getItem: () => 'bad json' }), defaultPreferences)
  assert.deepEqual(readPreferences({ getItem: () => { throw new Error('storage disabled') } }), defaultPreferences)
})

test('performance mode and system preferences both reduce motion', () => {
  assert.equal(prefersReducedMotion(defaultPreferences), false)
  assert.equal(prefersReducedMotion(defaultPreferences, true), true)
  assert.equal(prefersReducedMotion({ ...defaultPreferences, performanceMode: true }), true)
})

test('preference requests normalize valid values and reject invalid bodies', async () => {
  const request = (value: unknown) => ({
    async *[Symbol.asyncIterator]() { yield JSON.stringify(value) },
  }) as unknown as IncomingMessage
  const written = { performanceMode: true, backgroundVeil: 35, sidebarCollapsed: true, showTranslation: true, soundQuality: 'hires' as const }
  const invalid = (error: unknown) => error instanceof ServiceError && error.code === 'INVALID_INPUT'
  assert.deepEqual(await readPreferencesBody(request(written)), written)
  assert.deepEqual(await readPreferencesBody(request({ opaque: true, reducedMotion: true })), { ...defaultPreferences, performanceMode: true })
  assert.deepEqual(await readPreferencesBody(request({ performanceMode: false, opaque: true })), defaultPreferences)
  assert.deepEqual(await readPreferencesBody(request({ backgroundVeil: 500 })), { ...defaultPreferences, backgroundVeil: 80 })
  await assert.rejects(readPreferencesBody(request(null)), invalid)
  await assert.rejects(readPreferencesBody(request('bad')), invalid)
})

test('QR response keeps the session cookies and drops all Set-Cookie attributes', () => {
  assert.equal(sessionCookie({ cookie: ['MUSIC_U=fixture; Path=/; HttpOnly', '__csrf=check; Domain=.music.163.com'] }),
    'MUSIC_U=fixture; __csrf=check')
  assert.equal(sessionCookie({ body: { cookie: '__csrf=only' } }), '')
})

test('chorus responses keep valid regions and drop malformed times', () => {
  assert.deepEqual(normalizeChorus({
    code: 200,
    chorus: [{ id: 347230, startTime: 68324, endTime: 93611 }],
  }), { segments: [{ start: 68.324, end: 93.611 }] })
  assert.deepEqual(normalizeChorus({
    data: [
      { id: 1, startTime: 1000, endTime: 2000 },
      { id: 2, startTime: 5000, endTime: 4000 },
      { id: 3, startTime: 'bad', endTime: 9000 },
    ],
  }), { segments: [{ start: 1, end: 2 }] })
  assert.deepEqual(normalizeChorus(null), { segments: [] })
  assert.deepEqual(normalizeChorus({ chorus: 'bad' }), { segments: [] })
})

test('audio accepts authorized NetEase CDN responses and retains trial boundaries', () => {
  const url = 'http://m701.music.126.net/fixture.mp3'
  assert.deepEqual(communitySource({ code: 200, url, freeTrialInfo: { start: 35, end: 65 } }), {
    url: 'https://m701.music.126.net/fixture.mp3', trial: { start: 35, end: 65 },
  })
  assert.equal(communitySource({ code: 403, url }), undefined)
  assert.equal(communitySource({ code: 200, url: 'https://example.com/demo.mp3' }), undefined)
  assert.equal(communitySource({ code: 200, url, freeTrialInfo: { start: 35 } }), undefined)
})

test('an mpv event that lands during a playback sample is never overwritten by that sample', async () => {
  const song = songs[0]
  const catalog = new Map([[song.id, song]])
  const properties: Record<string, unknown> = { 'time-pos': 12, duration: 32, pause: false, 'paused-for-cache': false }
  let emit: (event: MpvEvent) => void = () => {}
  let release: () => void = () => {}
  const sampled = new Promise<void>(resolve => { release = resolve })
  const mpv = {
    started: true,
    async send(command: (string | number | boolean)[]) {
      if (command[0] !== 'get_property') return undefined
      await sampled
      return properties[String(command[1])]
    },
    close() {},
  }
  const player = new NetworkPlayer(
    async () => ({ url: 'https://m701.music.126.net/fixture.mp3' }),
    event => { emit = event; return mpv },
  )

  await player.act({ type: 'play-all', ids: [song.id] }, catalog, true)
  emit({ event: 'file-loaded' })
  const sample = player.read()
  emit({ event: 'end-file', reason: 'error' })
  release()
  const state = await sample

  assert.equal(state.song?.id, song.id)
  assert.equal(state.playing, false)
  assert.equal(state.error, '网易云音源未能播放，请重试或切歌')
})

test('a cache pause after file-loaded resumes on the next sample without a second file-loaded event', async () => {
  let emit: (event: MpvEvent) => void = () => {}
  let waiting = true
  const player = new NetworkPlayer(async () => ({ url: 'https://m701.music.126.net/fixture.mp3' }), event => {
    emit = event
    return {
      started: true,
      async send(command) {
        if (command[0] === 'get_property') {
          return { 'time-pos': waiting ? 4 : 6, duration: 32, pause: false, 'paused-for-cache': waiting }[String(command[1])]
        }
      },
      close() {},
    }
  })
  await player.act({ type: 'play-all', ids: [songs[0].id] }, new Map([[songs[0].id, songs[0]]]), true)
  assert.equal((await player.read()).position, 0)
  emit({ event: 'file-loaded' })
  assert.equal((await player.read()).buffering, true)
  waiting = false
  const next = await player.read()
  assert.equal(next.buffering, false)
  assert.equal(next.position, 6)
})

test('like requests send the string flag the community module expects', () => {
  assert.deepEqual(likeParams('347230', '42', true), { id: '347230', uid: '42', like: 'true' })
  assert.deepEqual(likeParams('347230', '42', false), { id: '347230', uid: '42', like: 'false' })
})

test('playlist normalization accepts recommendation covers and rejects malformed entries', () => {
  assert.deepEqual(playlistItem({
    id: 1,
    name: '推荐歌单',
    picUrl: 'http://p1.music.126.net/recommend.jpg',
    trackCount: 12,
  }), {
    id: '1',
    title: '推荐歌单',
    count: 12,
    description: undefined,
    artwork: { url: 'https://p1.music.126.net/recommend.jpg' },
  })
  assert.deepEqual(playlistItem({
    id: 2,
    name: '精品歌单',
    coverImgUrl: 'https://p2.music.126.net/highquality.jpg',
    description: '精选',
    trackCount: 0,
  }), {
    id: '2',
    title: '精品歌单',
    count: 0,
    description: '精选',
    artwork: { url: 'https://p2.music.126.net/highquality.jpg' },
  })
  assert.equal(playlistItem({ id: 'bad', name: '无效' }), undefined)
  assert.equal(playlistItem({ id: 3 }), undefined)
  assert.equal(playlistItem({ id: 3, name: '无封面', picUrl: 'https://example.com/cover.jpg' })?.artwork, undefined)
  assert.equal(playlistItem({ id: 4, name: '已收藏', subscribed: true })?.subscribed, true)
  assert.equal(playlistItem({ id: 5, name: '未收藏', subscribed: false })?.subscribed, false)
  assert.equal(playlistItem({ id: 6, name: '未知状态' })?.subscribed, undefined)
})

test('playlist subscription requests use string toggles to avoid stale body tokens', async t => {
  const calls: Array<[string, Record<string, unknown>]> = []
  const community = communityFixture(t, (name, options) => {
    calls.push([name, options])
    return { code: 200 }
  })
  assert.deepEqual(await community.setPlaylistSubscribed('123', true), { id: '123', subscribed: true })
  assert.deepEqual(await community.setPlaylistSubscribed('123', false), { id: '123', subscribed: false })
  assert.deepEqual(calls, [
    ['playlist_subscribe', { id: '123', t: '1' }],
    ['playlist_subscribe', { id: '123', t: '0' }],
  ])
  await assert.rejects(() => community.setPlaylistSubscribed('bad', true), error => error instanceof ServiceError && error.code === 'INVALID_INPUT')
})

test('playlist subscription bodies accept booleans and reject malformed values', async () => {
  const request = (value: unknown) => ({
    async *[Symbol.asyncIterator]() { yield JSON.stringify(value) },
  }) as unknown as IncomingMessage
  const invalid = (error: unknown) => error instanceof ServiceError && error.code === 'INVALID_INPUT'
  assert.deepEqual(await readPlaylistSubscription(request({ subscribed: true })), { subscribed: true })
  assert.deepEqual(await readPlaylistSubscription(request({ subscribed: false })), { subscribed: false })
  await assert.rejects(readPlaylistSubscription(request({ subscribed: 'true' })), invalid)
  await assert.rejects(readPlaylistSubscription(request(null)), invalid)
})

test('playlist subscription route forwards validated state to the community adapter', async t => {
  const calls: Array<[string, boolean]> = []
  t.mock.method(CommunityMusic.prototype, 'setPlaylistSubscribed', async (id: string, subscribed: boolean) => {
    calls.push([id, subscribed])
    return { id, subscribed }
  })
  const request = (value: unknown) => ({
    method: 'POST',
    url: '/api/playlists/123/subscription',
    headers: { host: `${playerHost}:${playerPort}`, origin: playerOrigin, 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() { yield JSON.stringify(value) },
  }) as unknown as IncomingMessage
  const response = () => {
    const state = { status: 0, body: Buffer.alloc(0) }
    const stream = {
      writeHead(status: number) { state.status = status; return stream },
      end(chunk?: unknown) { state.body = chunk ? Buffer.from(chunk as Uint8Array) : Buffer.alloc(0); return stream },
    } as unknown as ServerResponse
    return { stream, state }
  }

  const accepted = response()
  await serveApi(request({ subscribed: true }), accepted.stream)
  assert.equal(accepted.state.status, 200)
  assert.deepEqual(JSON.parse(accepted.state.body.toString()), { id: '123', subscribed: true })
  assert.deepEqual(calls, [['123', true]])

  const rejected = response()
  await serveApi(request({ subscribed: 'true' }), rejected.stream)
  assert.equal(rejected.state.status, 400)
  assert.deepEqual(calls, [['123', true]])
})

test('discover playlists aggregate first-screen recommendations in source order', async t => {
  const calls: Array<[string, Record<string, unknown>]> = []
  const daily = Array.from({ length: 14 }, (_, index) => ({
    id: index + 1,
    name: `每日 ${index + 1}`,
    picUrl: 'http://p1.music.126.net/daily.jpg',
  }))
  const community = communityFixture(t, (name, options) => {
    calls.push([name, options])
    switch (name) {
      case 'recommend_resource':
        return { recommend: daily }
      case 'personalized':
        assert.equal(options.limit, 12)
        return { result: [
          { id: 101, name: '个性 1', picUrl: 'http://p1.music.126.net/p1.jpg' },
          { id: 101, name: '重复', picUrl: 'http://p1.music.126.net/p1.jpg' },
          { id: 102, name: '个性 2', picUrl: 'http://p1.music.126.net/p2.jpg' },
        ] }
      case 'top_playlist_highquality':
        assert.equal(options.limit, 12)
        return { playlists: [{ id: 201, name: '精品', coverImgUrl: 'https://p2.music.126.net/hq.jpg' }] }
      default:
        assert.fail(`Unexpected upstream endpoint: ${name}`)
    }
  })

  const result = await community.discoverPlaylists()
  assert.deepEqual(calls.map(([name]) => name), ['recommend_resource', 'personalized', 'top_playlist_highquality'])
  assert.deepEqual(result.daily.map(item => item.id), daily.slice(0, 12).map(item => String(item.id)))
  assert.deepEqual(result.personalized.map(item => item.id), ['101', '102'])
  assert.deepEqual(result.highQuality.map(item => item.id), ['201'])
})

test('discover playlists require an account and propagate upstream failures', async t => {
  const unauthenticated = new CommunityMusic()
  const unauthenticatedTransport = unauthenticated as unknown as {
    requireAccount(): Promise<{ id: string }>
  }
  t.mock.method(unauthenticatedTransport, 'requireAccount', async () => {
    throw new ServiceError(401, 'AUTH', '网易云登录已失效')
  })
  await assert.rejects(() => unauthenticated.discoverPlaylists(), error => error instanceof ServiceError && error.code === 'AUTH')

  const community = communityFixture(t, name => {
    if (name === 'personalized') throw new ServiceError(502, 'UPSTREAM', '网易云请求暂时失败')
    return {}
  })
  await assert.rejects(() => community.discoverPlaylists(), error => error instanceof ServiceError && error.code === 'UPSTREAM')
})

function communityFixture(t: TestContext, data: (name: string, options: Record<string, unknown>) => unknown) {
  const community = new CommunityMusic()
  // Stub transport and authentication so the public favorites flow can run without an account.
  const transport = community as unknown as {
    data(name: string, options: Record<string, unknown>): Promise<unknown>
    requireAccount(): Promise<{ id: string }>
  }
  t.mock.method(transport, 'requireAccount', async () => ({ id: '42' }))
  t.mock.method(transport, 'data', async (name: string, options: Record<string, unknown>) => data(name, options))
  return community
}

test('favorites use the owned system playlist and preserve addition order across detail batches', async t => {
  const older = Array.from({ length: 199 }, (_, index) => ({ id: index + 10, at: 50 }))
  const trackIds = [
    { id: 1 }, { id: 2, at: 100 }, { id: 3, at: 900 }, { id: 4, at: 900 }, { id: 5, at: 0 },
    ...older, { id: 6, at: 1000 },
  ]
  const requested: string[][] = []
  const community = communityFixture(t, (name, options) => {
    switch (name) {
      case 'user_playlist':
        assert.equal(options.uid, '42')
        if (options.offset === 0) return { more: true, playlist: [{ id: 7, specialType: 5, userId: 99 }] }
        assert.equal(options.offset, 1)
        return { more: false, playlist: [{ id: 8, specialType: 5, creator: { userId: 42 } }] }
      case 'playlist_detail':
        assert.equal(options.id, '8')
        return { playlist: { trackIds, trackCount: trackIds.length } }
      case 'song_detail': {
        const batch = String(options.ids).split(',')
        requested.push(batch)
        return { songs: batch.toReversed().map(id => ({ id, name: `曲目 ${id}` })) }
      }
      default:
        assert.fail(`Unexpected upstream endpoint: ${name}`)
    }
  })

  const result = await community.favorite()
  const expected = [6, 3, 4, 2, ...older.map(track => track.id), 1, 5].map(String)
  assert.deepEqual(requested, [expected.slice(0, 200), expected.slice(200)])
  assert.deepEqual(result.songs.map(song => song.id), expected)
  assert.equal(result.total, expected.length)
  assert.equal(result.incomplete, false)
})

test('favorites distinguish an empty account from a missing system playlist or track index', async t => {
  const upstreamError = (error: unknown) => error instanceof ServiceError && error.code === 'UPSTREAM'
  const replies: Record<string, unknown> = { user_playlist: { playlist: [] }, likelist: { ids: [] } }
  const community = communityFixture(t, name => replies[name])

  assert.deepEqual(await community.favorite(), { songs: [], total: 0, incomplete: false })
  replies.likelist = { ids: [1] }
  await assert.rejects(() => community.favorite(), upstreamError)
  replies.user_playlist = { playlist: [{ id: 8, specialType: 5, userId: 42 }] }
  replies.playlist_detail = { playlist: { trackCount: 1 } }
  await assert.rejects(() => community.favorite(), upstreamError)
})

test('playlist detail batches run with bounded concurrency and preserve track order', async t => {
  const ids = Array.from({ length: 500 }, (_, index) => String(index + 1))
  let active = 0
  let maximum = 0
  const community = communityFixture(t, (name, options) => {
    if (name === 'playlist_detail') return { playlist: { id: 8, name: '大型歌单', trackIds: ids.map(id => ({ id })), trackCount: ids.length } }
    assert.equal(name, 'song_detail')
    active++
    maximum = Math.max(maximum, active)
    return new Promise(resolve => setTimeout(() => {
      active--
      const batch = String(options.ids).split(',')
      resolve({ songs: batch.toReversed().map(id => ({ id, name: `曲目 ${id}` })) })
    }, 5))
  })

  const result = await community.playlist('8')
  assert.equal(maximum, 3)
  assert.deepEqual(result.songs.map(song => song.id), ids)
})

test('the track catalog is LRU bounded and always protects active queue IDs', async t => {
  const items = Array.from({ length: 8001 }, (_, index) => ({ id: index + 1, name: `曲目 ${index + 1}` }))
  const community = communityFixture(t, name => {
    assert.equal(name, 'recommend_songs')
    return { data: { dailySongs: items } }
  })
  const internals = community as unknown as {
    catalog: Map<string, Song>
    player: { queueIds(): string[] }
  }
  t.mock.method(internals.player, 'queueIds', () => ['1'])

  await community.daily()
  assert.equal(internals.catalog.size, 8000)
  assert.equal(internals.catalog.has('1'), true)
  assert.equal(internals.catalog.has('2'), false)
  assert.equal(internals.catalog.has('8001'), true)
})

test('playback refetches metadata evicted from the bounded catalog', async t => {
  const requested: string[] = []
  const community = communityFixture(t, (name, options) => {
    assert.equal(name, 'song_detail')
    const batch = String(options.ids).split(',')
    requested.push(...batch)
    return { songs: batch.map(id => ({ id, name: `曲目 ${id}` })) }
  })
  const internals = community as unknown as {
    player: { act(action: unknown, catalog: Map<string, Song>, snapshot: boolean): Promise<unknown> }
  }
  t.mock.method(internals.player, 'act', async (_action: unknown, catalog: Map<string, Song>) => {
    assert.equal(catalog.has('99'), true)
    return { ok: true }
  })

  assert.deepEqual(await community.act({ type: 'play-all', ids: ['99'] }, false), { ok: true })
  assert.deepEqual(requested, ['99'])
})

test('saved settings preserve supported play modes and fall back to list loop for invalid content', () => {
  assert.deepEqual(parseSettings('{"playMode":"shuffle"}'), { playMode: 'shuffle' })
  assert.deepEqual(parseSettings('{"playMode":"repeat-one"}'), { playMode: 'repeat-one' })
  assert.deepEqual(parseSettings('{"playMode":"loop"}'), { playMode: 'loop' })
  assert.deepEqual(parseSettings('{"playMode":"order"}'), { playMode: 'loop' })
  assert.deepEqual(parseSettings('{}'), { playMode: 'loop' })
  assert.deepEqual(parseSettings('bad json'), { playMode: 'loop' })
})

test('saved settings preserve preferences when play mode and interface settings change', () => {
  const preferences = { performanceMode: true, backgroundVeil: 35, sidebarCollapsed: true, showTranslation: true, soundQuality: 'exhigh' as const }
  const settings = { playMode: 'shuffle' as const, preferences }
  assert.deepEqual(parseSettings(JSON.stringify(settings)), settings)
  assert.deepEqual(parseSettings('{"playMode":"loop","preferences":"bad"}'), { playMode: 'loop' })
  assert.deepEqual(mergeSettings(settings, { playMode: 'loop' }), { playMode: 'loop', preferences })
  const updated = { ...preferences, backgroundVeil: 60 }
  assert.deepEqual(mergeSettings(settings, { preferences: updated }), { playMode: 'shuffle', preferences: updated })
})

test('shuffle order maintains an index-to-position map across rebuilds, appends and resets', () => {
  const order = new PlayOrder('shuffle')
  order.reset(1000)
  order.setMode('shuffle', 10)
  const internals = order as unknown as { order: number[]; positions: Map<number, number> }
  assert.equal(internals.positions.size, 1000)
  for (const [index, position] of internals.positions) assert.equal(internals.order[position], index)

  order.append(500)
  assert.equal(internals.positions.size, 1500)
  for (const [index, position] of internals.positions) assert.equal(internals.order[position], index)
  order.reset(2)
  assert.equal(internals.positions.size, 0)
})

test('list loop wraps to the first track when the queue ends', async () => {
  const { player, catalog, emit } = createPlayer(2)
  await player.act({ type: 'play-all', ids: ids.slice(0, 2) }, catalog, true)
  emit({ event: 'file-loaded' })
  emit({ event: 'end-file', reason: 'eof' })
  assert.equal((await player.act({ type: 'pause' }, catalog, true)).song?.id, ids[1])
  emit({ event: 'end-file', reason: 'eof' })
  assert.equal((await player.act({ type: 'pause' }, catalog, true)).song?.id, ids[0])
})

test('network playback follows the play mode on natural end and a mode change keeps the current track', async () => {
  const { player, catalog, emit } = createPlayer(3)
  await player.act({ type: 'play-all', ids: ids.slice(0, 3) }, catalog, true)
  emit({ event: 'file-loaded' })
  emit({ event: 'end-file', reason: 'eof' })
  const looped = await player.act({ type: 'pause' }, catalog, true)
  assert.equal(looped.song?.id, ids[1])

  const switched = await player.act({ type: 'mode', mode: 'shuffle' }, catalog, true)
  assert.equal(switched.mode, 'shuffle')
  assert.equal(switched.song?.id, ids[1])

  emit({ event: 'end-file', reason: 'eof' })
  const shuffled = await player.act({ type: 'pause' }, catalog, true)
  assert.notEqual(shuffled.song?.id, ids[1])
  assert.ok(ids.slice(0, 3).includes(shuffled.song?.id ?? ''))
})

test('single repeat replays the current track on natural end while manual controls still change tracks', async () => {
  const { player, catalog, emit } = createPlayer(3, 'repeat-one')
  await player.act({ type: 'play-all', ids: ids.slice(0, 3) }, catalog, true)
  emit({ event: 'file-loaded' })
  emit({ event: 'end-file', reason: 'eof' })

  const repeated = await player.act({ type: 'pause' }, catalog, true)
  assert.equal(repeated.mode, 'repeat-one')
  assert.equal(repeated.song?.id, ids[0])
  assert.equal(repeated.index, 0)

  const next = await player.act({ type: 'next' }, catalog, true)
  assert.equal(next.song?.id, ids[1])
  assert.equal((await player.act({ type: 'previous' }, catalog, true)).song?.id, ids[0])

  emit({ event: 'end-file', reason: 'eof' })
  assert.equal((await player.act({ type: 'pause' }, catalog, true)).song?.id, ids[0])
})

test('playback polls reuse a queue version until the queue is replaced, appended to or reset', async () => {
  const { player, catalog, emit } = createPlayer()
  const empty = await player.poll(null)
  assert.deepEqual(empty.queue, [])
  const started = await player.act({ type: 'play-all', ids: ids.slice(0, 2) }, catalog, true)
  assert.ok('queueVersion' in started)
  assert.notEqual(started.queueVersion, empty.queueVersion)
  assert.deepEqual(started.queue?.map(song => song.id), ids.slice(0, 2))
  emit({ event: 'file-loaded' })

  // The next track can start with no intervening renderer poll, as in the tray.
  emit({ event: 'end-file', reason: 'eof' })
  await player.act({ type: 'pause' }, catalog, false)
  const tick = await player.poll(started.queueVersion)
  assert.equal(tick.song?.id, ids[1])
  assert.equal(tick.queueVersion, started.queueVersion)
  assert.equal('queue' in tick, false)
  assert.deepEqual((await player.poll(null)).queue, started.queue)

  await player.act({ type: 'enqueue', ids: [ids[2]] }, catalog, false)
  const appended = await player.poll(tick.queueVersion)
  assert.notEqual(appended.queueVersion, tick.queueVersion)
  assert.deepEqual(appended.queue?.map(song => song.id), ids.slice(0, 3))
  assert.equal('queue' in await player.poll(appended.queueVersion), false)

  player.reset()
  const cleared = await player.poll(appended.queueVersion)
  assert.notEqual(cleared.queueVersion, appended.queueVersion)
  assert.deepEqual(cleared.queue, [])
})

test('a queue change during an mpv sample returns the new queue with its version', async () => {
  const catalog = new Map(songs.map(song => [song.id, song]))
  let emit: (event: MpvEvent) => void = () => {}
  const { promise: sampling, resolve: finishSample } = Promise.withResolvers<void>()
  const player = new NetworkPlayer(
    async () => ({ url: 'https://m701.music.126.net/fixture.mp3' }),
    event => {
      emit = event
      return {
        started: true,
        async send(command) { if (command[0] === 'get_property') await sampling },
        close() {},
      }
    },
  )
  await player.act({ type: 'play-all', ids: [ids[0]] }, catalog, false)
  const before = await player.poll(null)
  emit({ event: 'file-loaded' })
  const sample = player.poll(before.queueVersion)
  await player.act({ type: 'enqueue', ids: [ids[1]] }, catalog, false)
  finishSample()
  const after = await sample
  assert.notEqual(after.queueVersion, before.queueVersion)
  assert.deepEqual(after.queue?.map(song => song.id), ids.slice(0, 2))
})

for (const action of ['select', 'reload'] as const) {
  test(`an EOF from the previous stream during ${action} resolution cannot skip the replacement`, async () => {
    const catalog = new Map(songs.map(song => [song.id, song]))
    const resolving = Promise.withResolvers<void>()
    const ready = Promise.withResolvers<void>()
    let emit: (event: MpvEvent) => void = () => {}
    let attempts = 0
    const player = new NetworkPlayer(async () => {
      if (++attempts === 2) {
        resolving.resolve()
        await ready.promise
      }
      return { url: 'https://m701.music.126.net/fixture.mp3' }
    }, event => {
      emit = event
      return { started: true, async send() {}, close() {} }
    })
    await player.act({ type: 'play-all', ids }, catalog, false)
    emit({ event: 'file-loaded' })
    const replacement = action === 'select'
      ? player.act({ type: 'select', index: 1 }, catalog, false)
      : player.reloadCurrent()
    await resolving.promise
    emit({ event: 'end-file', reason: 'eof' })
    ready.resolve()
    await replacement
    // Let the EOF job queued behind the source request run before checking the result.
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal((await player.read()).index, action === 'select' ? 1 : 0)
    assert.equal(attempts, 2)
  })
}

test('late events for a replaced mpv entry cannot finish, fail or skip the selected track', async () => {
  const catalog = new Map(songs.map(song => [song.id, song]))
  let emit: (event: MpvEvent) => void = () => {}
  let entry = 0
  const player = new NetworkPlayer(async () => ({ url: 'fixture' }), event => {
    emit = event
    return {
      started: true,
      async send(command) {
        if (command[0] !== 'loadfile') return
        // mpv can deliver both events and the command reply in a single IPC read.
        if (++entry === 1) emit({ event: 'start-file', playlist_entry_id: 1 })
        if (entry === 2) {
          emit({ event: 'file-loaded' })
          emit({ event: 'end-file', reason: 'eof', playlist_entry_id: 1 })
        }
        return { playlist_entry_id: entry }
      },
      close() {},
    }
  })
  await player.act({ type: 'play-all', ids }, catalog, false)
  await player.act({ type: 'select', index: 1 }, catalog, false)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(entry, 2)
  assert.equal((await player.read()).buffering, true)
  emit({ event: 'start-file', playlist_entry_id: 2 })
  emit({ event: 'end-file', reason: 'error', playlist_entry_id: 1 })
  emit({ event: 'file-loaded' })
  const current = await player.read()
  assert.equal(current.index, 1)
  assert.equal(current.playing, true)
  assert.equal(current.buffering, false)
  assert.equal(current.error, undefined)
  emit({ event: 'end-file', reason: 'eof', playlist_entry_id: 2 })
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal((await player.read()).index, 2)
})

test('sound quality values accept the supported stream levels only', () => {
  assert.equal(parseSoundQuality('exhigh'), 'exhigh')
  assert.equal(parseSoundQuality('jymaster'), 'jymaster')
  assert.equal(parseSoundQuality('sky'), undefined)
  assert.equal(parseSoundQuality(320000), undefined)
})

test('reloading the current stream keeps the queue index and resume position', async () => {
  const catalog = new Map(songs.map(song => [song.id, song]))
  const loads: string[] = []
  const commands: Array<(string | number | boolean)[]> = []
  let source = 'https://m701.music.126.net/standard.mp3'
  const player = new NetworkPlayer(
    async () => {
      loads.push(source)
      return { url: source }
    },
    () => ({
      started: true,
      async send(command) {
        commands.push(command)
        if (command[0] === 'get_property') {
          return { 'time-pos': 9, duration: 32, pause: false, 'paused-for-cache': false }[String(command[1])]
        }
      },
      close() {},
    }),
  )
  await player.act({ type: 'play-all', ids: [ids[0], ids[1]] }, catalog, true)
  // Seed a mid-track position so the reload path has something to restore.
  await player.act({ type: 'seek', position: 9 }, catalog, false)
  source = 'https://m701.music.126.net/exhigh.mp3'
  const reloaded = await player.reloadCurrent()
  assert.equal(reloaded.song?.id, ids[0])
  assert.equal(reloaded.index, 0)
  assert.equal(reloaded.position, 9)
  assert.equal(reloaded.playing, true)
  assert.deepEqual(loads, [
    'https://m701.music.126.net/standard.mp3',
    'https://m701.music.126.net/exhigh.mp3',
  ])
  assert.ok(commands.some(command => (
    command[0] === 'loadfile'
    && command[1] === 'https://m701.music.126.net/exhigh.mp3'
    && String(command[4] ?? '').includes('start=9')
  )))
})

test('enqueue inserts the song so the next skip plays it', async () => {
  const { player, catalog } = createPlayer(4)
  await player.act({ type: 'play-all', ids: ids.slice(0, 3) }, catalog, true)
  await player.act({ type: 'enqueue', ids: [ids[3]] }, catalog, true)
  const queued = await player.poll(null)
  assert.equal(queued.index, 0)
  assert.equal(queued.song?.id, ids[0])
  assert.deepEqual(queued.queue?.map(song => song.id), [ids[0], ids[3], ids[1], ids[2]])
  assert.equal((await player.act({ type: 'next' }, catalog, true)).song?.id, ids[3])

  await player.act({ type: 'enqueue', ids: [ids[2]] }, catalog, true)
  const again = await player.poll(null)
  assert.equal(again.song?.id, ids[3])
  assert.equal(again.queue?.[again.index + 1]?.id, ids[2])
  assert.equal((await player.act({ type: 'next' }, catalog, true)).song?.id, ids[2])
})

test('enqueue starts playback when nothing is queued', async () => {
  const { player, catalog } = createPlayer(2)
  const started = await player.act({ type: 'enqueue', ids: [ids[1]] }, catalog, true)
  assert.equal(started.song?.id, ids[1])
  assert.equal(started.index, 0)
  assert.deepEqual(started.queue.map(song => song.id), [ids[1]])
})

test('enqueue is the next shuffle step', async context => {
  context.mock.method(Math, 'random', () => 0)
  const { player, catalog } = createPlayer(4, 'shuffle')
  await player.act({ type: 'play-all', ids: ids.slice(0, 3) }, catalog, true)
  await player.act({ type: 'enqueue', ids: [ids[3]] }, catalog, true)
  assert.equal((await player.act({ type: 'next' }, catalog, true)).song?.id, ids[3])
})

test('play-all truncates to the queue limit and enqueue refuses to grow past it', async () => {
  const { player, catalog } = createPlayer(4, 'loop', 2)
  const started = await player.act({ type: 'play-all', ids }, catalog, true)
  assert.deepEqual(started.queue?.map(song => song.id), ids.slice(0, 2))
  await assert.rejects(
    player.act({ type: 'enqueue', ids: [ids[2]] }, catalog, false),
    (error: unknown) => error instanceof ServiceError && error.code === 'QUEUE_FULL' && error.status === 413,
  )
  assert.deepEqual((await player.poll(null)).queue?.map(song => song.id), ids.slice(0, 2))
})

test('catalog pruning can drop IDs once they leave the active queue', async t => {
  const items = Array.from({ length: 10 }, (_, index) => ({ id: index + 1, name: `曲目 ${index + 1}` }))
  const community = communityFixture(t, name => {
    assert.equal(name, 'recommend_songs')
    return { data: { dailySongs: items } }
  })
  const internals = community as unknown as {
    catalog: Map<string, Song>
    catalogLimit: number
    player: { queueIds(): string[] }
    pruneCatalog(protectedIds?: Iterable<string>): void
  }
  let protectedIds = ['1', '2', '3']
  t.mock.method(internals.player, 'queueIds', () => protectedIds)
  await community.daily()
  assert.equal(internals.catalog.size, 10)
  // Lower the limit after the catalog is warm so pruning reflects the current queue pins.
  internals.catalogLimit = 3
  internals.pruneCatalog()
  assert.deepEqual([...internals.catalog.keys()].sort((a, b) => Number(a) - Number(b)), ['1', '2', '3'])

  // After the queue shrinks, previously pinned IDs become eligible for eviction.
  protectedIds = ['2']
  internals.catalogLimit = 1
  internals.pruneCatalog()
  assert.deepEqual([...internals.catalog.keys()], ['2'])
})

test('shuffle plays every queued track once before reshuffling and rewinds to the previous track', async context => {
  context.mock.method(Math, 'random', () => 0.5)
  const { player, catalog } = createPlayer(4)
  await player.act({ type: 'play-all', ids }, catalog, true)
  const switched = await player.act({ type: 'mode', mode: 'shuffle' }, catalog, true)
  assert.equal(switched.mode, 'shuffle')
  assert.equal(switched.song?.id, ids[0])

  const visited = [switched.song?.id]
  for (let step = 1; step < ids.length; step++) visited.push((await player.act({ type: 'next' }, catalog, true)).song?.id)
  assert.deepEqual([...visited].sort(), [...ids].sort())
  assert.equal((await player.act({ type: 'previous' }, catalog, true)).song?.id, visited[visited.length - 2])

  const current = (await player.read()).song?.id
  assert.notEqual((await player.act({ type: 'next' }, catalog, true)).song?.id, current)
})

test('clicking a track queues the whole list and starts from that track', async () => {
  const { player, catalog } = createPlayer(4)
  const state = await player.act({ type: 'play', ids, start: ids[2] }, catalog, true)
  assert.deepEqual(state.queue.map(song => song.id), ids)
  assert.equal(state.index, 2)
  assert.equal(state.song?.id, ids[2])
  assert.equal((await player.act({ type: 'next' }, catalog, true)).song?.id, ids[3])
  assert.equal((await player.act({ type: 'previous' }, catalog, true)).song?.id, ids[2])
})

test('shuffle starts from the clicked track and still covers every queued track', async context => {
  context.mock.method(Math, 'random', () => 0.5)
  const { player, catalog } = createPlayer(4, 'shuffle')
  const state = await player.act({ type: 'play', ids, start: ids[2] }, catalog, true)
  assert.deepEqual(state.queue.map(song => song.id), ids)
  assert.equal(state.song?.id, ids[2])
  const visited = [state.song?.id]
  for (let step = 1; step < ids.length; step++) visited.push((await player.act({ type: 'next' }, catalog, true)).song?.id)
  assert.deepEqual([...visited].sort(), [...ids].sort())
})

test('selecting a queued track plays it and keeps the queue', async () => {
  const { player, catalog } = createPlayer(4)
  await player.act({ type: 'play-all', ids }, catalog, true)
  const state = await player.act({ type: 'select', index: 3 }, catalog, true)
  assert.equal(state.song?.id, ids[3])
  assert.equal(state.index, 3)
  assert.deepEqual(state.queue.map(song => song.id), ids)
  const ignored = await player.act({ type: 'select', index: 9 }, catalog, true)
  assert.equal(ignored.song?.id, ids[3])
})

test('heart mode plays recommendations from the liked playlist and stops when another list plays', async t => {
  let failRefill = false
  const intelligence: Record<string, unknown>[] = []
  const community = communityFixture(t, (name, options) => {
    switch (name) {
      case 'user_playlist':
        return { playlist: [{ id: 8, specialType: 5, userId: 42 }] }
      case 'playlist_detail':
        return { playlist: { id: 8, trackIds: [{ id: 1, at: 1 }, { id: 6, at: 9 }] } }
      case 'playmode_intelligence_list':
        intelligence.push(options)
        if (options.count === 5) {
          if (failRefill) throw new ServiceError(502, 'UPSTREAM', '网易云请求暂时失败')
          return {
            data: [
              { songInfo: { id: 6, name: '已有', ar: [{ name: '歌手' }], al: { name: '专辑' }, dt: 1000 } },
              { songInfo: { id: 9, name: '续上', ar: [{ name: '歌手' }], al: { name: '专辑' }, dt: 1000 } },
            ],
          }
        }
        return {
          data: [
            { songInfo: { id: 6, name: '新的', ar: [{ name: '歌手' }], al: { name: '专辑' }, dt: 1000 } },
            { id: 3, name: '下架', ar: [{ name: '歌手' }], al: { name: '专辑' }, dt: 2000, privilege: { st: -200 } },
            { songInfo: { id: 6, name: '重复', ar: [{ name: '歌手' }], al: { name: '专辑' }, dt: 1000 } },
            ...Array.from({ length: 12 }, (_, index) => ({
              songInfo: { id: 10 + index, name: `推荐 ${index}`, ar: [{ name: '歌手' }], al: { name: '专辑' }, dt: 1000 },
            })),
          ],
        }
      case 'song_detail':
        return { songs: String(options.ids).split(',').map(id => ({ id, name: `曲目 ${id}` })) }
      default:
        assert.fail(`Unexpected upstream endpoint: ${name}`)
    }
  })
  const internals = community as unknown as {
    heart?: { playlistId: string; startId: string }
    extendHeart(): Promise<Song[]>
    player: {
      act(action: { ids?: string[] }, catalog: Map<string, Song>): Promise<unknown>
      poll(version: string | null): Promise<{ heart: boolean }>
      queueIds(): string[]
      currentTrackId(): string | undefined
    }
  }
  let played: string[] = []
  t.mock.method(internals.player, 'act', async (action: { ids?: string[] }, catalog: Map<string, Song>) => {
    played = action.ids ?? []
    assert.equal(catalog.has('6'), true)
    assert.equal(catalog.has('3'), false)
    return { ok: true }
  })

  await community.act({ type: 'heart' }, true)
  assert.deepEqual(played, ['6', ...Array.from({ length: 9 }, (_, index) => String(10 + index))])
  assert.deepEqual(internals.heart, { playlistId: '8', startId: '6' })
  assert.equal((await internals.player.poll(null)).heart, true)
  assert.deepEqual(intelligence[0], { id: '6', pid: '8', sid: '6', count: 10 })

  t.mock.method(internals.player, 'queueIds', () => ['6'])
  t.mock.method(internals.player, 'currentTrackId', () => '6')
  assert.deepEqual((await internals.extendHeart()).map(song => song.id), ['9'])
  failRefill = true
  assert.deepEqual(await internals.extendHeart(), [])

  await community.act({ type: 'play-all', ids: ['1'] }, false)
  assert.equal(internals.heart, undefined)
  assert.equal((await internals.player.poll(null)).heart, false)
  assert.deepEqual(await internals.extendHeart(), [])
})

test('heart mode seeds from the current song and rejects an empty liked playlist', async t => {
  const intelligence: Record<string, unknown>[] = []
  const community = communityFixture(t, (name, options) => {
    if (name === 'user_playlist') return { playlist: [{ id: 8, specialType: 5, creator: { userId: 42 } }] }
    if (name === 'playlist_detail') return { playlist: { trackIds: [{ id: 4, at: 2 }] } }
    assert.equal(name, 'playmode_intelligence_list')
    intelligence.push(options)
    return { data: [{ songInfo: { id: 2, name: '正在听', ar: [{ name: '歌手' }], al: { name: '专辑' }, dt: 1000 } }] }
  })
  const internals = community as unknown as {
    heart?: { startId: string }
    player: { act(): Promise<unknown>; currentTrackId(): string | undefined }
  }
  t.mock.method(internals.player, 'currentTrackId', () => '2')
  t.mock.method(internals.player, 'act', async () => ({ ok: true }))
  await community.act({ type: 'heart' }, false)
  assert.equal(internals.heart?.startId, '2')
  assert.deepEqual(intelligence[0], { id: '2', pid: '8', sid: '2', count: 10 })

  const empty = communityFixture(t, name => {
    if (name === 'user_playlist') return { playlist: [{ id: 8, specialType: 5, userId: 42 }] }
    assert.equal(name, 'playlist_detail')
    return { playlist: { trackIds: [] } }
  })
  const emptyPlayer = empty as unknown as { player: { act(): Promise<unknown> } }
  let started = false
  t.mock.method(emptyPlayer.player, 'act', async () => { started = true; return { ok: true } })
  await assert.rejects(
    () => empty.act({ type: 'heart' }, true),
    (error: unknown) => error instanceof ServiceError && error.code === 'NO_AUDIO' && !started,
  )
})

test('heart mode appends a recommendation instead of wrapping to the first track', async () => {
  const { player, catalog, emit } = createPlayer(2)
  const extra: Song = { ...songs[0], id: 'song-extra', title: '续上' }
  let calls = 0
  player.setHeart(true)
  player.setExtender(async () => {
    calls += 1
    return [extra]
  })
  await player.act({ type: 'play-all', ids: ids.slice(0, 2) }, catalog, true)
  emit({ event: 'file-loaded' })
  emit({ event: 'end-file', reason: 'eof' })
  const middle = await player.act({ type: 'pause' }, catalog, true)
  assert.equal(middle.song?.id, ids[1])
  assert.deepEqual(middle.queue.map(song => song.id), [...ids.slice(0, 2), extra.id])
  assert.equal(middle.heart, true)

  emit({ event: 'end-file', reason: 'eof' })
  const continued = await player.act({ type: 'pause' }, catalog, true)
  assert.equal(continued.song?.id, extra.id)
  assert.equal(calls, 2)
})

test('heart mode stays on the current track at the queue head and ignores single repeat', async () => {
  const { player, catalog, emit } = createPlayer(2, 'repeat-one')
  let calls = 0
  player.setHeart(true)
  player.setExtender(async () => { calls += 1; return [] })
  await player.act({ type: 'play-all', ids: ids.slice(0, 2) }, catalog, true)
  const stayed = await player.act({ type: 'previous' }, catalog, true)
  assert.equal(stayed.song?.id, ids[0])
  assert.equal(stayed.index, 0)
  emit({ event: 'file-loaded' })
  emit({ event: 'end-file', reason: 'eof' })
  const repeated = await player.act({ type: 'pause' }, catalog, true)
  assert.equal(repeated.song?.id, ids[0])
  assert.equal(calls, 0)
})

test('a failed heart refill still moves to the next queued track', async () => {
  const { player, catalog } = createPlayer(2)
  player.setHeart(true)
  player.setExtender(async () => { throw new Error('upstream') })
  await player.act({ type: 'play-all', ids: ids.slice(0, 2) }, catalog, true)
  const next = await player.act({ type: 'next' }, catalog, true)
  assert.equal(next.song?.id, ids[1])
  assert.deepEqual(next.queue.map(song => song.id), ids.slice(0, 2))
})

test('heart mode drops tracks already heard when the window is full and then asks for more', async () => {
  const windowSongs: Song[] = Array.from({ length: heartQueueLimit }, (_, index) => ({
    id: String(index + 1),
    title: `曲目 ${index + 1}`,
    artist: '歌手',
    album: '专辑',
    duration: 30,
    availability: 'available',
  }))
  const extra: Song = { ...windowSongs[0], id: 'next', title: '续上' }
  const catalog = new Map([...windowSongs, extra].map(song => [song.id, song]))
  const player = new NetworkPlayer(
    async () => ({ url: 'https://m701.music.126.net/fixture.mp3' }),
    () => ({
      started: true,
      async send() {},
      close() {},
    }),
  )
  let seen = 0
  player.setHeart(true)
  player.setExtender(async () => {
    seen = player.queueIds().length
    return [extra]
  })
  await player.act({ type: 'play-all', ids: windowSongs.map(song => song.id) }, catalog, true)
  await player.act({ type: 'select', index: heartQueueLimit - 3 }, catalog, true)
  const advanced = await player.act({ type: 'next' }, catalog, true)
  assert.equal(seen, 3)
  assert.deepEqual(advanced.queue.map(song => song.id), [
    String(heartQueueLimit - 2),
    String(heartQueueLimit - 1),
    String(heartQueueLimit),
    extra.id,
  ])
  assert.equal(advanced.index, 1)
  assert.equal(advanced.song?.id, String(heartQueueLimit - 1))
  assert.equal(advanced.heart, true)
  assert.equal((await player.act({ type: 'previous' }, catalog, true)).index, 0)
  const head = await player.act({ type: 'previous' }, catalog, true)
  assert.equal(head.index, 0)
  assert.equal(head.song?.id, String(heartQueueLimit - 2))
})

test('playback requests accept whole lists and queue positions, and reject malformed ones', async () => {
  const request = (value: unknown) => ({
    async *[Symbol.asyncIterator]() { yield JSON.stringify(value) },
  }) as unknown as IncomingMessage
  const invalid = (error: unknown) => error instanceof ServiceError && error.code === 'INVALID_INPUT'
  assert.deepEqual(await readAction(request({ type: 'play', ids: ['1', '2', '3'], start: '2' })), { type: 'play', ids: ['1', '2', '3'], start: '2' })
  assert.deepEqual(await readAction(request({ type: 'play-all', ids: ['1'] })), { type: 'play-all', ids: ['1'] })
  assert.deepEqual(await readAction(request({ type: 'select', index: 2 })), { type: 'select', index: 2 })
  assert.deepEqual(await readAction(request({ type: 'mode', mode: 'repeat-one' })), { type: 'mode', mode: 'repeat-one' })
  assert.deepEqual(await readAction(request({ type: 'heart' })), { type: 'heart' })
  await assert.rejects(readAction(request({ type: 'play', ids: ['1'], start: 7 })), invalid)
  await assert.rejects(readAction(request({ type: 'play', ids: [] })), invalid)
  await assert.rejects(readAction(request({ type: 'enqueue', ids: ['1'], start: '1' })), invalid)
  await assert.rejects(readAction(request({ type: 'select', index: -1 })), invalid)
  await assert.rejects(readAction(request({ type: 'select', index: 1.5 })), invalid)
  await assert.rejects(readAction(request({ type: 'play', ids: Array.from({ length: 5001 }, (_, index) => String(index + 1)) })),
    (error: unknown) => error instanceof ServiceError && error.status === 413)
})

test('desktop playback events publish controls and mpv readiness without polling for every sample', async () => {
  const { player, catalog, emit } = createPlayer()
  const events: string[] = []
  player.setPlaybackListener(state => events.push([state.song?.id, state.buffering, state.queue.length].join('/')))
  await player.act({ type: 'play', ids: [songs[0].id] }, catalog, true)
  emit({ event: 'file-loaded' })
  await player.poll(null)
  assert.deepEqual(events, [songs[0].id + '/true/1', songs[0].id + '/false/1'])
  player.reset()
  assert.equal(events.at(-1), '//0')
  player.setPlaybackListener(undefined)
  player.reset()
  assert.equal(events.length, 3)
})
