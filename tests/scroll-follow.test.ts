import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shallowRef } from 'vue'
import { useScrollFollow } from '../src/scroll-follow.ts'

function scrollViewport() {
  // Browser layout supplies these dimensions; no DOM is needed for input classification.
  const viewport = { clientHeight: 100, scrollHeight: 400, scrollTop: 0, scrollTo() {} }
  return { viewport, ...useScrollFollow(shallowRef(viewport as HTMLElement)) }
}

test('scroll boundaries and shortcut modifiers keep following until a key can move the viewport', () => {
  const { viewport, following, onWheel, onScrollKey } = scrollViewport()
  onScrollKey({ key: 'Home' } as KeyboardEvent)
  onWheel({ deltaX: 0, deltaY: 50, ctrlKey: true } as WheelEvent)
  onScrollKey({ key: 'PageDown', metaKey: true } as KeyboardEvent)
  assert.equal(following.value, true)

  viewport.scrollTop = 300
  onWheel({ deltaX: 0, deltaY: 30 } as WheelEvent)
  onScrollKey({ key: 'End' } as KeyboardEvent)
  assert.equal(following.value, true)
  onScrollKey({ key: 'PageUp' } as KeyboardEvent)
  assert.equal(following.value, false)
})

test('a tap or horizontal gesture keeps following until a vertical single-finger pan', () => {
  const { following, onTouchStart, onTouchMove } = scrollViewport()
  const finger = (clientX: number, clientY: number) => ({
    touches: [{ identifier: 1, clientX, clientY }],
  } as unknown as TouchEvent)
  onTouchStart(finger(80, 80))
  onTouchMove(finger(80, 79))
  assert.equal(following.value, true)
  onTouchMove(finger(110, 75))
  assert.equal(following.value, true)

  onTouchStart(finger(80, 80))
  onTouchMove(finger(81, 52))
  assert.equal(following.value, false)
})
