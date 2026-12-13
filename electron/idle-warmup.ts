interface Scheduler {
  set(callback: () => void, delay: number): unknown
  clear(handle: unknown): void
}

export interface IdleWarmupOptions {
  /** Bring the external player up; failures stay silent so the interface never sees them. */
  warmup: () => Promise<unknown>
  /** Observes the warmup window (start before the spawn, settle when it ends) for startup tracing. */
  onWarmup?: (work: Promise<unknown>) => void
  scheduler?: Scheduler
  idleDelayMs?: number
}

/**
 * Long enough that a user reading the opening screen is no longer mid-interaction.
 * The player spawn is as expensive as it ever gets on a cold machine, so it waits for a moment
 * when nobody is waiting on the window.
 */
export const defaultIdleWarmupMs = 30_000

const defaultScheduler: Scheduler = {
  set(callback, delay) {
    const handle = setTimeout(callback, delay)
    // A pending countdown must not keep the process alive after the window is gone.
    if (typeof handle === 'object' && handle && 'unref' in handle && typeof handle.unref === 'function') {
      handle.unref()
    }
    return handle
  },
  clear(handle) {
    clearTimeout(handle as ReturnType<typeof setTimeout>)
  },
}

/**
 * Starts the external player only when the user cannot feel the cost.
 *
 * Opening the app used to warm mpv right after the first frame, and on a cold Windows machine the
 * process creation blocks for seconds, which froze the window the user was looking at. Two safe
 * moments remain: the window is hidden or minimized, or it stayed visible without any input for
 * a while. The first play still warms the player lazily through the transport connection, so this
 * class is only an optimisation and every trigger runs at most once.
 */
export class IdleWarmup {
  private readonly warmup: () => Promise<unknown>
  private readonly onWarmup: IdleWarmupOptions['onWarmup']
  private readonly scheduler: Scheduler
  private readonly idleDelayMs: number
  private timer: unknown
  private triggered = false
  private stopped = false

  constructor(options: IdleWarmupOptions) {
    this.warmup = options.warmup
    this.onWarmup = options.onWarmup
    this.scheduler = options.scheduler ?? defaultScheduler
    this.idleDelayMs = Math.max(0, options.idleDelayMs ?? defaultIdleWarmupMs)
  }

  /** The window can be used now, so the input-free countdown starts here. */
  arm() {
    if (this.triggered || this.stopped || this.timer !== undefined) return
    this.timer = this.schedule()
  }

  /** A renderer heartbeat pushes the countdown back, so only a truly idle window warms the player. */
  notifyActivity() {
    if (this.triggered || this.stopped || this.timer === undefined) return
    this.scheduler.clear(this.timer)
    this.timer = this.schedule()
  }

  /** Hidden or minimized is the one moment the spawn costs the user nothing, so it starts at once. */
  notifyHidden() {
    this.run()
  }

  shutdown() {
    this.stopped = true
    this.clearTimer()
  }

  private schedule() {
    return this.scheduler.set(() => {
      this.timer = undefined
      this.run()
    }, this.idleDelayMs)
  }

  private clearTimer() {
    if (this.timer === undefined) return
    this.scheduler.clear(this.timer)
    this.timer = undefined
  }

  private run() {
    if (this.triggered || this.stopped) return
    this.triggered = true
    this.clearTimer()
    // mpv stays optional: a failed spawn leaves playback to report its own error later.
    const work = Promise.resolve().then(this.warmup)
    void work.catch(() => undefined)
    this.onWarmup?.(work)
  }
}
