import assert from 'node:assert/strict'
import { test } from 'node:test'
import { windowGlass, type MacToolbar } from '../electron/window-glass.ts'
import { glassSurfaceIds, menuGlassFrame, type GlassLayout } from '../shared/window-glass.ts'
import { onGlassResize } from '../src/native-glass.ts'

const layout: GlassLayout = {
  viewportWidth: 1280, viewportHeight: 720, veil: 0.2, wallpaper: '/api/background?v=1',
  regions: [{ id: 'search', x: 240, y: 8, width: 430, height: 36, radius: 18, dark: false }],
}

test('Native surfaces follow pixel ratio changes even if the CSS viewport stays the same', () => {
  // 1125 px at 125% and 990 px at 110% both produce a 900 px CSS viewport.
  const queries = new Map<string, EventTarget>()
  const host = Object.assign(new EventTarget(), {
    devicePixelRatio: 2.5,
    matchMedia(query: string) {
      const media = new EventTarget()
      queries.set(query, media)
      return media
    },
  })
  const seen: number[] = []
  const stop = onGlassResize(() => seen.push(host.devicePixelRatio), host as unknown as Window & typeof globalThis)
  host.devicePixelRatio = 2.2
  queries.get('(resolution: 2.5dppx)')!.dispatchEvent(new Event('change'))
  host.devicePixelRatio = 2
  queries.get('(resolution: 2.2dppx)')!.dispatchEvent(new Event('change'))
  host.dispatchEvent(new Event('resize'))
  stop()
  host.dispatchEvent(new Event('resize'))
  queries.get('(resolution: 2dppx)')!.dispatchEvent(new Event('change'))
  assert.deepEqual(seen, [2.2, 2, 2])
})

function harness(load: () => Promise<Buffer | null>, alive = () => true) {
  const calls: Parameters<MacToolbar['setGlass']>[] = []
  const toolbar: MacToolbar = Object.assign(() => {}, {
    setGlass: (...args: Parameters<MacToolbar['setGlass']>) => { calls.push(args); return true },
  })
  return { sync: windowGlass(toolbar, Buffer.alloc(8), load, alive), calls }
}

test('Native glass scales CSS pixels once and reuses the wallpaper on layout updates', async () => {
  const data = Buffer.from('wallpaper')
  let reads = 0
  const { sync, calls } = harness(async () => { reads++; return data })
  assert.equal(await sync(layout, 1.25), true)
  assert.deepEqual(calls[0][1][0], { id: 'search', x: 300, y: 10, width: 537.5, height: 45, radius: 22.5, dark: false })
  assert.deepEqual(calls[0][2].image, data)
  await sync({ ...layout, veil: 0.5 }, 1)
  assert.equal(calls[1][2].image, undefined)
  assert.equal(reads, 1)
  await sync({ ...layout, wallpaper: '' }, 1)
  assert.equal(calls[2][2].image, null)
})

test('A late wallpaper cannot restore native panels after leaving the library or closing the window', async () => {
  const pending = Promise.withResolvers<Buffer>()
  let alive = true
  const { sync, calls } = harness(() => pending.promise, () => alive)
  const applying = sync(layout, 1)
  await sync(null, 1)
  pending.resolve(Buffer.from('stale'))
  assert.equal(await applying, false)
  assert.deepEqual(calls.map(call => call[1]), [[]])
  const closing = sync(layout, 1)
  alive = false
  assert.equal(await closing, false)
  assert.equal(calls.length, 1)
})

test('The native bridge accepts only the local background revision and distinct finite surfaces', async () => {
  let reads = 0
  const { sync, calls } = harness(async () => { reads++; return null })
  for (const invalid of [
    { ...layout, wallpaper: 'file:///invalid' },
    { ...layout, regions: [...layout.regions, ...layout.regions] },
    { ...layout, regions: [{ ...layout.regions[0], x: NaN }] },
  ]) assert.equal(await sync(invalid, 1), false)
  assert.equal(reads, 0)
  assert.ok(calls.every(call => call[1].length === 0))
})

test('The song surface can join the four shell panels and disappear independently', async () => {
  const { sync, calls } = harness(async () => null)
  const ids = ['sidebar', 'search', 'account', 'player', 'songs'] as const
  const regions = ids.map(id => ({ ...layout.regions[0], id }))
  const visible = { ...layout, wallpaper: '', regions }
  assert.equal(await sync(visible, 1), true)
  assert.deepEqual(calls[0][1].map(panel => panel.id), ids)
  assert.equal(await sync({ ...visible, regions: regions.slice(0, 4) }, 1), true)
  assert.equal(calls[1][1].some(panel => panel.id === 'songs'), false)
})

test('All page controls share one validated native layout, including the scrolling surfaces', async () => {
  const { sync, calls } = harness(async () => null)
  const regions = glassSurfaceIds.map(id => ({ ...layout.regions[0], id }))
  assert.equal(await sync({ ...layout, wallpaper: '', regions }, 1.5), true)
  assert.deepEqual(calls[0][1].map(panel => panel.id), [
    'sidebar', 'search', 'account', 'player', 'songs', 'symbol', 'subscribe', 'playAll', 'refresh',
  ])
  assert.ok(calls[0][1].every(panel => panel.radius === 27))
})

test('Menu zoom keeps the bottom edge and trigger fixed at every size', () => {
  const frame = { x: 200, y: 100, width: 360, height: 450, radius: 14 }
  for (const pivot of [0, .5, .95, 1]) {
    for (const scale of [.14, .5, .98, 1]) {
      const rect = menuGlassFrame(frame, scale, pivot)
      assert.ok(Math.abs(rect.x + rect.width * pivot - (frame.x + frame.width * pivot)) < 1e-6)
      assert.equal(rect.y + rect.height, frame.y + frame.height)
      assert.equal(rect.radius, frame.radius * scale)
      assert.equal(rect.scale ?? 1, scale)
      if (scale < 1) assert.equal(rect.pivot, pivot)
    }
  }
  assert.equal(menuGlassFrame(frame, NaN), frame)
  assert.equal(menuGlassFrame(frame, 1.5), frame)
  assert.equal(menuGlassFrame(frame, .5, -1).x, frame.x)
  assert.equal(menuGlassFrame(frame, .5, 2).pivot, 1)
})

test('The native wallpaper cache accepts the encoded strong ETag from the background endpoint', async () => {
  const { sync, calls } = harness(async () => Buffer.from('wallpaper'))
  const wallpaper = '/api/background?v=' + encodeURIComponent('"' + 'ab'.repeat(32) + '"')
  assert.equal(await sync({ ...layout, wallpaper }, 1), true)
  assert.equal(calls[0][2].image?.toString(), 'wallpaper')
  assert.equal(await sync({ ...layout, wallpaper: wallpaper + '&file=other' }, 1), false)
})
