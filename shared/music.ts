export type PlayMode = 'loop' | 'shuffle' | 'repeat-one'
export type Availability = 'available' | 'preview' | 'unavailable' | 'unknown'

/** Preferred NetEase stream level passed to song_url_v1; spatial formats are omitted for mpv. */
export type SoundQuality = 'standard' | 'higher' | 'exhigh' | 'lossless' | 'hires' | 'jyeffect' | 'jymaster'

export const soundQualities: readonly SoundQuality[] = [
  'standard', 'higher', 'exhigh', 'lossless', 'hires', 'jyeffect', 'jymaster',
]

export const soundQualityLabels: Record<SoundQuality, string> = {
  standard: '标准',
  higher: '较高',
  exhigh: '极高',
  lossless: '无损',
  hires: 'Hi-Res',
  jyeffect: '高清臻音',
  jymaster: '超清母带',
}

/** Match the previous hard-coded 128 kbps song_url request. */
export const defaultSoundQuality: SoundQuality = 'standard'

export function parseSoundQuality(value: unknown): SoundQuality | undefined {
  return typeof value === 'string' && (soundQualities as readonly string[]).includes(value)
    ? value as SoundQuality
    : undefined
}

export interface Preferences {
  performanceMode: boolean
  backgroundVeil: number
  sidebarCollapsed: boolean
  /** Whether the playback page shows translated lyric lines. */
  showTranslation: boolean
  /** Preferred playback stream quality for song_url_v1. */
  soundQuality: SoundQuality
}

export interface DesktopLyricsBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface DesktopLyricsSettings {
  enabled: boolean
  locked: boolean
  showTranslation: boolean
  bounds?: DesktopLyricsBounds
}

export interface DesktopLyricsState {
  open: boolean
  locked: boolean
  showTranslation: boolean
}

export const defaultDesktopLyricsSettings: DesktopLyricsSettings = {
  enabled: false,
  locked: false,
  showTranslation: false,
}

export function parseDesktopLyricsSettings(value: unknown): DesktopLyricsSettings | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const stored = value as Partial<Record<keyof DesktopLyricsSettings, unknown>>
  const raw = stored.bounds
  const bounds = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Partial<Record<keyof DesktopLyricsBounds, unknown>>
    : undefined
  const validBounds = bounds
    && [bounds.x, bounds.y, bounds.width, bounds.height].every(item => typeof item === 'number' && Number.isFinite(item))
    && Number(bounds.width) > 0 && Number(bounds.height) > 0
  return {
    enabled: stored.enabled === true,
    locked: stored.locked === true,
    showTranslation: stored.showTranslation === true,
    ...(validBounds ? {
      bounds: {
        x: Math.round(Number(bounds.x)),
        y: Math.round(Number(bounds.y)),
        width: Math.round(Number(bounds.width)),
        height: Math.round(Number(bounds.height)),
      },
    } : {}),
  }
}

export function clampDesktopLyricsSize(width: number, height: number, maxWidth: number, maxHeight: number) {
  return {
    width: Math.round(Math.max(280, Math.min(width, maxWidth, 1200))),
    height: Math.round(Math.max(120, Math.min(height, maxHeight, 360))),
  }
}

/** Keep native size adjustments out of persisted bounds so reopening cannot accumulate growth. */
export function preserveDesktopLyricsSize(requested: DesktopLyricsBounds | undefined, actual: DesktopLyricsBounds): DesktopLyricsBounds {
  return {
    x: actual.x,
    y: actual.y,
    width: requested?.width ?? actual.width,
    height: requested?.height ?? actual.height,
  }
}

export const defaultPreferences: Preferences = {
  performanceMode: false,
  backgroundVeil: 35,
  sidebarCollapsed: false,
  showTranslation: false,
  soundQuality: defaultSoundQuality,
}

export function parsePreferences(value: unknown): Preferences | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const stored = value as {
    performanceMode?: unknown
    opaque?: unknown
    reducedMotion?: unknown
    backgroundVeil?: unknown
    sidebarCollapsed?: unknown
    showTranslation?: unknown
    soundQuality?: unknown
  }
  const backgroundVeil = typeof stored.backgroundVeil === 'number' && Number.isFinite(stored.backgroundVeil)
    ? Math.min(80, Math.max(0, Math.round(stored.backgroundVeil)))
    : defaultPreferences.backgroundVeil
  // Older releases stored transparency and motion separately; either opt-in now means performance mode.
  const performanceMode = typeof stored.performanceMode === 'boolean'
    ? stored.performanceMode
    : stored.opaque === true || stored.reducedMotion === true
  return {
    performanceMode,
    backgroundVeil,
    sidebarCollapsed: stored.sidebarCollapsed === true,
    showTranslation: stored.showTranslation === true,
    soundQuality: parseSoundQuality(stored.soundQuality) ?? defaultSoundQuality,
  }
}

