import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clampWindowBounds, MainWindowLifecycle } from '../electron/window-lifecycle.ts'

function createScheduler() {
  let nextId = 1
  const tasks = new Map<number, { callback: () => void; delay: number }>()
  return {
    tasks,
    set(callback: () => void, delay: number) {
      const id = nextId++
      tasks.set(id, { callback, delay })
      return id
    },
    clear(handle: unknown) {
      tasks.delete(Number(handle))
    },
    runNext() {
      const entry = tasks.entries().next().value
      assert.ok(entry)
      const [id, task] = entry
      tasks.delete(id)
      task.callback()
    },
  }
}

test('MainWindowLifecycle releases the window after the hide delay and retains a cloned snapshot', () => {
  const clock = createScheduler()
  let releases = 0
  const lifecycle = new MainWindowLifecycle({
    hideDelayMs: 120_000,
    scheduler: clock,
    onRelease: () => { releases++ },
  })

  const bounds = { x: 100, y: 80, width: 1280, height: 720 }
  lifecycle.markHidden({ bounds, maximized: false, routeHash: '#/playlist/42' })
  bounds.x = 999
  assert.equal(lifecycle.isReleasePending(), true)
  assert.equal(clock.tasks.values().next().value?.delay, 120_000)

  clock.runNext()
  assert.equal(releases, 1)
  assert.equal(lifecycle.isReleasePending(), false)
  assert.deepEqual(lifecycle.snapshot(), {
    bounds: { x: 100, y: 80, width: 1280, height: 720 },
    maximized: false,
    routeHash: '#/playlist/42',
  })
})

test('MainWindowLifecycle cancels pending release when shown again or shut down', () => {
  const clock = createScheduler()
  let releases = 0
  const lifecycle = new MainWindowLifecycle({
    hideDelayMs: 120_000,
    scheduler: clock,
    onRelease: () => { releases++ },
  })

  lifecycle.markHidden({ bounds: { x: 0, y: 0, width: 1280, height: 720 }, maximized: true, routeHash: '#/daily' })
  lifecycle.markShown()
  assert.equal(lifecycle.isReleasePending(), false)
  assert.equal(clock.tasks.size, 0)
  assert.equal(releases, 0)

  lifecycle.markHidden({ bounds: { x: 10, y: 20, width: 1024, height: 720 }, maximized: false, routeHash: '#/favorites' })
  lifecycle.markHidden({ bounds: { x: 30, y: 40, width: 1100, height: 760 }, maximized: false, routeHash: '#/search' })
  assert.equal(clock.tasks.size, 1)

  lifecycle.cancel()
  assert.equal(lifecycle.isReleasePending(), false)
  assert.equal(clock.tasks.size, 0)
  assert.equal(lifecycle.snapshot()?.routeHash, '#/search')
})

test('clampWindowBounds keeps restored bounds inside an available display work area', () => {
  const primary = { x: 0, y: 0, width: 1920, height: 1040 }
  const secondary = { x: 1920, y: 0, width: 1440, height: 900 }

  assert.deepEqual(
    clampWindowBounds({ x: 2000, y: 40, width: 1200, height: 800 }, [primary, secondary], 1024, 720),
    { x: 2000, y: 40, width: 1200, height: 800 },
  )

  // Disconnected secondary display falls back onto the primary display without going off-screen.
  assert.deepEqual(
    clampWindowBounds({ x: 2200, y: 120, width: 1280, height: 720 }, [primary], 1024, 720),
    { x: 640, y: 120, width: 1280, height: 720 },
  )

  assert.deepEqual(
    clampWindowBounds({ x: -100, y: -50, width: 600, height: 400 }, [primary], 1024, 720),
    { x: 0, y: 0, width: 1024, height: 720 },
  )

  assert.equal(clampWindowBounds({ x: 0, y: 0, width: 0, height: 720 }, [primary]), undefined)
  assert.equal(clampWindowBounds({ x: 0, y: 0, width: 1280, height: 720 }, []), undefined)
})
