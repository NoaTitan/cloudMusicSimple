export interface Rgb { r: number; g: number; b: number }
export interface Rect { x: number; y: number; width: number; height: number }
export interface ToneImage { width: number; height: number; data: Uint8ClampedArray }

export const accountTextSurfaces = '.account-panel :is(.account-title, .account-status, .account-error, .account-qr small, .setting > span:first-child)'
export const toneSurfaces = '.sidebar, .topbar, .search-form, .account-button, .account-panel, .player, .player-anchor, .menu-anchor, .notice-anchor, .queue-panel, .player-notice, #main, .track-table, .empty-state, .notice, .section-header, .page-intro, .page-symbol, ' + accountTextSurfaces
// These subtrees churn during virtualization but never contain a tone surface themselves.
const ignoredToneNodes = '.playlist-grid, .playlist-card, .track-row, .sidebar-playlists, .sidebar-playlist-virtual, .sidebar-playlist-row, .lyrics-viewport, .lyrics-list, .lyrics-virtual li, .queue-item, .queue-status, .lyric-translation'

interface ToneMutationNode {
  nodeType: number
  matches?: (selector: string) => boolean
  querySelector?: (selector: string) => unknown
}

interface ToneMutationRecord {
  addedNodes: ArrayLike<ToneMutationNode>
  removedNodes: ArrayLike<ToneMutationNode>
}

function nodesAffectTones(nodes: ArrayLike<ToneMutationNode>) {
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index]
    if (node.nodeType !== 1 || node.matches?.(ignoredToneNodes)) continue
    if (node.matches?.(toneSurfaces) || node.querySelector?.(toneSurfaces)) return true
  }
  return false
}

/** Ignore row-level virtualization churn while retaining structural tone updates. */
export function mutationAffectsTones(records: ArrayLike<ToneMutationRecord>) {
  for (let index = 0; index < records.length; index++) {
    const record = records[index]
    if (nodesAffectTones(record.addedNodes) || nodesAffectTones(record.removedNodes)) return true
  }
  return false
}

const pageColor: Rgb = { r: 244, g: 244, b: 246 }
const heroColor: Rgb = { r: 28, g: 28, b: 32 }

/** Average white fill the glass material adds on top of whatever is behind it. */
const glassFill = 0.08

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

/** How the background image is laid out by `center / cover` inside the shell box. */
export function coverMapping(imageWidth: number, imageHeight: number, boxWidth: number, boxHeight: number) {
  const scale = Math.max(boxWidth / imageWidth, boxHeight / imageHeight)
  return { scale, offsetX: (boxWidth - imageWidth * scale) / 2, offsetY: (boxHeight - imageHeight * scale) / 2 }
}

/** Convert a rectangle of the shell box into the image pixels that show through it. */
export function toImageRect(rect: Rect, mapping: ReturnType<typeof coverMapping>, imageWidth: number, imageHeight: number): Rect {
  const x = clamp((rect.x - mapping.offsetX) / mapping.scale, 0, imageWidth)
  const y = clamp((rect.y - mapping.offsetY) / mapping.scale, 0, imageHeight)
  const right = clamp((rect.x + rect.width - mapping.offsetX) / mapping.scale, 0, imageWidth)
  const bottom = clamp((rect.y + rect.height - mapping.offsetY) / mapping.scale, 0, imageHeight)
  return { x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y) }
}

/** Mean colour of a region; fully transparent pixels count as the page colour behind them. */
export function averageColor(data: Uint8ClampedArray, width: number, height: number, rect: Rect): Rgb {
  const left = clamp(Math.floor(rect.x), 0, width - 1)
  const top = clamp(Math.floor(rect.y), 0, height - 1)
  const right = clamp(Math.ceil(rect.x + rect.width), left + 1, width)
  const bottom = clamp(Math.ceil(rect.y + rect.height), top + 1, height)
  const step = Math.max(1, Math.floor(Math.max(right - left, bottom - top) / 48))
  let r = 0
  let g = 0
  let b = 0
  let count = 0
  for (let y = top; y < bottom; y += step) {
    for (let x = left; x < right; x += step) {
      const index = (y * width + x) * 4
      const alpha = data[index + 3] / 255
      r += data[index] * alpha + 255 * (1 - alpha)
      g += data[index + 1] * alpha + 255 * (1 - alpha)
      b += data[index + 2] * alpha + 255 * (1 - alpha)
      count++
    }
  }
  return count ? { r: r / count, g: g / count, b: b / count } : { r: 255, g: 255, b: 255 }
}

