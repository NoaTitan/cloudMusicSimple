import assert from 'node:assert/strict'
import { createServer, type Server, type Socket } from 'node:net'
import { test } from 'node:test'
import { Mpv } from '../server/mpv.ts'
import type { PlayerSpawn } from '../server/mpv-spawn.ts'

/**
 * Long enough that the whole pipe retry budget runs out if it starts before the child exists,
 * which is exactly what the sequencing in `start()` has to prevent.
 */
const processCreationMs = 1_500

function listenAddress(args: string[]) {
  const argument = args.find(value => value.startsWith('--input-ipc-server='))
  assert.ok(argument, 'mpv is always told where to listen')
  return argument.slice('--input-ipc-server='.length)
}

/** Stands in for the worker thread: reports the child late, then opens the pipe mpv would open. */
function fakePlayer(options: { delayMs: number; fail?: boolean }) {
  return (_executable: string, args: string[]): PlayerSpawn => {
    const started: Array<() => void> = []
    const ended: Array<() => void> = []
    const sockets: Socket[] = []
    let server: Server | undefined
    let pid: number | undefined
    let finished = false

    const finish = () => {
      if (finished) return
      finished = true
      for (const listener of ended.splice(0)) listener()
    }

    const timer = setTimeout(() => {
      // A binary that cannot start never gets a pid and never opens the pipe.
      if (options.fail) { finish(); return }
      pid = 4242
      server = createServer(socket => sockets.push(socket))
      // A listener that cannot bind must end the spawn instead of crashing the test run.
      server.on('error', finish)
      server.listen(listenAddress(args))
      for (const listener of started.splice(0)) listener()
    }, options.delayMs)

    return {
      get pid() { return pid },
      get threadId() { return 1 },
      onStarted(listener) { if (pid !== undefined) listener(); else started.push(listener) },
      onEnded(listener) { if (finished) listener(); else ended.push(listener) },
      dispose() {
        clearTimeout(timer)
        for (const socket of sockets) socket.destroy()
        server?.close()
        finish()
      },
    }
  }
}

test('pipe retries wait for a slow process creation instead of running out first', async () => {
  const mpv = new Mpv(() => undefined, { spawn: fakePlayer({ delayMs: processCreationMs }), pipeRetryDelayMs: 1 })
  try {
    await mpv.warmup()
    assert.equal(mpv.started, true)
  } finally {
    mpv.close()
  }
})

test('a player that cannot start still reports the 503 failure', async () => {
  const mpv = new Mpv(() => undefined, { spawn: fakePlayer({ delayMs: 10, fail: true }), pipeRetryDelayMs: 1 })
  await assert.rejects(mpv.warmup(), (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.equal((error as { status?: number }).status, 503)
    assert.match(error.message, /mpv/)
    return true
  })
  mpv.close()
})
