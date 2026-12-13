import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'
import { emptyPlayback, maxBackgroundBytes, mergePlaybackSnapshot, needsPlaybackQueue, playbackPosition, type LibraryCache, type Lyrics, type Playback, type PlaybackPoll, type PlaybackSnapshot, type PlayerAction, type Playlist, type PlaylistDetail, type PlaylistRecommendations, type Preferences, type Session, type Song, type SongChorus, type SoundQuality, type TrackList } from '../shared/music'
import { PlaybackActions, type PlaybackAction } from './playback-actions'
import { ApiError, api, readPlaybackState } from './api'
import { PageCache } from './page-cache'
import { defaultPreferences, preferencesKey, readPreferences } from './preferences'
import { mark, markPageSettled, markSessionSettled } from './startup-trace'

export { ApiError, api }

type Control = Extract<PlayerAction, { type: 'seek' }>

export const useMusic = defineStore('music', () => {
  const preferences = ref(readPreferences({ getItem: key => localStorage.getItem(key) }))
  const session = ref<Session>({ status: 'signed-out' })
  const playback = shallowRef<Playback & { queueVersion?: string }>(emptyPlayback())
  const pendingSong = shallowRef<Song | null>(null)
  const playbackClock = ref(Date.now())
  const position = computed(() => playbackPosition(playback.value, playbackClock.value, Boolean(pendingSong.value)))
  const playlists = ref<Playlist[]>([])
  // Recommendation and detail responses can be older than a local subscription change.
  const playlistSubscriptions = ref(new Map<string, boolean>())
  const pendingPlaylistIds = ref(new Set<string>())
  const playlistError = ref('')
  let playlistMutation = 0
  const playerError = ref('')
  const accountError = ref('')
  const libraryError = ref('')
  // A reactive Set avoids copying the full like list on every membership update.
  const liked = ref(new Set<string>())
  const likeError = ref('')
  const likesRevision = ref(0)
  const pendingLikes = new Set<string>()
  const playerBusy = ref(false)
  const actions = new PlaybackActions()
  let duringAction: PlaybackPoll | undefined
  const accountBusy = ref(false)
  const background = ref('')
  const backgroundBusy = ref(false)
  const backgroundError = ref('')
  const authenticated = computed(() => session.value.status === 'ready')
  const needsAuthorization = computed(() => !authenticated.value)
  const currentSongId = computed(() => playback.value.song?.id)
  const playingSongId = computed(() => playback.value.playing ? currentSongId.value : undefined)
  let revision = 0
  let sessionRevision = 0
  // One cached library read per session; cleared whenever the session ends.
  let libraryCacheSeeded = false
  let playbackRequest = false
  let unsubscribeDesktopPlayback: (() => void) | undefined
  let sessionRequest = false
  let preferencesRevision = 0
  let preferencesSaving = false
  let pendingPreferences: Preferences | null = null
  let preferencesFlush = Promise.resolve()
  const queuedControls = new Map<Control['type'], { action: Control; version: number }>()
  const sendingControls = new Set<Control['type']>()
  // Bound both entry count and payload size so large playlists or lyrics cannot grow indefinitely.
  const pages = new PageCache<TrackList | PlaylistDetail>({
    maxEntries: 12,
    maxWeight: 20_000,
    weightOf: page => page.songs.length,
  })
  const lyricPages = new PageCache<Lyrics>({
    maxEntries: 48,
    maxWeight: 20_000,
    weightOf: lyrics => lyrics.lines.length,
  })
  const chorusPages = new PageCache<SongChorus>({
    maxEntries: 64,
    maxWeight: 256,
    weightOf: chorus => Math.max(1, chorus.segments.length),
  })
  const recommendationPages = new PageCache<PlaylistRecommendations>({
    maxEntries: 4,
    maxWeight: 200,
    weightOf: playlists => playlists.daily.length + playlists.personalized.length + playlists.highQuality.length,
  })

  function cachePreferences() {
    try { localStorage.setItem(preferencesKey, JSON.stringify(preferences.value)) }
    catch { /* The running session keeps its settings when browser storage is unavailable. */ }
  }

  /** Coalesce preference writes so a later change cannot be overwritten by an in-flight older payload. */
  function queuePreferencesSave() {
    pendingPreferences = { ...preferences.value }
    if (preferencesSaving) return preferencesFlush
    preferencesSaving = true
    preferencesFlush = (async () => {
      while (pendingPreferences) {
        const next = pendingPreferences
        pendingPreferences = null
        try { await api<{ preferences: Preferences }>('preferences', next) }
        catch { /* The local cache keeps the setting available for this run. */ }
      }
    })().finally(() => {
      preferencesSaving = false
      if (pendingPreferences) void queuePreferencesSave()
    })
    return preferencesFlush
  }

  async function loadPreferences() {
    const version = preferencesRevision
    try {
      const result = await api<{ preferences: Preferences | null }>('preferences')
      if (version !== preferencesRevision) return
      if (result.preferences) {
        preferences.value = result.preferences
        cachePreferences()
      } else {
        void queuePreferencesSave()
      }
    } catch { /* Keep the cached preferences when the local service is unavailable. */ }
  }

  function setPreference<K extends keyof typeof defaultPreferences>(key: K, value: typeof defaultPreferences[K]) {
    preferencesRevision++
    preferences.value[key] = value
    cachePreferences()
    void queuePreferencesSave()
  }

  /** Persist the preferred stream level and wait so the server can reload the current track. */
  async function setSoundQuality(quality: SoundQuality) {
    if (preferences.value.soundQuality === quality) return
    preferencesRevision++
    preferences.value.soundQuality = quality
    cachePreferences()
    try {
      await queuePreferencesSave()
      await readPlayback()
    } catch (error) {
      if (error instanceof ApiError && error.code === 'AUTH') expire()
      else playerError.value = error instanceof Error ? error.message : '音质设置失败'
    }
  }

  function clearLikes() {
    liked.value = new Set()
    likeError.value = ''
    pendingLikes.clear()
  }

  function expire() {
    revision++
    actions.clear()
    playerBusy.value = false
    pendingSong.value = null
    duringAction = undefined
    // The cached library belonged to the session that just ended; seeding it again would show another account.
    libraryCacheSeeded = false
    pages.clear()
    lyricPages.clear()
    chorusPages.clear()
    recommendationPages.clear()
    clearLikes()
    session.value = { status: 'expired' }
    playlists.value = []
    playlistSubscriptions.value.clear()
    pendingPlaylistIds.value.clear()
    playlistError.value = ''
    libraryError.value = ''
    playback.value = emptyPlayback()
  }

  function readPage(endpoint: string) {
    if (!authenticated.value) return
    return pages.read(endpoint)
  }

  function loadPage(endpoint: string, force: boolean) {
    return pages.load(endpoint, () => api<TrackList | PlaylistDetail>(endpoint), force)
  }

  function readDiscoverPlaylists() {
    if (!authenticated.value) return
    return recommendationPages.read('discover')
  }

  function loadDiscoverPlaylists(force = false) {
    return recommendationPages.load('discover', () => api<PlaylistRecommendations>('discover/playlists'), force)
  }

  function loadLyrics(id: string, force = false) {
    return lyricPages.load('lyrics:' + id, () => api<Lyrics>(`lyrics?id=${encodeURIComponent(id)}`), force)
  }

  function loadChorus(id: string, force = false) {
    return chorusPages.load('chorus:' + id, () => api<SongChorus>(`chorus?id=${encodeURIComponent(id)}`), force)
  }

  async function loadPlaylists() {
    if (!authenticated.value) return
    const version = revision
    const mutation = playlistMutation
    libraryError.value = ''
    try {
      const items = await api<Playlist[]>('playlists')
      // A subscription change during this read is newer than the server response.
      if (version === revision && mutation === playlistMutation) {
        playlists.value = items
        playlistSubscriptions.value.clear()
        // Marks the real network round trip, which is what the cold-start probe measures.
        mark('playlists-loaded')
      }
    } catch (error) {
      if (version !== revision) return
      if (error instanceof ApiError && error.code === 'AUTH') expire()
      else libraryError.value = error instanceof Error ? error.message : '未能加载收藏歌单'
    }
  }

  function isPlaylistSubscribed(id: string, reported?: boolean) {
    const override = playlistSubscriptions.value.get(id)
    if (override !== undefined) return override
    if (reported !== undefined) return reported
    return playlists.value.some(playlist => playlist.id === id)
  }

  async function setPlaylistSubscribed(id: string, next: boolean, playlist?: Playlist) {
    if (!authenticated.value || pendingPlaylistIds.value.has(id)) return false
    pendingPlaylistIds.value.add(id)
    playlistMutation++
    const version = revision
    const previousOverride = playlistSubscriptions.value.get(id)
    const previousIndex = playlists.value.findIndex(item => item.id === id)
    const previousPlaylist = playlists.value[previousIndex]
    playlistSubscriptions.value.set(id, next)
    playlistError.value = ''
    if (next) {
      if (playlist && previousIndex < 0) playlists.value.unshift({ ...playlist, subscribed: true })
    } else if (previousIndex >= 0) {
      playlists.value.splice(previousIndex, 1)
    }
    try {
      await api<{ id: string; subscribed: boolean }>(`playlists/${encodeURIComponent(id)}/subscription`, { subscribed: next })
      if (version !== revision) return false
      // The next detail visit should read the authoritative server state.
      pages.delete(`playlists/${id}`)
      return true
    } catch (error) {
      if (version !== revision) return false
      if (previousOverride === undefined) playlistSubscriptions.value.delete(id)
      else playlistSubscriptions.value.set(id, previousOverride)
      if (previousIndex >= 0) {
        if (!playlists.value.some(item => item.id === id) && previousPlaylist) {
          playlists.value.splice(Math.min(previousIndex, playlists.value.length), 0, previousPlaylist)
        }
      } else {
        playlists.value = playlists.value.filter(item => item.id !== id)
      }
      if (error instanceof ApiError && error.code === 'AUTH') expire()
      else playlistError.value = error instanceof Error ? error.message : '歌单收藏操作失败'
      return false
    } finally {
      pendingPlaylistIds.value.delete(id)
    }
  }

  async function loadLikes() {
    if (!authenticated.value) return
    const version = revision
    try {
      const result = await api<{ ids: string[] }>('likes')
      if (version === revision) {
        liked.value = new Set(result.ids)
        // Its own mark: playlists and likes are separate requests with separate costs.
        mark('likes-loaded')
      }
    } catch (error) {
      if (version !== revision) return
      if (error instanceof ApiError && error.code === 'AUTH') expire()
      else likeError.value = error instanceof Error ? error.message : '无法读取喜欢列表'
    }
  }

  async function setLiked(id: string, next: boolean) {
    if (!authenticated.value || pendingLikes.has(id)) return
    pendingLikes.add(id)
    const version = revision
    const previous = liked.value.has(id)
    if (next) liked.value.add(id)
    else liked.value.delete(id)
    likeError.value = ''
    try {
      await api<{ id: string; liked: boolean }>('likes', { id, liked: next })
      if (version !== revision) return
      pages.delete('favorites')
      likesRevision.value++
    } catch (error) {
      if (version !== revision) return
      if (previous) liked.value.add(id)
      else liked.value.delete(id)
      if (error instanceof ApiError && error.code === 'AUTH') expire()
      else likeError.value = error instanceof Error ? error.message : '喜欢操作失败'
    } finally {
      pendingLikes.delete(id)
    }
  }

  /**
   * Paint the library from the last run before the network answers.
   * The daily page is written as an expired entry so the music page shows it and still refreshes,
   * and a failed refresh keeps it instead of falling back to an empty list.
   */
  function seedLibraryCache(cache: LibraryCache) {
    // One read per session; later refreshes must see the server's truth, not a stale local copy.
    if (libraryCacheSeeded) return
    libraryCacheSeeded = true
    const version = revision
    if (cache.playlists.length) playlists.value = cache.playlists
    if (cache.likedIds.length) liked.value = new Set(cache.likedIds)
    if (cache.daily?.songs.length) pages.seed('daily', cache.daily)
    // A cache hit is not a network load, so it keeps its own name and cannot be mistaken for one.
    if (version === revision) mark('library-cache-seeded')
  }

  /** Ask the desktop server for the previous run's library; the browser build simply has none. */
  async function readLibraryCache() {
    if (!authenticated.value) return
    try {
      const result = await api<{ cache: LibraryCache | null }>('startup-cache')
      if (result.cache) seedLibraryCache(result.cache)
    } catch { /* Without a cache the session load below still fills the same reactive state. */ }
  }

  async function refreshSession() {
    if (sessionRequest || accountBusy.value) return
    sessionRequest = true
    const version = revision
    const request = sessionRevision
    try {
      const result = await api<Session>('session')
      if (version !== revision || request !== sessionRevision) return
      const wasReady = session.value.status === 'ready'
      if (wasReady && result.status !== 'ready') expire()
      else session.value = result
      accountError.value = ''
      // A signed-out launch has no library to wait for; the session check alone settles it.
      if (result.status !== 'ready') {
        // Without a session every page is already showing its final placeholder, so the opening
        // route has nothing left to render. Settling both keeps the idle signal off the loading path.
        markSessionSettled()
        markPageSettled()
      }
      if (!wasReady && result.status === 'ready') {
        mark('session-ready')
        // Cache first, then the normal refresh: a failed network call keeps the cached library on screen.
        await readLibraryCache()
        // Each helper marks its own request and swallows its own failure, so the signal still settles offline.
        await Promise.all([loadPlaylists(), loadLikes()])
        markSessionSettled()
      }
    } catch (error) {
      if (version === revision && request === sessionRevision) accountError.value = error instanceof Error ? error.message : '无法检查登录状态'
    } finally { sessionRequest = false }
  }

  async function connect() {
    if (accountBusy.value) return
    accountBusy.value = true
    sessionRevision++
    accountError.value = ''
    const version = revision
    try {
      const result = await api<Session>('session/login', {})
      if (version !== revision) return
      session.value = result
      if (result.status === 'ready') await Promise.all([loadPlaylists(), loadLikes()])
    } catch (error) {
      if (version === revision) {
        session.value = { status: 'signed-out' }
        accountError.value = error instanceof Error ? error.message : '无法开始扫码授权'
      }
    } finally { accountBusy.value = false }
  }

  function applyPlaybackSnapshot(next: PlaybackPoll, current = playback.value) {
    if (next.sampledAt < current.sampledAt) return
    if (needsPlaybackQueue(current, next)) {
      // A seek can discard the only packet carrying a new queue. Request one full copy.
      void readPlayback()
      return
    }
    if (next.error && next.error !== current.error) playerError.value = next.error
    playback.value = mergePlaybackSnapshot(current, next)
  }

  /** Electron windows share the main-process sampler; browser mode keeps the HTTP fallback. */
  function syncDesktopPlayback(visible: boolean) {
    const desktop = window.desktopPlayback
    if (!desktop) return false
    desktop.setVisible(visible)
    if (!visible || !authenticated.value) return true
    if (!unsubscribeDesktopPlayback) {
      unsubscribeDesktopPlayback = desktop.onPlaybackChanged(next => {
        if (!authenticated.value || sendingControls.has('seek')) return
        // file-loaded can beat the HTTP response even if it was emitted afterwards.
        if (playerBusy.value) duringAction = next
        else applyPlaybackSnapshot(next)
      })
    }
    void readPlayback()
    return true
  }

  function disconnectDesktopPlayback() {
    unsubscribeDesktopPlayback?.()
    unsubscribeDesktopPlayback = undefined
    window.desktopPlayback?.setVisible(false)
  }

  async function readPlayback() {
    if (!authenticated.value || playerBusy.value || playbackRequest || sendingControls.has('seek')) return
    const version = revision
    const playbackVersion = playback.value
    playbackRequest = true
    try {
      const now = await readPlaybackState(playbackVersion)
      // Keep the queue and version together, and discard samples overtaken by user controls.
      if (version === revision && playbackVersion === playback.value && !playerBusy.value && !sendingControls.has('seek')) {
        applyPlaybackSnapshot(now, playbackVersion)
      }
    } catch (error) {
      if (version !== revision) return
      if (error instanceof ApiError && error.code === 'AUTH') expire()
      else playerError.value = error instanceof Error ? error.message : '无法读取播放状态'
    } finally { playbackRequest = false }
  }

  /** The visible app owns the single clock used by the timeline and lyrics. */
  function tickPlayback() {
    playbackClock.value = Date.now()
  }

  async function sendControl(action: Control) {
    const type = action.type
    queuedControls.set(type, { action, version: revision })
    if (sendingControls.has(type)) return
    sendingControls.add(type)
    try {
      for (let next = queuedControls.get(type); next; next = queuedControls.get(type)) {
        queuedControls.delete(type)
        if (next.version !== revision) continue
        try {
          await api<{ ok: true }>('playback/control', next.action)
        } catch (error) {
          if (next.version !== revision || queuedControls.has(type)) continue
          if (error instanceof ApiError && error.code === 'AUTH') expire()
          else playerError.value = error instanceof Error ? error.message : '播放控制失败'
        }
      }
    } finally {
      sendingControls.delete(type)
    }
  }

  function seekTo(position: number) {
    if (!playback.value.song || playerBusy.value) return
    playerError.value = ''
    playback.value = { ...playback.value, position, sampledAt: Date.now() }
    void sendControl({ type: 'seek', position })
  }

  function previewSong(action: PlayerAction) {
    const { queue, index, mode: playMode, heart } = playback.value
    if ((playMode !== 'loop' && playMode !== 'repeat-one') || !queue.length || index < 0) return undefined
    // Heart mode does not wrap, so the pending title must not flash a track from the other end.
    if (heart && action.type === 'previous' && index <= 0) return undefined
    if (heart && action.type === 'next' && index >= queue.length - 1) return undefined
    const offset = action.type === 'next' ? 1 : action.type === 'previous' ? -1 : 0
    return offset ? queue[(index + offset + queue.length) % queue.length] : undefined
  }

  function startHeart() {
    // The server answers with an auth expiry; the player notice is the feedback for this button.
    if (!authenticated.value) {
      playerError.value = '请先登录网易云'
      return
    }
    return act({ type: 'heart' })
  }

  async function runAction(action: PlaybackAction, latest: () => boolean) {
    try {
      const state = await api<PlaybackSnapshot>('playback', action)
      if (!latest()) return false
      playback.value = mergePlaybackSnapshot(playback.value, state)
      if (state.error) playerError.value = state.error
      return true
    } catch (error) {
      if (!latest()) return false
      if (error instanceof ApiError && error.code === 'AUTH') expire()
      else playerError.value = error instanceof Error ? error.message : '播放操作失败'
      return false
    }
  }

  async function act(action: PlaybackAction, song?: Song) {
    if (actions.busy && action.type !== 'play' && action.type !== 'play-all' && action.type !== 'select') return false
    const version = revision
    playerBusy.value = true
    playerError.value = ''
    pendingSong.value = song ?? previewSong(action) ?? null
    if (pendingSong.value) {
      queuedControls.delete('seek')
      // Bound the browser timing buffer to the most recent choice, even during rapid skips.
      const start = performance.now()
      const choice = pendingSong.value
      requestAnimationFrame(() => {
        if (pendingSong.value !== choice && playback.value.song?.id !== choice.id) return
        performance.clearMeasures('playback-ui-ms')
        performance.measure('playback-ui-ms', { start })
      })
    }
    const succeeded = await actions.submit(action, playback.value.queue, runAction)
    if (version !== revision || actions.busy) return false
    pendingSong.value = null
    playerBusy.value = false
    const event = duringAction
    duringAction = undefined
    if (event && (!succeeded || (event.queueVersion === playback.value.queueVersion && event.song?.id === playback.value.song?.id))) {
      applyPlaybackSnapshot(event)
    }
    return succeeded
  }

  async function disconnect() {
    if (accountBusy.value) return
    if (playback.value.playing) await act({ type: 'pause' })
    accountBusy.value = true
    sessionRevision++
    accountError.value = ''
    const version = revision
    try {
      const result = await api<Session>('session/logout', {})
      if (version !== revision) return
      expire()
      session.value = result
    } catch (error) {
      if (version === revision) accountError.value = error instanceof Error ? error.message : '退出失败'
    } finally { accountBusy.value = false }
  }

  function readFileAsBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => {
        const result = String(reader.result)
        resolve(result.slice(result.indexOf(',') + 1))
      }
      reader.onerror = () => reject(new ApiError('无法读取这张图片', 'INVALID_INPUT'))
      reader.readAsDataURL(file)
    })
  }

  async function loadBackground() {
    try {
      // Probe metadata only; the versioned URL performs the single actual image load.
      const response = await fetch(new URL('/api/background', window.location.origin), { method: 'HEAD', cache: 'no-store' })
      const etag = response.headers.get('etag')
      background.value = response.ok ? `/api/background?v=${encodeURIComponent(etag ?? Date.now())}` : ''
    } catch { background.value = '' }
  }

  async function uploadBackground(file: File) {
    if (backgroundBusy.value) return
    backgroundBusy.value = true
    backgroundError.value = ''
    try {
      if (file.size > maxBackgroundBytes) throw new ApiError('图片太大，请换一张 8 MB 以内的图片', 'INVALID_INPUT')
      const saved = await api<{ type: string; etag: string }>('background', { data: await readFileAsBase64(file) })
      background.value = `/api/background?v=${encodeURIComponent(saved.etag ?? Date.now())}`
    } catch (error) {
      backgroundError.value = error instanceof Error ? error.message : '背景图上传失败'
    } finally { backgroundBusy.value = false }
  }

  async function clearBackground() {
    if (backgroundBusy.value) return
    backgroundBusy.value = true
    backgroundError.value = ''
    try {
      await api<{ ok: true }>('background/clear', {})
      background.value = ''
    } catch (error) {
      backgroundError.value = error instanceof Error ? error.message : '无法恢复默认背景'
    } finally { backgroundBusy.value = false }
  }

  return {
    preferences, session, playback, pendingSong, position, tickPlayback, currentSongId, playingSongId, playlists, playerError, accountError, libraryError,
    playlistSubscriptions, pendingPlaylistIds, playlistError, isPlaylistSubscribed, setPlaylistSubscribed,
    liked, likeError, likesRevision, playerBusy, accountBusy, authenticated, needsAuthorization, expire, setPreference, setSoundQuality, loadPreferences,
    readPage, loadPage, readDiscoverPlaylists, loadDiscoverPlaylists, loadLyrics, loadChorus, loadPlaylists, loadLikes, setLiked, refreshSession, connect, disconnect, readPlayback, syncDesktopPlayback, disconnectDesktopPlayback, act, startHeart, seekTo,
    background, backgroundBusy, backgroundError, loadBackground, uploadBackground, clearBackground,
  }
})
