import { Worker, threadId as mainThreadId } from 'node:worker_threads'

/**
 * On Windows the process creation call runs `CreateProcessW` on the calling thread, so a cold
 * machine (antivirus scanning the new image, cold disk) can keep that thread busy for seconds.
 * Calling it from the Electron main process froze the whole window right after it appeared, so
 * the player is created on a worker thread and the main thread keeps only the cheap IPC pipe.
 */
export interface PlayerSpawn {
  /** The child pid once the worker reported it; undefined while the spawn is still in flight. */
  readonly pid: number | undefined
  /** Thread that created the child; it is never `mainThreadId`, which is what avoids the freeze. */
  readonly threadId: number | undefined
  /** Called once the child exists and its pid is known. */
  onStarted(listener: () => void): void
  /** Called once when the child could not start or has exited. */
  onEnded(listener: () => void): void
  /** Stop the child and end the worker thread; never blocks the caller. */
  dispose(): void
}

/** Exposed so tests can assert the spawn really left the main thread. */
export const playerSpawnMainThreadId = mainThreadId

/**
 * The worker source is inline on purpose: it adds no entry point to the desktop bundle, so
 * vite-plugin-electron needs no extra configuration and a packaged app cannot lose a chunk.
 * The executable and its arguments arrive as `workerData`, so nothing is spliced into code.
 */
const workerSource = `
const { parentPort, workerData, threadId } = require('node:worker_threads')
const { spawn } = require('node:child_process')
const { executable, args } = workerData
let child
let killed = false

const send = message => {
  try { parentPort.postMessage(message) } catch { /* the main thread may already be gone */ }
}
// Closing the port lets this thread end on its own once the child is gone.
const finish = () => {
  try { parentPort.close() } catch { /* already closed */ }
}

const kill = () => {
  killed = true
  if (!child) return
  try { child.kill() } catch { /* it exited between the event and the kill */ }
}

// A kill can arrive while the spawn is still in flight, so the intent is recorded first.
parentPort.on('message', message => { if (message === 'kill') kill() })

try {
  child = spawn(executable, args, { windowsHide: true, stdio: 'ignore' })
} catch {
  send({ type: 'failed', threadId })
  finish()
}

if (child) {
  const fail = () => {
    send({ type: 'failed', threadId })
    finish()
  }
  // Register before the pid check: an unhandled 'error' would throw inside this thread.
  child.once('error', fail)
  child.once('exit', () => {
    send({ type: 'ended', threadId })
    finish()
  })
  // A binary that cannot be started reports through 'error' and never gets a pid.
  if (child.pid) send({ type: 'started', pid: child.pid, threadId })
  else fail()
  if (killed) kill()
}
`

export function spawnPlayer(executable: string, args: string[]): PlayerSpawn {
  let thread: Worker | undefined
  let pid: number | undefined
  let threadId: number | undefined
  let ended = false
  let disposed = false
  const startListeners: Array<() => void> = []
  const endListeners: Array<() => void> = []

  const reportStarted = () => {
    // Started fires at most once; drain so a later listener cannot repeat the notification.
    for (const listener of startListeners.splice(0)) {
      try { listener() } catch { /* ignore */ }
    }
  }

  const report = () => {
    if (ended) return
    ended = true
    for (const listener of endListeners.splice(0)) {
      // One broken listener must not hide the terminal state from the others.
      try { listener() } catch { /* ignore */ }
    }
  }

  try {
    thread = new Worker(workerSource, { eval: true, workerData: { executable, args } })
  } catch {
    // Thread creation has its own failure modes; the caller sees the same outcome as a bad binary.
    queueMicrotask(report)
  }

  if (thread) {
    const worker = thread
    worker.on('message', message => {
      if (message?.type === 'started') {
        pid = message.pid
        threadId = message.threadId
        reportStarted()
        return
      }
      if (message?.type === 'failed' || message?.type === 'ended') report()
    })
    worker.once('error', report)
    worker.once('exit', () => {
      // A worker that dies without a terminal message still ends this spawn, and a child it
      // created must not outlive the only code that knew how to stop it.
      if (!disposed && pid !== undefined) {
        try { process.kill(pid) } catch { /* already gone */ }
      }
      report()
    })
    // A player thread must never keep the app from quitting, so it stays out of the ref count.
    worker.unref()
  }

  return {
    get pid() { return pid },
    get threadId() { return threadId },
    onStarted(listener) {
      if (pid !== undefined) listener()
      else startListeners.push(listener)
    },
    onEnded(listener) {
      if (ended) listener()
      else endListeners.push(listener)
    },
    dispose() {
      disposed = true
      const worker = thread
      thread = undefined
      // The message also covers the short window where the worker has not reported a pid yet;
      // the worker kills the child itself and then ends its thread.
      try { worker?.postMessage('kill') } catch { /* the worker is already gone */ }
      if (pid !== undefined) {
        try { process.kill(pid) } catch { /* already exited */ }
        // A thread that already reported its pid must still stop: terminate after a bounded grace
        // period, so a stuck thread cannot linger. The timer is unref'd, so it cannot delay exit.
        const grace = setTimeout(() => {
          void worker?.terminate().catch(() => undefined)
        }, 2000)
        grace.unref()
        worker?.once('exit', () => clearTimeout(grace))
      }
      // While the pid is unknown the worker is still inside the process-creation call, and
      // terminating it there would lose the only handle that can stop the child it is about to
      // create: mpv would keep running with nobody left to stop it. The thread is unref'd, so it
      // cannot delay exit, and the kill message makes it stop the child itself once spawn returns.
    },
  }
}
