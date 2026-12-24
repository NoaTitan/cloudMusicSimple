import { glassSurfaceIds, type OverlayGlassBounds, type GlassLayout, type GlassRegion, type OverlayKind } from '../shared/window-glass.ts'

type GlassBackdrop = { veil: number, zoom: number, image?: Buffer | null }
export interface MacToolbar {
  (handle: Buffer): void
  setOverlayGlass?(handle: Buffer, bounds: OverlayGlassBounds | null, kind: OverlayKind, controls?: Buffer): boolean
  setGlass(handle: Buffer, regions: GlassRegion[], backdrop: GlassBackdrop): boolean
}

function finite(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
}

// Upstream keys wallpaper caches by a quoted SHA-256 ETag. Older renderers used a timestamp.
const wallpaperRevision = /^\/api\/background\?v=(?:\d{1,16}|%22[0-9a-f]{64}%22)$/

function validLayout(value: GlassLayout) {
  if (!finite(value.viewportWidth, 1, 32768) || !finite(value.viewportHeight, 1, 32768) ||
      !finite(value.veil, 0, 0.8) || typeof value.wallpaper !== 'string' ||
      (value.wallpaper !== '' && !wallpaperRevision.test(value.wallpaper)) ||
      !Array.isArray(value.regions) || !value.regions.length || value.regions.length > glassSurfaceIds.length) return false
  const ids = new Set<string>()
  for (const region of value.regions) {
    if (!region || !glassSurfaceIds.includes(region.id) ||
        ids.has(region.id) || typeof region.dark !== 'boolean' ||
        !finite(region.x, -value.viewportWidth, value.viewportWidth) ||
        !finite(region.y, -value.viewportHeight, value.viewportHeight) ||
        !finite(region.width, 1, value.viewportWidth) || !finite(region.height, 1, value.viewportHeight) ||
        !finite(region.radius, 0, 1024)) return false
    ids.add(region.id)
  }
  return true
}

/** One controller per NSWindow. A slow wallpaper read cannot restore glass from an earlier route. */
export function windowGlass(toolbar: MacToolbar, handle: Buffer, readWallpaper: () => Promise<Buffer | null>, isAlive: () => boolean) {
  let revision = 0
  let installedKey: string | undefined
  let reading: { key: string, image: Promise<Buffer | null> } | undefined
  return async (value: GlassLayout | null, zoom: number) => {
    const request = ++revision
    if (!isAlive()) return false
    const disable = () => { if (isAlive()) toolbar.setGlass(handle, [], { veil: 0, zoom: 1 }) }
    if (!value || !validLayout(value) || !finite(zoom, 0.1, 10)) {
      disable()
      return false
    }
    const backdrop: GlassBackdrop = { veil: value.veil, zoom }
    try {
      // Only the existing background store can supply bytes. No renderer URL is opened here.
      if (installedKey !== value.wallpaper) {
        if (value.wallpaper) {
          if (reading?.key !== value.wallpaper) reading = { key: value.wallpaper, image: readWallpaper() }
          backdrop.image = await reading.image
          if (request !== revision || !isAlive()) return false
          reading = undefined
          if (!backdrop.image) {
            disable()
            return false
          }
        } else {
          backdrop.image = null
        }
      }
      const frames = value.regions.map(({ x, y, width, height, radius, ...region }) =>
        ({ ...region, x: x * zoom, y: y * zoom, width: width * zoom, height: height * zoom, radius: radius * zoom }))
      const applied = toolbar.setGlass(handle, frames, backdrop)
      installedKey = applied ? value.wallpaper : undefined
      return applied
    } catch {
      if (request === revision) {
        reading = undefined
        disable()
      }
      return false
    }
  }
}
