import { nextTick, onBeforeUnmount, shallowRef, watch, type Ref } from 'vue'
import type { OverlayGlassBounds, OverlayKind } from '../shared/window-glass'
import { onGlassResize } from './native-glass'

/** Keep Vue controls and their store in the owner renderer. Only the DOM moves
 * above the AppKit surface, so it never refracts its own text or artwork. */
export function useOverlayGlass(
  active: Ref<boolean>, anchor: Ref<HTMLElement | undefined>, panel: Ref<HTMLElement | undefined>,
  dismiss: () => void, kind: OverlayKind = 'account',
  motion?: { scale: Ref<number>, triggerX: () => number },
) {
  const target = shallowRef<HTMLElement>()
  let cleanup: (() => void) | undefined
  let idleMenu: Window | undefined
  let release = 0
  function releaseMenu() {
    window.clearTimeout(release)
    idleMenu?.close()
    idleMenu = undefined
  }
  watch(active, async enabled => {
    cleanup?.()
    const bridge = window.desktopWindow
    if (!enabled || !bridge?.positionOverlay) return
    window.clearTimeout(release)
    const cached = idleMenu && !idleMenu.closed ? idleMenu : undefined
    idleMenu = undefined
    const child = cached ?? window.open('about:blank', `cloudmusic-${kind}`)
    if (!child) return
    const doc = child.document
    if (!cached) {
      const base = doc.createElement('base')
      base.href = document.baseURI
      const style = doc.createElement('style')
      // Copy resolved same-origin styles synchronously, including Vite development sheets.
      style.textContent = Array.from(document.styleSheets, sheet =>
        Array.from(sheet.cssRules, rule => rule.cssText).join('\n')).join('\n')
      doc.head.replaceChildren(base, style)
      doc.documentElement.className = `overlay-document ${kind}-overlay-document`
      doc.body.className = 'mac-shell native-glass'
    }
    target.value = doc.body
    let disposed = false
    let geometry = ''
    let frame = 0
    let retries = 0
    // Use the owner's wallpaper sample even when the unobscured text has
    // moved to a different document. The detail canvas is always dark.
    let tone: HTMLElement | null = null

    function schedule() {
      // Parent zoom, panel mutation and the two documents' resize notifications
      // frequently describe the same layout. Send at most one frame to AppKit.
      if (!disposed && !frame) frame = requestAnimationFrame(() => { frame = 0; update() })
    }
    function update() {
      if (disposed || !anchor.value || !panel.value) return
      doc.body.dataset.ink = tone?.dataset.detail === 'true' || tone?.dataset.ink === 'light' ? 'light' : 'dark'
      const box = anchor.value.getBoundingClientRect()
      if (box.width < 1) return
      const css = getComputedStyle(anchor.value)
      const el = panel.value
      const fixed = kind === 'player' || kind === 'drawer'
      const above = kind === 'menu' || kind === 'notice'
      el.style.width = kind === 'notice' ? 'max-content' : box.width + 'px'
      el.style.maxWidth = box.width + 'px'
      el.style.borderRadius = css.borderTopLeftRadius
      el.style.maxHeight = above ? Math.max(1, box.bottom - 8) + 'px' : css.maxHeight
      // Child viewport units refer to the popup itself. Use the parent for the
      // queue cap so resizing does not feed progressively smaller heights back.
      if (kind === 'menu') el.style.setProperty('--queue-limit', Math.min(innerHeight * .52, 420, Math.max(42, box.bottom - 72)) + 'px')
      const height = fixed ? box.height : el.offsetHeight
      const width = kind === 'notice' ? el.offsetWidth : box.width
      if (height < 1 || width < 1) return
      // The wallpaper sampler runs in the parent. Give it the actual bottom-anchored
      // footprint instead of borrowing the transport's ink from a different part of the image.
      if (above && box.height !== height) anchor.value.style.height = height + 'px'
      const layout: OverlayGlassBounds = {
        x: box.x + (box.width - width) / 2, y: above ? box.bottom - height : box.y,
        width, height, radius: parseFloat(css.borderTopLeftRadius) || 0,
        detail: kind === 'player' && anchor.value.dataset.detail === 'true',
        lightInk: doc.body.dataset.ink === 'light',
      }
      if (motion) {
        // AppKit scales the controls and lens together. The browser still hit-tests
        // the full document, so don't activate an unseen row during expansion.
        const scale = motion.scale.value
        const pivot = Math.max(0, Math.min(1, (motion.triggerX() - layout.x) / width))
        layout.scale = scale
        layout.pivot = pivot
        el.style.pointerEvents = scale < .98 ? 'none' : ''
      }
      const key = JSON.stringify([layout, devicePixelRatio])
      if (key === geometry) return
      geometry = key
      void bridge!.positionOverlay(kind, layout).catch(() => false).then(ok => {
        if (disposed || key !== geometry) return
        if (ok) { retries = 0; return }
        // A transient out-of-bounds frame while resizing should not permanently
        // switch the panel to the solid fallback.
        geometry = ''
        if (++retries <= 2) schedule()
        else stop()
      })
    }
    function onKey(event: KeyboardEvent) {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return
      // Only keydown is guaranteed to reach a non-activating panel.
      const control = doc.activeElement as HTMLElement | null
      if ((event.key === ' ' || event.key === 'Enter') &&
          control?.matches('button:enabled, input[type="checkbox"]:enabled')) {
        event.preventDefault()
        if (!event.repeat) control.click()
        return
      }
      if (event.key !== 'Escape') return
      event.preventDefault()
      dismiss()
    }

    const observer = new ResizeObserver(schedule)
    const panelObserver = new (child as Window & typeof globalThis).ResizeObserver(schedule)
    const appearance = new MutationObserver(schedule)
    function bind() {
      observer.disconnect()
      panelObserver.disconnect()
      appearance.disconnect()
      if (disposed || !anchor.value || !panel.value) return
      tone = kind === 'account' ? document.querySelector<HTMLElement>('.account-button') : anchor.value
      // Handle changes of menu, QR insertion and style-only movement of an anchor.
      const options = { attributes: true, attributeFilter: ['data-detail', 'style', 'data-ink'] }
      appearance.observe(anchor.value, options)
      if (tone && tone !== anchor.value) appearance.observe(tone, options)
      if (kind === 'account' || kind === 'notice') appearance.observe(panel.value, { childList: true, subtree: true })
      observer.observe(anchor.value)
      panelObserver.observe(panel.value)
      update()
    }
    const unwatch = watch([anchor, panel], bind, { flush: 'post' })
    // Motion samples are already frame-aligned; adding a second rAF lags the glass.
    const unwatchMotion = motion && watch(motion.scale, update, { flush: 'post' })
    const stopResize = onGlassResize(schedule)
    function stop() {
      disposed = true
      cleanup = undefined
      unwatch()
      unwatchMotion?.()
      observer.disconnect()
      panelObserver.disconnect()
      appearance.disconnect()
      cancelAnimationFrame(frame)
      stopResize()
      doc.removeEventListener('keydown', onKey)
      for (const property of ['width', 'max-width', 'max-height', 'border-radius', '--queue-limit', 'pointer-events']) {
        panel.value?.style.removeProperty(property)
      }
      target.value = undefined
      // Reopening either menu can otherwise block the renderer for multiple
      // frames. Only keep the empty shell, never the queue or account form.
      if (kind === 'menu' && child) {
        idleMenu = child
        release = window.setTimeout(releaseMenu, 10_000)
      }
      // Vue must move controls back before their document is destroyed.
      void nextTick(() => { if (!target.value) void bridge?.positionOverlay(kind, null) })
    }
    cleanup = stop
    doc.addEventListener('keydown', onKey)
    await nextTick()
    bind()
  }, { flush: 'post', immediate: true })
  onBeforeUnmount(() => {
    cleanup?.()
    void nextTick(releaseMenu)
  })
  return target
}
