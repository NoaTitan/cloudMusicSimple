export interface WindowBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface MainWindowSnapshot {
  bounds?: WindowBounds
  maximized: boolean
  routeHash: string
}

interface Scheduler {
  set(callback: () => void, delay: number): unknown
  clear(handle: unknown): void
}

interface WindowLifecycleOptions {
  onRelease: () => void
  hideDelayMs?: number
  scheduler?: Scheduler
}

export const defaultHiddenReleaseMs = 120_000

const defaultScheduler: Scheduler = {
  set(callback, delay) {
    const handle = setTimeout(callback, delay)
    // A pending release timer must not block process exit if shutdown already started.
    if (typeof handle === 'object' && handle && 'unref' in handle && typeof handle.unref === 'function') {
      handle.unref()
    }
    return handle
  },
  clear(handle) {
    clearTimeout(handle as ReturnType<typeof setTimeout>)
  },
}

function isValidBounds(bounds: WindowBounds | undefined): bounds is WindowBounds {
  return Boolean(bounds
    && [bounds.x, bounds.y, bounds.width, bounds.height].every(value => typeof value === 'number' && Number.isFinite(value))
    && bounds.width > 0 && bounds.height > 0)
}

function intersectionArea(a: WindowBounds, b: WindowBounds): number {
  const width = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
  const height = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
  return width * height
}

/** Fit restored bounds inside an active display work area so disconnected monitors never orphan the window. */
export function clampWindowBounds(
  bounds: WindowBounds | undefined,
  workAreas: readonly WindowBounds[],
  minWidth = 780,
  minHeight = 540,
): WindowBounds | undefined {
  if (!isValidBounds(bounds) || !workAreas.length) return undefined
  let target = workAreas[0]
  let bestOverlap = intersectionArea(bounds, target)
  for (let index = 1; index < workAreas.length; index++) {
    const area = workAreas[index]
    const overlap = intersectionArea(bounds, area)
    if (overlap > bestOverlap) {
      bestOverlap = overlap
      target = area
    }
  }
  const width = Math.round(Math.min(target.width, Math.max(Math.min(minWidth, target.width), bounds.width)))
  const height = Math.round(Math.min(target.height, Math.max(Math.min(minHeight, target.height), bounds.height)))
  const x = Math.round(Math.min(Math.max(bounds.x, target.x), target.x + target.width - width))
  const y = Math.round(Math.min(Math.max(bounds.y, target.y), target.y + target.height - height))
  return { x, y, width, height }
}

/** Tracks tray-hidden main window snapshots and schedules renderer teardown after idle hiding. */
export class MainWindowLifecycle {
  private readonly onRelease: () => void
  private readonly hideDelayMs: number
  private readonly scheduler: Scheduler
  private hidden = false
  private timer: unknown
  private saved?: MainWindowSnapshot

  constructor(options: WindowLifecycleOptions) {
    this.onRelease = options.onRelease
    this.hideDelayMs = Math.max(0, options.hideDelayMs ?? defaultHiddenReleaseMs)
    this.scheduler = options.scheduler ?? defaultScheduler
  }

  markHidden(snapshot: MainWindowSnapshot) {
    this.clearTimer()
    this.hidden = true
    this.saved = {
      maximized: snapshot.maximized,
      routeHash: snapshot.routeHash,
      ...(snapshot.bounds ? { bounds: { ...snapshot.bounds } } : {}),
    }
    this.timer = this.scheduler.set(() => {
      this.timer = undefined
      if (!this.hidden) return
      this.onRelease()
    }, this.hideDelayMs)
  }

  markShown() {
    this.hidden = false
    this.clearTimer()
  }

  cancel() {
    this.hidden = false
    this.clearTimer()
  }

  snapshot(): MainWindowSnapshot | undefined {
    if (!this.saved) return undefined
    return {
      maximized: this.saved.maximized,
      routeHash: this.saved.routeHash,
      ...(this.saved.bounds ? { bounds: { ...this.saved.bounds } } : {}),
    }
  }

  isReleasePending(): boolean {
    return this.timer !== undefined
  }

  private clearTimer() {
    if (this.timer === undefined) return
    this.scheduler.clear(this.timer)
    this.timer = undefined
  }
}