function linearChannel(value: number) {
  const channel = value / 255
  return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
}

export function relativeLuminance(color: Rgb) {
  return 0.2126 * linearChannel(color.r) + 0.7152 * linearChannel(color.g) + 0.0722 * linearChannel(color.b)
}

export function overWhite(color: Rgb, alpha: number): Rgb {
  return mixColor(color, { r: 255, g: 255, b: 255 }, clamp(alpha, 0, 1))
}

function mixColor(base: Rgb, overlay: Rgb, alpha: number): Rgb {
  return {
    r: base.r + (overlay.r - base.r) * alpha,
    g: base.g + (overlay.g - base.g) * alpha,
    b: base.b + (overlay.b - base.b) * alpha,
  }
}

function intersect(a: Rect, b: Rect): Rect {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const width = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x)
  const height = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y)
  return { x, y, width, height }
}

/** Sample the text rather than the empty space around a centered or short label. */
function labelBounds(element: HTMLElement) {
  const range = element.ownerDocument.createRange()
  range.selectNodeContents(element)
  return range.getBoundingClientRect()
}

export function contrastRatio(a: number, b: number) {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

/** Luminance of the two ink colours the stylesheet uses. */
const inkLuminance = {
  light: relativeLuminance({ r: 245, g: 245, b: 247 }),
  dark: relativeLuminance({ r: 29, g: 29, b: 31 }),
}

/** Pick the ink whose worst cell still reads better than the other ink's worst cell. */
export function inkForCells(luminances: number[]): 'light' | 'dark' {
  if (!luminances.length) return 'dark'
  let light = Infinity
  let dark = Infinity
  for (const luminance of luminances) {
    light = Math.min(light, contrastRatio(luminance, inkLuminance.light))
    dark = Math.min(dark, contrastRatio(luminance, inkLuminance.dark))
  }
  return light > dark ? 'light' : 'dark'
}

export function inkFor(luminance: number): 'light' | 'dark' {
  return inkForCells([luminance])
}

function readToneImage(source: CanvasImageSource, width: number, height: number): ToneImage | null {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) return null
  context.drawImage(source, 0, 0, width, height)
  return { width, height, data: context.getImageData(0, 0, width, height).data }
}

export async function loadToneImage(url: string): Promise<ToneImage | null> {
  try {
    const response = await fetch(url)
    if (!response.ok) return null
    const blob = await response.blob()
    // Decode directly to the sampling size so large wallpapers never become full-size bitmaps.
    const bitmap = await createImageBitmap(blob, { resizeWidth: 128, resizeQuality: 'high' })
    try { return readToneImage(bitmap, bitmap.width, bitmap.height) }
    finally { bitmap.close() }
  } catch {
    // Older embedded engines can still use the full-decode fallback.
    try {
      const image = new Image()
      image.decoding = 'async'
      image.src = url
      await image.decode()
      const scale = Math.min(1, 128 / Math.max(image.naturalWidth, image.naturalHeight))
      const width = Math.max(1, Math.round(image.naturalWidth * scale))
      const height = Math.max(1, Math.round(image.naturalHeight * scale))
      return readToneImage(image, width, height)
    } catch { return null }
  }
}

/**
 * Give every surface the ink that reads best against what is actually behind it.
 * The backdrop is sampled cell by cell, so a panel that spans bright and dark
 * areas is judged by its worst cell instead of by an average that hides both.
 */
