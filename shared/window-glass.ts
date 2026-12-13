// Fixed and scrolling surfaces share one native stage behind the web controls.
export const glassSurfaceIds = ['sidebar', 'search', 'account', 'player', 'songs', 'symbol', 'subscribe', 'playAll', 'refresh'] as const
export type GlassSurfaceId = typeof glassSurfaceIds[number]

// Queue and quality are mutually exclusive and share a single controls window.
export const overlayKinds = ['player', 'notice', 'account', 'menu', 'drawer'] as const
export type OverlayKind = typeof overlayKinds[number]

/** Bounds are viewport CSS pixels. Only the main process converts them to AppKit points. */
export interface GlassRegion {
  id: GlassSurfaceId
  x: number
  y: number
  width: number
  height: number
  radius: number
  dark: boolean
}

export interface GlassLayout {
  viewportWidth: number
  viewportHeight: number
  regions: GlassRegion[]
  wallpaper: string
  veil: number
}

export interface OverlayGlassBounds {
  x: number
  y: number
  width: number
  height: number
  radius: number
  detail?: boolean
  lightInk?: boolean
  scale?: number
  pivot?: number
}

/** Keep the logical window full-sized so the virtual queue doesn't reflow.
 * AppKit uses the same validated pivot and scale for the controls and the lens. */
export function menuGlassFrame(frame: OverlayGlassBounds, scale = 1, pivot = .5): OverlayGlassBounds {
  if (!Number.isFinite(scale) || !Number.isFinite(pivot) || scale <= 0 || scale >= 1) return frame
  const { x, y, width, height, radius } = frame
  const origin = Math.min(1, Math.max(0, pivot))
  return {
    scale, pivot: origin,
    x: x + width * (1 - scale) * origin,
    y: y + height * (1 - scale),
    width: width * scale, height: height * scale, radius: radius * scale,
  }
}
