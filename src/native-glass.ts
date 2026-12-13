import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import type { GlassLayout, GlassRegion, GlassSurfaceId } from '../shared/window-glass'

const surfaces = [
  ['sidebar', '.sidebar'],
  ['search', '.search-form'],
  ['account', '.account-button'],
] as const satisfies ReadonlyArray<readonly [GlassSurfaceId, string]>

// Cache these bounds in content coordinates. Scrolling only changes their intersection with main.
const scrollingSurfaces = [
  ['songs', '.track-table, .empty-state'],
  ['symbol', '.page-symbol'],
  ['subscribe', '.playlist-intro-actions .glass'],
  ['playAll', '.section-actions .secondary-button.glass'],
  ['refresh', '.refresh-button.glass'],
] as const satisfies ReadonlyArray<readonly [GlassSurfaceId, string]>

/** Zoom and a window resize can cancel each other out in CSS pixels. Watch the
 * pixel ratio too, so AppKit still receives a new frame at the final scale. */
export function onGlassResize(invalidate: () => void, source = window) {
  let ratio: MediaQueryList
  function watchRatio() {
    ratio = source.matchMedia(`(resolution: ${source.devicePixelRatio}dppx)`)
    ratio.addEventListener('change', rescale, { once: true })
  }
  function rescale() {
    watchRatio()
    invalidate()
  }
  watchRatio()
  source.addEventListener('resize', invalidate)
  return () => {
    ratio.removeEventListener('change', rescale)
    source.removeEventListener('resize', invalidate)
  }
}

/** Expose only the portions of native underlays visible in the window. */
function wallpaperClip({ viewportWidth, viewportHeight }: GlassLayout, regions: GlassRegion[]) {
  const outlines = [`M 0 0 h ${viewportWidth} v ${viewportHeight} H 0 Z`]
  for (const { x, y, width, height, radius } of regions) {
    const r = Math.min(radius, width / 2, height / 2)
    const right = x + width
    const bottom = y + height
    const arc = `A ${r} ${r} 0 0 1`
    // CSS resolves oversized radii against the shorter edge, including in compact windows.
    outlines.push(`M ${x + r} ${y} H ${right - r} ${arc} ${right} ${y + r}
      V ${bottom - r} ${arc} ${right - r} ${bottom} H ${x + r} ${arc} ${x} ${bottom - r}
      V ${y + r} ${arc} ${x + r} ${y} Z`.replace(/\s+/g, ' '))
  }
  return `path(evenodd, "${outlines.join(' ')}")`
}

