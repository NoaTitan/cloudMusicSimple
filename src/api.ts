import { needsPlaybackQueue, type Playback, type PlaybackPoll, type PlaybackSnapshot } from '../shared/music'

export class ApiError extends Error {
  code: string
  constructor(message: string, code: string) {
    super(message)
    this.code = code
  }
}

/** Call the local loopback API over JSON and map connection or HTTP errors to ApiError. */
export async function api<T>(endpoint: string, body?: unknown): Promise<T> {
  const url = new URL(`/api/${endpoint}`, window.location.origin)
  try {
    const response = await fetch(url, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    const data = await response.json()
    if (!response.ok) throw new ApiError(data.message ?? '请求失败，请重试', data.code ?? 'LOCAL')
    return data
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError('无法连接本机服务，请确认应用仍在运行', 'NETWORK')
  }
}

/** Both windows recover a missed queue without importing the main Pinia store
 * into desktop lyrics. Retry HTTP once without the stale version to force a full snapshot. */
export async function readPlaybackState(current: Playback & { queueVersion?: string }) {
  if (window.desktopPlayback) return window.desktopPlayback.getSnapshot()
  if (current.queueVersion) {
    const next = await api<PlaybackPoll>(`playback?queueVersion=${encodeURIComponent(current.queueVersion)}`)
    if (!needsPlaybackQueue(current, next)) return next
  }
  return api<PlaybackSnapshot>('playback')
}
