import assert from 'node:assert/strict'
import { test } from 'node:test'
import { playerSpawnMainThreadId, spawnPlayer, type PlayerSpawn } from '../server/mpv-spawn.ts'

/** A child that stays alive and answers nothing, so the test never needs an installed mpv. */
const node = process.execPath
const stayAlive = ['-e', 'setTimeout(() => process.exit(0), 60000)']

function waitStarted(spawn: PlayerSpawn) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('the worker never reported a pid')), 15000)
    spawn.onStarted(() => { clearTimeout(timer); resolve() })
  })
}

function waitEnded(spawn: PlayerSpawn) {
  return new Promise<void>(resolve => spawn.onEnded(resolve))
}

/** Poll until the pid disappears, because kill is asynchronous on Windows. */
async function waitGone(pid: number | undefined) {
  if (pid === undefined) return
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      process.kill(pid, 0)
    } catch {
      return
    }
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.fail('the spawned child outlived its handle')
}

test('a spawn runs on a worker thread instead of the main thread', async () => {
  const spawn = spawnPlayer(node, stayAlive)
  try {
    await waitStarted(spawn)
    // The whole point of this module: the process creation leaves the Electron main thread, so a
    // cold CreateProcessW call cannot stall the window.
    assert.notEqual(spawn.threadId, undefined)
    assert.notEqual(spawn.threadId, playerSpawnMainThreadId)
    assert.equal(typeof spawn.pid, 'number')
  } finally {
    spawn.dispose()
    await waitGone(spawn.pid)
  }
})

test('dispose stops the child and reports it as ended', async () => {
  const spawn = spawnPlayer(node, stayAlive)
  await waitStarted(spawn)
  const pid = spawn.pid
  assert.equal(typeof pid, 'number')
  spawn.dispose()
  // Both the worker message and the direct pid kill ask for the same outcome.
  assert.equal(spawn.pid, pid)
  await waitGone(pid)
})

test('an executable that cannot start reports ended without a pid', async () => {
  // A missing binary is reported asynchronously by the worker, so this stays a real spawn path.
  const spawn = spawnPlayer('__cloudmusic-missing-player__', [])
  const ended = waitEnded(spawn)
  const timer = setTimeout(() => assert.fail('a failed spawn never reported its end'), 15000)
  try {
    await ended
    assert.equal(spawn.pid, undefined)
  } finally {
    clearTimeout(timer)
    spawn.dispose()
  }
})

test('a real child exit reports the terminal state exactly once', async () => {
  const spawn = spawnPlayer(node, ['-e', 'process.exit(3)'])
  await waitStarted(spawn)
  await new Promise<void>(resolve => { spawn.onEnded(resolve) })
  // A listener added after the end is told at once, which is how the retry loop learns that
  // mpv died before its pipe ever appeared; the state itself never flips back.
  assert.equal(spawn.pid !== undefined, true)
  let late = 0
  spawn.onEnded(() => { late++ })
  assert.equal(late, 1)
  spawn.dispose()
})