export function applySurfaceTones(shell: HTMLElement, image: ToneImage | null, veil: number, surfaces: string = toneSurfaces, detachedAccount?: HTMLElement) {
  const box = shell.getBoundingClientRect()
  if (!box.width || !box.height) return
  const mapping = image && coverMapping(image.width, image.height, box.width, box.height)
  const heroBounds = shell.querySelector('.hero')?.getBoundingClientRect()
  const mainBounds = shell.querySelector('#main')?.getBoundingClientRect()
  // A hero scrolled outside the content viewport is hidden behind the header.
  const hero = heroBounds && mainBounds ? intersect(heroBounds, mainBounds) : undefined
  const accountPanel = (detachedAccount ?? shell).querySelector('.account-panel')
  // Detached labels report coordinates relative to the AppKit panel, while
  // the hero and background sampler use coordinates in the main viewport.
  const origin = detachedAccount && shell.querySelector('.account-anchor')?.getBoundingClientRect()
  const filter = accountPanel?.ownerDocument.defaultView?.getComputedStyle(accountPanel).backdropFilter
  const blur = Number(filter?.match(/blur\(([\d.]+)px\)/)?.[1] ?? 0)
  const elements = [...shell.querySelectorAll<HTMLElement>(surfaces)]
  if (detachedAccount) elements.push(...detachedAccount.querySelectorAll<HTMLElement>(accountTextSurfaces))
  for (const element of elements) {
    const accountText = accountPanel !== element && accountPanel?.contains(element)
    const frame = accountText ? labelBounds(element) : element.getBoundingClientRect()
    if (!frame.width || !frame.height) continue
    // A virtual table can be tens of thousands of pixels high. Sampling its offscreen
    // cells clamps them to the wallpaper edges and flips ink when a menu opens.
    const scrollingTable = mainBounds && frame.height >= mainBounds.height &&
      !accountText && element.classList.contains('track-table') && shell.classList.contains('mac-shell')
    const bounds = scrollingTable ? mainBounds : frame
    const fill = accountText || element.classList.contains('glass') ? glassFill : 0
    // Coarser cells keep contrast decisions while cutting layout work on large glass panels.
    const columns = clamp(Math.round(bounds.width / 36), 1, 10)
    const rows = clamp(Math.round(bounds.height / 36), 1, 8)
    const cellWidth = bounds.width / columns
    const cellHeight = bounds.height / rows
    const luminances: number[] = []
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        const left = bounds.left + cellWidth * column + (accountText && origin ? origin.x : 0)
        const top = bounds.top + cellHeight * row + (accountText && origin ? origin.y : 0)
        const centerX = left + cellWidth / 2
        const centerY = top + cellHeight / 2
        let coverage = 0
        // The hero is a sibling above the table and never shows through its rows.
        if (!scrollingTable && hero?.width && hero.height) {
          if (accountText) {
            // The glass blurs adjacent regions into each label where it crosses the hero edge.
            const sample = { x: left - blur, y: top - blur, width: cellWidth + 2 * blur, height: cellHeight + 2 * blur }
            const overlap = intersect(sample, hero)
            coverage = overlap.width * overlap.height / (sample.width * sample.height)
          } else {
            coverage = Number(centerX >= hero.x && centerX < hero.x + hero.width && centerY >= hero.y && centerY < hero.y + hero.height)
          }
        }
        const wallpaper = coverage < 1 && image && mapping
          ? overWhite(averageColor(image.data, image.width, image.height, toImageRect({ x: left - box.left, y: top - box.top, width: cellWidth, height: cellHeight }, mapping, image.width, image.height)), veil)
          : pageColor
        const backdrop = mixColor(wallpaper, heroColor, coverage)
        luminances.push(relativeLuminance(overWhite(backdrop, fill)))
      }
    }
    const ink = inkForCells(luminances)
    if (element.dataset.ink !== ink) element.dataset.ink = ink
  }
}

export function clearSurfaceTones(shell: HTMLElement, surfaces: string = toneSurfaces) {
  for (const element of shell.querySelectorAll<HTMLElement>(surfaces)) delete element.dataset.ink
}
