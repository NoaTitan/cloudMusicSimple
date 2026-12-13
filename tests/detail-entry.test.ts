import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bridgeCover, detailLeg, prepareCover, rememberCover, takeCover, visibleCover } from '../src/detail-entry.ts'

test('Cover and transport share 540 ms in both directions and reverse at their presentation progress', () => {
  assert.deepEqual(detailLeg(true), { start: 0, end: 1, duration: 540 })
  assert.deepEqual(detailLeg(false), { start: 1, end: 0, duration: 540 })
  assert.deepEqual(detailLeg(false, .25), { start: .25, end: 0, duration: 135 })
  assert.deepEqual(detailLeg(true, .25), { start: .25, end: 1, duration: 405 })
  assert.equal(detailLeg(true, .99).duration, 120)
})

test('A cover transition is consumed once and cannot resurrect artwork from another track or direction', () => {
  const cover = { songId: '1', x: 64, y: 120, width: 44, duration: 275 }
  rememberCover(cover)
  assert.equal(takeCover('1')?.duration, 275)
  assert.equal(takeCover('1'), undefined)
  rememberCover(cover)
  assert.equal(takeCover('2'), undefined)
  rememberCover({ ...cover, returning: true })
  assert.equal(takeCover('1'), undefined)
})

test('Back reuses the visible artwork and never copies it over a ready player thumbnail', () => {
  const original = { complete: true, naturalWidth: 2000, ownerDocument: {} }
  let handoff: object | undefined
  const detail = {
    querySelector: (selector: string) => selector === '.entry-thumbnail' ? handoff : original,
  } as unknown as Element
  const thumbnail = {
    ownerDocument: {},
    querySelector: () => ({ complete: true, naturalWidth: 160 }),
    append: () => assert.fail('A decoded thumbnail needs no handoff'),
  } as unknown as HTMLElement
  const preview = visibleCover(detail)
  assert.equal(preview, original)
  assert.equal(bridgeCover(thumbnail, preview), undefined)

  // When Back interrupts entry the visible frame wins even mid-decode.
  handoff = {}
  assert.equal(visibleCover(detail), handoff)
  handoff = undefined
  original.complete = false
  assert.equal(visibleCover(detail), undefined)
})

test('Hover and click share a bounded bitmap and a cancelled return cannot add it after the next song', async t => {
  const copies: number[] = []
  const art = { naturalWidth: 1440, naturalHeight: 1080, ownerDocument: {}, remove() {} } as HTMLImageElement
  // Model the isolated native player document and resolve its transfers on a later microtask.
  const canvas = () => ({
    getContext: (name: string) => name === 'bitmaprenderer' ? { transferFromImageBitmap() {} } : null,
    setAttribute() {}, removeAttribute() {},
  })
  const globals = {
    document: { createElement: canvas },
    createImageBitmap: async (_: unknown, x: number, y: number, w: number, h: number, size: ImageBitmapOptions) => {
      assert.deepEqual([x, y, w, h], [180, 0, 1080, 1080])
      copies.push(size.resizeWidth!)
      return {}
    },
  }
  for (const name of Object.keys(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original)
      else Reflect.deleteProperty(globalThis, name)
    })
  }
  Object.assign(globalThis, globals)
  const hover = prepareCover(art)
  assert.equal(hover, prepareCover(art))
  assert.equal((await hover)?.width, 840)
  let attached = false
  const target = {
    ownerDocument: {},
    querySelector: () => ({ decode: async () => undefined }),
    append: () => { attached = true },
  } as unknown as HTMLElement
  bridgeCover(target, art)?.()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(copies, [840, 160])
  assert.equal(attached, false)
})

test('A slow cover keeps the decoded frame through landing, even across an interrupted handoff', async () => {
  // A no-store cover may need another request in the other Electron document.
  const attached = new Set<HTMLCanvasElement>()
  const frame = () => ({
    removeAttribute() {},
    remove() { attached.delete(this as HTMLCanvasElement) },
  }) as HTMLCanvasElement
  let decoding = Promise.withResolvers<void>()
  const target = {
    querySelector: () => ({ decode: () => decoding.promise }),
    append: (el: HTMLCanvasElement) => attached.add(el),
  } as unknown as HTMLElement
  const first = frame()
  const cancel = bridgeCover(target, first)
  assert.ok(attached.has(first))
  cancel?.()
  assert.equal(attached.size, 0)

  const old = decoding
  decoding = Promise.withResolvers<void>()
  const next = frame()
  bridgeCover(target, next)
  old.resolve()
  await old.promise
  assert.ok(attached.has(next))
  decoding.resolve()
  await decoding.promise
  assert.equal(attached.size, 0)

  // If the replacement fails, the normal artwork fallback must be visible.
  decoding = Promise.withResolvers<void>()
  bridgeCover(target, frame())
  decoding.reject(new Error('image unavailable'))
  await Promise.resolve()
  assert.equal(attached.size, 0)
})