export function prefersReducedMotion(preferences: Preferences, systemReducedMotion = false) {
  return preferences.performanceMode || systemReducedMotion
}

export interface Artwork {
  url?: string
}

export interface Song {
  id: string
  title: string
  artist: string
  album: string
  duration: number
  artwork?: Artwork
  availability: Availability
}

export interface Playlist {
  id: string
  title: string
  description?: string
  artwork?: Artwork
  count?: number
  /** Whether the current account has collected this playlist. */
  subscribed?: boolean
}

export interface TrackList {
  songs: Song[]
  total?: number
  incomplete: boolean
}

export interface PlaylistDetail extends TrackList {
  playlist: Playlist
}

/** Last-known library written by the desktop server so a cold start can paint before the network answers. */
export interface LibraryCache {
  accountId: string
  savedAt: number
  playlists: Playlist[]
  likedIds: string[]
  daily: TrackList | null
}

/** A week-old library is no longer a useful preview of today's recommendations. */
export const libraryCacheMaxAgeMs = 7 * 24 * 60 * 60 * 1000

// Matches the id shape the loopback API accepts, so a hand-edited file cannot smuggle another value.
const cachedId = /^[\w-]{1,128}$/

function cachedArtwork(value: unknown): Artwork | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const url = (value as { url?: unknown }).url
  return typeof url === 'string' ? { url } : {}
}

function parseCachedSong(value: unknown): Song | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const song = value as Record<keyof Song, unknown>
  if (typeof song.id !== 'string' || !cachedId.test(song.id)) return
  if (typeof song.title !== 'string' || typeof song.artist !== 'string' || typeof song.album !== 'string') return
  if (typeof song.duration !== 'number' || !Number.isFinite(song.duration) || song.duration < 0) return
  if (song.availability !== 'available' && song.availability !== 'preview' && song.availability !== 'unavailable' && song.availability !== 'unknown') return
  const artwork = cachedArtwork(song.artwork)
  return {
    id: song.id, title: song.title, artist: song.artist, album: song.album, duration: song.duration,
    availability: song.availability,
    ...(artwork ? { artwork } : {}),
  }
}

function parseCachedPlaylist(value: unknown): Playlist | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const playlist = value as Record<keyof Playlist, unknown>
  if (typeof playlist.id !== 'string' || !cachedId.test(playlist.id) || typeof playlist.title !== 'string') return
  const artwork = cachedArtwork(playlist.artwork)
  const count = playlist.count
  const description = playlist.description
  const subscribed = playlist.subscribed
  // Optional fields are dropped rather than rejected when their stored type no longer matches.
  return {
    id: playlist.id, title: playlist.title,
    ...(artwork ? { artwork } : {}),
    ...(typeof count === 'number' && Number.isFinite(count) && count >= 0 ? { count } : {}),
    ...(typeof description === 'string' ? { description } : {}),
    ...(typeof subscribed === 'boolean' ? { subscribed } : {}),
  }
}

function parseCachedTrackList(value: unknown): TrackList | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const list = value as { songs?: unknown; total?: unknown; incomplete?: unknown }
  if (!Array.isArray(list.songs)) return
  const songs: Song[] = []
  for (const entry of list.songs) {
    const song = parseCachedSong(entry)
    // One malformed track would make the whole preview lie about its order and count.
    if (!song) return
    songs.push(song)
  }
  return {
    songs,
    incomplete: list.incomplete === true,
    ...(typeof list.total === 'number' && Number.isFinite(list.total) && list.total >= songs.length ? { total: list.total } : {}),
  }
}

/**
 * Strict reader for the on-disk library cache.
 * Anything that fails a type, id, or age check returns null so callers fall back to a normal load
 * instead of showing a half-valid library.
 */
export function parseLibraryCache(value: unknown, now = Date.now(), maxAgeMs = libraryCacheMaxAgeMs): LibraryCache | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const stored = value as Record<string, unknown>
  if (typeof stored.accountId !== 'string' || !cachedId.test(stored.accountId)) return null
  const savedAt = stored.savedAt
  if (typeof savedAt !== 'number' || !Number.isFinite(savedAt) || savedAt <= 0) return null
  // A timestamp ahead of the clock means the file was written by a different time base, so it is unusable.
  const age = now - savedAt
  if (age > maxAgeMs || age < -maxAgeMs) return null
  if (!Array.isArray(stored.playlists) || !Array.isArray(stored.likedIds)) return null
  const playlists: Playlist[] = []
  for (const entry of stored.playlists) {
    const playlist = parseCachedPlaylist(entry)
    if (!playlist) return null
    playlists.push(playlist)
  }
  const likedIds: string[] = []
  for (const entry of stored.likedIds) {
    if (typeof entry !== 'string' || !cachedId.test(entry)) return null
    likedIds.push(entry)
  }
  const daily = stored.daily == null ? null : parseCachedTrackList(stored.daily)
  // A present but malformed daily list would silently drop today's tracks, so it invalidates the file.
  if (stored.daily != null && !daily) return null
  return { accountId: stored.accountId, savedAt, playlists, likedIds, daily: daily ?? null }
}

