import { onBeforeUnmount, shallowRef, watch, type Ref } from 'vue'
import { prefersReducedMotion, type Preferences } from '../shared/music'

type PlayerMenu = 'queue' | 'quality'

/** AppKit and the teleported controls consume the same sample. Keep the panel
 * mounted during dismissal, and reverse from its visible size on a second click. */
export function useMenuMotion(requested: Ref<PlayerMenu | undefined>, native: Ref<boolean>, allowMotion: () => boolean) {
  const shown = shallowRef<PlayerMenu>()
  const scale = shallowRef(1)
  let frame = 0
  watch([requested, native], ([menu, enabled]) => {
    cancelAnimationFrame(frame)
    if (!enabled || !allowMotion() || (!menu && !shown.value)) {
      shown.value = menu
      scale.value = 1
      return
    }
    const start = menu && menu !== shown.value ? .14 : scale.value
    if (menu) shown.value = menu
    scale.value = start
    // Creating a native child panel can take several frames. Start the clock
    // when the panel can first draw, otherwise the menu appears nearly open.
    let begin: number | undefined
    const duration = menu ? 260 : 165
    function draw(now: number) {
      begin ??= now
      const t = Math.min(1, Math.max(0, (now - begin) / duration))
      // Settle just inside the final frame so the child viewport never clips a rim.
      if (menu) scale.value = t < .7
        ? 1 - (1 - start) * (1 - t / .7) ** 3
        : 1 - .018 * Math.sin(Math.PI * (t - .7) / .3) ** 2
      else scale.value = start + (.14 - start) * t ** 2
      if (t < 1) frame = requestAnimationFrame(draw)
      else if (!menu) shown.value = undefined
    }
    frame = requestAnimationFrame(draw)
  })
  onBeforeUnmount(() => cancelAnimationFrame(frame))
  return { shown, scale }
}

/** Animate intentional likes, never the mounting of an already liked virtual row. */
export function likeFeedback(event: MouseEvent, preferences: Preferences) {
  if (window.desktopWindow?.usesCustomTitleBar !== false ||
      prefersReducedMotion(preferences, matchMedia('(prefers-reduced-motion: reduce)').matches)) return
  const button = event.currentTarget as HTMLElement
  if (button.getAttribute('aria-pressed') !== 'false') return
  button.querySelector('svg')?.animate([
    { transform: 'scale(.85)' }, { transform: 'scale(1.19)', offset: .38 },
    { transform: 'scale(.96)', offset: .72 }, { transform: 'scale(1)' },
  ], { duration: 260, easing: 'ease-out' })
}
