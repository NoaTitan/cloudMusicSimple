import { appendFile, mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

/**
 * Cold-start markers for the desktop shell.
 * Tracing stays opt-in so a normal launch never opens a file, allocates a timer or prints a line:
 * only the environment flag or the CLI switch below turns the module on.
 */
const moduleStarted = process.hrtime.bigint()
const tracingEnabled = process.env.CLOUDMUSIC_STARTUP_TRACE === '1' || process.argv.includes('--startup-trace')
const requestedFile = process.env.CLOUDMUSIC_STARTUP_TRACE_FILE

export interface StartupTrace {
  readonly enabled: boolean
  mark(name: string): void
  /** Resolve once every queued line reached the file; shutdown uses it before the process exits. */
  flush(): Promise<void>
}

export interface StartupTraceOptions {
  enabled: boolean
  file?: string
  /** Injected nanosecond clock so tests can assert the offset format without sleeping. */
  now?: () => bigint
  start?: bigint
  log?: (line: string) => void
}

/** Lowercase, keep only characters the log format accepts, and cap names so no line can grow unbounded. */
export function sanitizeTraceName(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 40)
}

export function formatTraceLine(offsetMs: number, name: string) {
  return `[startup] +${offsetMs.toFixed(1)}ms ${name}`
}

const noop = () => Promise.resolve()

export function createStartupTrace(options: StartupTraceOptions): StartupTrace {
  if (!options.enabled) return { enabled: false, mark: () => undefined, flush: noop }
  const now = options.now ?? process.hrtime.bigint
  const startedAt = options.start ?? now()
  const log = options.log ?? ((line: string) => console.log(line))
  const file = options.file ? resolve(options.file) : undefined
  // One queue keeps concurrent marks from interleaving partial lines in the file.
  let queue: Promise<void> = Promise.resolve()

  return {
    enabled: true,
    mark(name) {
      const clean = sanitizeTraceName(name)
      // An empty name carries no information and would only add noise.
      if (!clean) return
      const offsetMs = Number(now() - startedAt) / 1e6
      const line = formatTraceLine(offsetMs, clean)
      log(line)
      if (!file) return
      queue = queue.then(async () => {
        try {
          await mkdir(dirname(file), { recursive: true })
          await appendFile(file, line + '\n', { mode: 0o600 })
        } catch { /* Diagnostics must never break a launch; a bad path simply drops the line. */ }
      })
    },
    flush() { return queue },
  }
}

export const startupTraceEnabled = tracingEnabled

export const startupTrace = createStartupTrace({ enabled: tracingEnabled, file: requestedFile })

/** Record one startup marker; a no-op unless tracing was requested for this process. */
export function mark(name: string) {
  startupTrace.mark(name)
}

export function flushStartupTrace() {
  return startupTrace.flush()
}
