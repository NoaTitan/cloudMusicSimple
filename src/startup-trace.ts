/**
 * Renderer-side cold-start markers.
 * The desktop shell decides whether tracing is on; without it every call here is a no-op,
 * so the marks can stay inline in the startup path instead of behind feature checks.
 */
const bridge = window.startupTrace
const startup = window.desktopStartup

export function mark(name: string) {
  try { bridge?.mark(name) }
  catch { /* A missing bridge only means this build cannot report startup timing. */ }
}

let reportedInput = false

/**
 * Input only postpones the warmup: the player spawn freezes the main thread on a cold machine,
 * so it must never start while the user is interacting with the opening window.
 * The first action still gets its own marker, because a frozen window is exactly what the trace
 * has to be able to spot.
 */
function reportInput() {
  if (!reportedInput) {
    reportedInput = true
    mark('first-input')
  }
  try { startup?.activity() } catch { /* Without the bridge the main process just keeps counting. */ }
}

// Listening regardless of the bridge keeps one code path; the report itself stays a no-op offline.
window.addEventListener('pointerdown', reportInput, true)
window.addEventListener('keydown', reportInput, true)

/** Two animation frames let the observer admit the frame it records before the next paint is sampled. */
export function afterFirstFrame(run: () => void) {
  requestAnimationFrame(() => requestAnimationFrame(run))
}

/** Long tasks and paint entries explain a slow first frame; both are absent when tracing is off. */
export function observePerformance() {
  if (!bridge || typeof PerformanceObserver !== 'function') return
  try {
    const longTask = new PerformanceObserver(entries => {
      for (const entry of entries.getEntries()) mark(`longtask-${Math.round(entry.duration)}ms`)
    })
    longTask.observe({ entryTypes: ['longtask'] })
  } catch { /* Chromium builds without the longtask entry type simply skip these marks. */ }
  try {
    const paint = new PerformanceObserver(entries => {
      for (const entry of entries.getEntries()) mark(`paint-${entry.name}`)
    })
    paint.observe({ entryTypes: ['paint'] })
  } catch { /* Paint timing is optional telemetry. */ }
}

let firstFrameDone = false
// Settling needs both halves of "startup is over": the session content and the opening page.
// They resolve independently, so each reports here and the last one completes the signal.
// This is a diagnostic marker only: the player warmup no longer waits for it, because starting
// mpv during the opening seconds is exactly what froze the window.
let sessionSettled = false
let pageSettled = false
let settleReported = false

function reportSettled() {
  if (settleReported || !firstFrameDone || !sessionSettled || !pageSettled) return
  settleReported = true
  mark('startup-settled')
}

export function markFirstFrame() {
  firstFrameDone = true
  reportSettled()
}

/** The session and its library finished loading, or failed in a way the interface already shows. */
export function markSessionSettled() {
  sessionSettled = true
  reportSettled()
}

/** The opening route rendered its list or its retry/empty state. */
export function markPageSettled() {
  pageSettled = true
  reportSettled()
}
