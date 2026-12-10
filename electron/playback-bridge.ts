import { emptyPlayback, mergePlaybackSnapshot, type PlaybackPoll, type PlaybackSnapshot } from '../shared/music.ts'

interface Subscriber {
  visible: boolean
  /** Last queueVersion delivered to this renderer; used to omit unchanged queues over IPC. */
  queueVersion?: string
}

interface Scheduler {
  set(callback: () => void, delay: number): unknown
  clear(handle: unknown): void
}

interface PlaybackBridgeOptions {
  sample(queueVersion: string | null): Promise<PlaybackPoll>
  send(subscriberId: number, snapshot: PlaybackPoll): void
  scheduler?: Scheduler
}

const defaultScheduler: Scheduler = {
  set: (callback, delay) => setInterval(callback, delay),
  clear: handle => clearInterval(handle as ReturnType<typeof setInterval>),
}

/** Drop the queue when this subscriber already holds the current version. */
export function playbackPollFor(snapshot: PlaybackSnapshot, knownVersion?: string): PlaybackPoll {
  if (knownVersion && knownVersion === snapshot.queueVersion) {
    const { queue: _queue, ...status } = snapshot
    return status
  }
  return snapshot
}

/** Owns the only playback timer in Electron and fans each sample out to visible windows. */
export class PlaybackBridge {
  private subscribers = new Map<number, Subscriber>()
  private snapshot: PlaybackSnapshot = { ...emptyPlayback(), queueVersion: '' }
  private timer: unknown
  private sampleTask?: Promise<void>
  private closed = false
  private readonly options: PlaybackBridgeOptions
  private readonly scheduler: Scheduler

  constructor(options: PlaybackBridgeOptions) {
    this.options = options
    this.scheduler = options.scheduler ?? defaultScheduler
  }

  current() {
    return this.snapshot
  }

  async subscribe(id: number, visible = true) {
    const existing = this.subscribers.get(id)
    // A newly opened window always receives a complete snapshot, even before it reports visibility.
    if (!this.snapshot.queueVersion) await this.sample(true)
    else if (this.sampleTask) await this.sampleTask
    // Mark the returned snapshot's version so the next tick can omit an unchanged queue.
    this.subscribers.set(id, {
      visible: existing?.visible ?? visible,
      queueVersion: this.snapshot.queueVersion || undefined,
    })
    this.syncTimer()
    return this.snapshot
  }

  setVisible(id: number, visible: boolean) {
    const wasVisible = this.hasVisibleSubscriber()
    const existing = this.subscribers.get(id)
    this.subscribers.set(id, { visible, queueVersion: existing?.queueVersion })
    const nowVisible = this.hasVisibleSubscriber()
    if (!wasVisible && nowVisible) void this.sample()
    this.syncTimer()
  }

  unsubscribe(id: number) {
    this.subscribers.delete(id)
    this.syncTimer()
  }

  close() {
    this.closed = true
    this.subscribers.clear()
    this.clearTimer()
  }

  private hasVisibleSubscriber() {
    return [...this.subscribers.values()].some(subscriber => subscriber.visible)
  }

  private clearTimer() {
    if (this.timer === undefined) return
    this.scheduler.clear(this.timer)
    this.timer = undefined
  }

  private syncTimer() {
    this.clearTimer()
    if (this.closed || !this.hasVisibleSubscriber()) return
    const delay = this.snapshot.playing && !this.snapshot.buffering ? 2200 : 5000
    this.timer = this.scheduler.set(() => { void this.sample() }, delay)
  }

  private sample(force = false): Promise<void> {
    if (this.closed || (!force && !this.hasVisibleSubscriber())) return Promise.resolve()
    if (this.sampleTask) return this.sampleTask
    const task = this.performSample().finally(() => {
      if (this.sampleTask === task) this.sampleTask = undefined
    })
    this.sampleTask = task
    return task
  }

  private async performSample() {
    try {
      const next = await this.options.sample(this.snapshot.queueVersion || null)
      if (this.closed) return
      this.snapshot = mergePlaybackSnapshot(this.snapshot, next)
      // One lean payload per tick so visible subscribers share the same IPC object graph.
      const lean = playbackPollFor(this.snapshot, this.snapshot.queueVersion)
      for (const [id, subscriber] of this.subscribers) {
        if (!subscriber.visible) continue
        const payload = subscriber.queueVersion === this.snapshot.queueVersion ? lean : this.snapshot
        this.options.send(id, payload)
        subscriber.queueVersion = this.snapshot.queueVersion
      }
      this.syncTimer()
    } catch {
      // Keep the last good snapshot; the next visible tick retries the local sampler.
      this.syncTimer()
    }
  }
}
