import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultIdleWarmupMs, IdleWarmup } from '../electron/idle-warmup.ts'

function createClock() {
  let nextId = 1
  const tasks = new Map<number, { callback: () => void; delay: number }>()
  return {
    tasks,
    set(callback: () => void, delay: number) {
      const id = nextId++
      tasks.set(id, { callback, delay })
      return id
    },
    clear(handle: unknown) { tasks.delete(Number(handle)) },
    fire() {
      const entry = tasks.entries().next().value
      assert.ok(entry)
      const [id, task] = entry
      tasks.delete(id)
      task.callback()
    },
  }
}

const flush = () => Promise.resolve().then(() => Promise.resolve())

test('the default idle window is long enough that a user reading the opening page is not interrupted', () => {
  assert.equal(defaultIdleWarmupMs, 30_000)
})

test('opening the window arms one countdown and never warms the player right away', async () => {
  const clock = createClock()
  let warmups = 0
  const warmup = new IdleWarmup({ scheduler: clock, warmup: async () => { warmups++ } })
  warmup.arm()
  warmup.arm()
  assert.equal(clock.tasks.size, 1)
  assert.equal(clock.tasks.values().next().value?.delay, defaultIdleWarmupMs)
  await flush()
  // The startup freeze came from warming mpv here; arming alone must do nothing.
  assert.equal(warmups, 0)
})

test('input activity restarts the countdown instead of warming the player', async () => {
  const clock = createClock()
  let warmups = 0
  const warmup = new IdleWarmup({ scheduler: clock, warmup: async () => { warmups++ } })
  warmup.arm()
  warmup.notifyActivity()
  // Activity replaces the pending countdown instead of stacking a second one.
  assert.equal(clock.tasks.size, 1)
  assert.equal(clock.tasks.values().next().value?.delay, defaultIdleWarmupMs)
  await flush()
  assert.equal(warmups, 0)
  clock.fire()
  await flush()
  assert.equal(warmups, 1)
})

test('a hidden window warms the player immediately, even before the countdown ends', async () => {
  const clock = createClock()
  let warmups = 0
  const warmup = new IdleWarmup({ scheduler: clock, warmup: async () => { warmups++ } })
  warmup.arm()
  warmup.notifyHidden()
  assert.equal(clock.tasks.size, 0)
  await flush()
  assert.equal(warmups, 1)
})

test('the idle expiry warms the player once, and later triggers stay inert', async () => {
  const clock = createClock()
  let warmups = 0
  const warmup = new IdleWarmup({ scheduler: clock, warmup: async () => { warmups++ } })
  warmup.arm()
  clock.fire()
  await flush()
  assert.equal(warmups, 1)
  warmup.notifyActivity()
  warmup.notifyHidden()
  await flush()
  assert.equal(warmups, 1)
})

test('a failing warmup stays silent and is not retried', async () => {
  let warmups = 0
  const warmup = new IdleWarmup({ warmup: async () => { warmups++; throw new Error('mpv is missing') } })
  warmup.notifyHidden()
  await flush()
  await flush()
  assert.equal(warmups, 1)
  // The rejection has to be swallowed here, not by the caller's unhandled-rejection handler.
  warmup.notifyHidden()
  await flush()
  assert.equal(warmups, 1)
})

test('shutdown cancels the countdown and blocks later triggers', async () => {
  const clock = createClock()
  let warmups = 0
  const warmup = new IdleWarmup({ scheduler: clock, warmup: async () => { warmups++ } })
  warmup.arm()
  warmup.shutdown()
  assert.equal(clock.tasks.size, 0)
  warmup.notifyActivity()
  warmup.notifyHidden()
  await flush()
  assert.equal(warmups, 0)
})
