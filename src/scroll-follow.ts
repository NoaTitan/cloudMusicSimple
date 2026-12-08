import { ref, type Ref } from 'vue'

/** Detach only for vertical browsing that can move this viewport. Playback-driven scrolls never detach. */
export function useScrollFollow(viewport: Ref<HTMLElement | undefined>) {
  const following = ref(true)
  let touchStart: Touch | undefined

  function browse(direction: number) {
    const element = viewport.value
    if (!element || !following.value || !direction) return
    const canMove = direction < 0 ? element.scrollTop > 0 : element.scrollTop + element.clientHeight < element.scrollHeight - 0.5
    if (!canMove) return
    following.value = false
    // Cancel a smooth playback scroll before the browser applies the user's movement.
    element.scrollTo({ top: element.scrollTop, behavior: 'instant' })
  }

  function onWheel(event: WheelEvent) {
    if (!event.defaultPrevented && !event.ctrlKey && !event.shiftKey && Math.abs(event.deltaY) > Math.abs(event.deltaX)) browse(event.deltaY)
  }

  function onTouchStart(event: TouchEvent) {
    touchStart = event.touches.length === 1 ? event.touches[0] : undefined
  }

  function onTouchMove(event: TouchEvent) {
    const touch = event.touches[0]
    if (!touchStart || event.touches.length !== 1 || touch.identifier !== touchStart.identifier) return
    const distance = touchStart.clientY - touch.clientY
    // Ignore taps, horizontal gestures and tiny finger movements before a pan.
    if (Math.abs(distance) >= 6 && Math.abs(distance) > Math.abs(touch.clientX - touchStart.clientX)) browse(distance)
  }

  function onScrollKey(event: KeyboardEvent) {
    if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return
    if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) browse(-1)
    if (['ArrowDown', 'PageDown', 'End'].includes(event.key)) browse(1)
    // Space activates a focused queue button, but scrolls a focused viewport.
    if (event.key === ' ' && event.target === viewport.value) browse(event.shiftKey ? -1 : 1)
  }

  return { following, browse, onWheel, onTouchStart, onTouchMove, onScrollKey }
}