/** Keep the native material under the existing DOM controls, including during sidebar transitions. */
export function useNativeGlass(
  shell: Ref<HTMLElement | undefined>,
  enabled: Ref<boolean>,
  wallpaper: () => string,
  veil: Ref<number>,
) {
  const ready = ref(false)
  const bridge = window.desktopWindow
  let observer: ResizeObserver | undefined
  let structure: MutationObserver | undefined
  let stopResize: (() => void) | undefined
  const observed = new Set<Element>()
  let fixed: GlassRegion[] | undefined
  let scrolling: GlassRegion[] = []
  let viewport: HTMLElement | null = null
  let clip: DOMRect | undefined
  let frame = 0
  let retries = 0
  let lastLayout = 'null'
  let revision = 0

  function readRegion(node: HTMLElement, id: GlassSurfaceId, scroll = 0): GlassRegion {
    const { x, y, width, height } = node.getBoundingClientRect()
    const radius = parseFloat(getComputedStyle(node).borderTopLeftRadius) || 0
    return { id, x, y: y + scroll, width, height, radius, dark: true }
  }

  function cacheLayout(root: HTMLElement) {
    const regions: GlassRegion[] = []
    const next = new Set<Element>()
    viewport = root.querySelector('main')
    clip = viewport?.getBoundingClientRect()
    const page = viewport?.firstElementChild
    if (page) next.add(page)
    for (const [id, selector] of surfaces) {
      const node = root.querySelector<HTMLElement>(selector)
      // A narrow drawer has a live above-page surface, independent of the library stage.
      if (id === 'sidebar' && (!node || node.classList.contains('nav-open'))) continue
      if (!node) return
      const region = readRegion(node, id)
      if (region.width < 1 || region.height < 1) {
        if (id === 'sidebar') continue
        return
      }
      regions.push(region)
    }
    scrolling = []
    if (page && viewport) {
      for (const [id, selector] of scrollingSurfaces) {
        const node = page.querySelector<HTMLElement>(selector)
        if (!node) continue
        next.add(node)
        scrolling.push(readRegion(node, id, viewport.scrollTop))
      }
    }
    // Observe only the page and panel boxes. Recycling virtual rows must not reset the cache.
    for (const node of observed) if (!next.has(node)) { observer?.unobserve(node); observed.delete(node) }
    for (const node of next) if (!observed.has(node)) { observer?.observe(node); observed.add(node) }
    fixed = regions
  }

  function measure(root: HTMLElement): GlassLayout | null {
    if (!fixed) cacheLayout(root)
    if (!fixed) return null
    const regions = fixed.slice()
    if (viewport && clip) {
      const scroll = viewport.scrollTop
      for (const region of scrolling) {
        const x = Math.max(region.x, clip.left)
        const y = Math.max(region.y - scroll, clip.top)
        const width = Math.min(region.x + region.width, clip.right) - x
        const height = Math.min(region.y - scroll + region.height, clip.bottom) - y
        if (width < 1 || height < 1) continue
        regions.push({ ...region, x, y, width, height, radius: Math.min(region.radius, width / 2, height / 2) })
      }
    }
    return { viewportWidth: window.innerWidth, viewportHeight: window.innerHeight, regions, wallpaper: wallpaper(), veil: veil.value }
  }

  async function update() {
    frame = 0
    if (!bridge?.setGlass) return
    const root = shell.value
    const layout = enabled.value && root ? measure(root) : null
    const key = layout ? JSON.stringify([layout, devicePixelRatio]) : 'null'
    if (lastLayout === key) return
    lastLayout = key
    if (layout) {
      // Only underlays cut the web wallpaper. The floating transport samples the composited page.
      root?.style.setProperty('--glass-wallpaper-clip', wallpaperClip(layout, layout.regions))
    } else {
      root?.style.removeProperty('--glass-wallpaper-clip')
    }
    const request = ++revision
    if (!layout) ready.value = false
    try {
      const applied = await bridge.setGlass(layout)
      // A completed request from a previous route must not expose the transparent canvas.
      if (request !== revision) return
      ready.value = Boolean(layout && applied && enabled.value)
    } catch {
      if (request !== revision) return
      ready.value = false
    }
    if (ready.value) retries = 0
    else if (layout && enabled.value) {
      // Transient failures during window changes must not pin an unsuccessful layout forever.
      lastLayout = ''
      if (++retries <= 2) schedule()
    }
  }

  function scheduleScroll() {
    if (bridge?.setGlass && !frame) frame = requestAnimationFrame(update)
  }

  function schedule() {
    fixed = undefined
    scheduleScroll()
  }

  function observe() {
    cancelAnimationFrame(frame)
    frame = 0
    observer?.disconnect()
    structure?.disconnect()
    observed.clear()
    fixed = undefined
    retries = 0
    const root = shell.value
    if (!enabled.value || !root) {
      // AppKit retains an opaque backdrop while these cutouts leave the compositor.
      void update()
      return
    }
    if (observer) {
      observer.observe(root)
      for (const [, selector] of surfaces) {
        const node = root.querySelector(selector)
        if (node) observer.observe(node)
      }
      // The search form can translate without changing width as its parent animates.
      const main = root.querySelector('main')
      if (main) {
        observer.observe(main)
        structure?.observe(main, { subtree: true, childList: true })
      }
      const content = root.querySelector('.main-shell')
      if (content) observer.observe(content)
    }
    schedule()
  }

  onMounted(() => {
    if (!bridge?.setGlass) return
    stopResize = onGlassResize(schedule)
    observer = new ResizeObserver(schedule)
    // Loading, retry and auth can replace controls with equal-size boxes. Ignore
    // changes within virtual rows and only invalidate when a surface mounts or leaves.
    structure = new MutationObserver(records => {
      for (const record of records) {
        if (record.target instanceof Element && record.target.closest('.track-table')) continue
        if ([...record.addedNodes, ...record.removedNodes].some(node =>
          node instanceof Element && (node.matches('.glass') || node.querySelector('.glass')))) {
          schedule()
          break
        }
      }
    })
    observe()
  })
  watch([shell, enabled], observe, { flush: 'post' })
  watch([wallpaper, veil], schedule, { flush: 'post' })
  onBeforeUnmount(() => {
    stopResize?.()
    observer?.disconnect()
    structure?.disconnect()
    cancelAnimationFrame(frame)
    revision++
    if (lastLayout !== 'null') void bridge?.setGlass(null).catch(() => undefined)
  })
  return { ready, schedule, scheduleScroll }
}