export interface PlaylistRecommendations {
  daily: Playlist[]
  personalized: Playlist[]
  highQuality: Playlist[]
}

export interface LyricLine {
  timeMs?: number
  text: string
  /** Upstream translation matched to this line's playback time. */
  translation?: string
}

export interface Lyrics {
  lines: LyricLine[]
  timed: boolean
}

/** Chorus region on the progress bar, in seconds from the track start. */
export interface ChorusSegment {
  start: number
  end: number
}

export interface SongChorus {
  segments: ChorusSegment[]
}

/** Normalize /song/chorus payloads; times arrive in milliseconds. */
export function normalizeChorus(value: unknown): SongChorus {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { segments: [] }
  const body = value as { chorus?: unknown; data?: unknown }
  const rows = Array.isArray(body.chorus) && body.chorus.length
    ? body.chorus
    : Array.isArray(body.data) ? body.data : []
  const segments: ChorusSegment[] = []
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    const item = row as { startTime?: unknown; endTime?: unknown }
    const startMs = typeof item.startTime === 'number' && Number.isFinite(item.startTime) ? item.startTime : undefined
    const endMs = typeof item.endTime === 'number' && Number.isFinite(item.endTime) ? item.endTime : undefined
    if (startMs === undefined || endMs === undefined || startMs < 0 || endMs <= startMs) continue
    segments.push({ start: startMs / 1000, end: endMs / 1000 })
  }
  return { segments }
}

export interface Session {
  status: 'signed-out' | 'authorizing' | 'ready' | 'expired'
  profile?: { name: string; avatar?: string }
  authorization?: { image: string; expiresAt: number }
}

export interface Playback {
  song: Song | null
  queue: Song[]
  index: number
  position: number
  duration: number
  mode: PlayMode
  playing: boolean
  /** True while the queue is being extended by NetEase heart mode. */
  heart: boolean
  buffering?: boolean
  sampledAt: number
  error?: string
}

/** Full snapshot returned by playback actions and by clients without a current queue. */
export interface PlaybackSnapshot extends Playback {
  queueVersion: string
}

/** A poll omits the queue when the client already holds this version. */
export type PlaybackPoll = Omit<PlaybackSnapshot, 'queue'> & { queue?: Song[] }

// Check the active item in constant time. Never walk a long playlist on each tick.
function matchesQueue(current: Playback & { queueVersion?: string }, next: PlaybackPoll) {
  return next.queueVersion === current.queueVersion && next.index < current.queue.length &&
    (!next.song || (current.queue.length > 0 && (next.index < 0 || current.queue[next.index]?.id === next.song.id)))
}

/** IPC can skip the full packet during a seek. A version is valid only alongside its queue. */
export function needsPlaybackQueue(current: Playback & { queueVersion?: string }, next: PlaybackPoll) {
  return !next.queue && !matchesQueue(current, next)
}

/** Reuse stable queue and song objects when a poll only advances playback metadata. */
export function mergePlaybackSnapshot(current: Playback & { queueVersion?: string }, next: PlaybackPoll): PlaybackSnapshot {
  if (needsPlaybackQueue(current, next)) return { ...current, queueVersion: current.queueVersion ?? '' }
  // Also repair a previously truncated queue if a full packet repeats its version.
  const queue = next.queue && (!matchesQueue(current, next) || current.queue.length !== next.queue.length) ? next.queue : current.queue
  const song = next.song && current.song?.id === next.song.id && current.song.availability === next.song.availability ? current.song : next.song
  return { ...next, queue, song }
}

export type PlayerAction =
  | { type: 'play' | 'play-all'; ids: string[]; start?: string }
  | { type: 'enqueue'; ids: string[] }
  | { type: 'select'; index: number }
  | { type: 'seek'; position: number }
  | { type: 'mode'; mode: PlayMode }
  | { type: 'heart' }
  | { type: 'pause' | 'resume' | 'next' | 'previous' }

export const maxBackgroundBytes = 8 * 1024 * 1024

/** Hard cap for the live playback queue so enqueue cannot pin the catalog forever. */
export const maxQueueLength = 2000

export function playbackPosition(playback: Playback, now: number, pending = false) {
  if (pending) return 0
  const elapsed = playback.playing && playback.buffering !== true ? Math.max(0, now - playback.sampledAt) / 1000 : 0
  return Math.min(playback.duration, playback.position + elapsed)
}

export const emptyPlayback = (): Playback => ({
  song: null, queue: [], index: -1, position: 0, duration: 0,
  mode: 'loop', heart: false, playing: false, sampledAt: Date.now(),
})
