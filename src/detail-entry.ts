// The artwork and the glass share a symmetric pace in either direction.
export const detailMotion = { duration: 540, easing: 'cubic-bezier(.38,.08,.62,.92)' }

/** A reversal travels only the part already covered. Both layers start at
 * their presentation rect, and share a single duration even on a second reversal. */
export function detailLeg(entering: boolean, interruptedAt?: number) {
  const start = interruptedAt ?? (entering ? 0 : 1)
  const end = entering ? 1 : 0
  const duration = Math.max(120, Math.round(detailMotion.duration * Math.abs(end - start)))
  return { start, end, duration }
}

// The floating player can live in a separate NSPanel. Store viewport coordinates
// before Vue Router removes its link so the detail page can animate the same art.
export interface CoverEntry {
  songId: string
  x: number
  y: number
  width: number
  preview?: HTMLCanvasElement | HTMLImageElement
  returning?: boolean
  duration?: number
}

/** The detail image stays in the main document on Back. Move the decoded node
 * with the flight instead of synchronously rasterizing a full album on click. */
export function visibleCover(cover: Element) {
  const preview = cover.querySelector<HTMLCanvasElement | HTMLImageElement>('.entry-thumbnail')
  if (preview) return preview
  const img = cover.querySelector<HTMLImageElement>('img:not(.outgoing-cover)')
  if (img?.complete && img.naturalWidth) return img
}

/** Moving an image into another Electron document can request its URL again.
 * Copy only the pixels needed for the handoff, without reading cross-origin data. */
async function copyFrame(source: HTMLImageElement, limit: number) {
  const { naturalWidth: width, naturalHeight: height } = source
  const side = Math.min(width, height)
  if (!side) return
  const frame = document.createElement('canvas')
  frame.width = frame.height = Math.min(limit, side)
  // Transferring the bitmap avoids both the first 2D canvas raster stall and
  // a synchronous readback when the thumbnail lives in the native panel.
  const context = frame.getContext('bitmaprenderer')
  if (!context) return
  const bitmap = await createImageBitmap(source, (width - side) / 2, (height - side) / 2, side, side,
    { resizeWidth: frame.width, resizeHeight: frame.height })
  context.transferFromImageBitmap(bitmap)
  frame.setAttribute('aria-hidden', 'true')
  return frame
}

// Hover/focus and click can ask for the same frame. Key it by the decoded
// image node, which PlayingArtwork replaces on a song or fallback URL change.
const prepared = new WeakMap<HTMLImageElement, Promise<HTMLCanvasElement | undefined>>()
export function prepareCover(source: CoverEntry['preview']) {
  if (!source || !('naturalWidth' in source)) return source
  let frame = prepared.get(source)
  if (!frame) {
    frame = copyFrame(source, 840).catch(() => undefined)
    prepared.set(source, frame)
  }
  return frame
}

/** Keep the last rendered frame through landing if the destination still needs
 * to decode. A fast reversal or a different song releases it immediately. */
export function bridgeCover(cover: HTMLElement, frame?: CoverEntry['preview']) {
  const image = cover.querySelector<HTMLImageElement>('img:not(.outgoing-cover)')
  if (!frame || !image) return
  let released = false
  function attach(preview: CoverEntry['preview']) {
    if (released || !preview) return
    frame = preview
    preview.className = 'entry-thumbnail'
    preview.removeAttribute('style')
    cover.append(preview)
  }
  // On landing the actual thumbnail is normally ready. Only a slow download
  // needs a small copy to cross back into the detached player's document.
  if (cover.ownerDocument !== frame.ownerDocument && 'naturalWidth' in frame) {
    if (image.complete && image.naturalWidth) return
    void copyFrame(frame, 160).then(attach, () => undefined)
  } else attach(frame)
  // A reversal or a faster destination decode can beat the async copy.
  const release = () => {
    released = true
    frame?.remove()
    frame = undefined
  }
  void image.decode().then(release, release)
  return release
}

let pending: (CoverEntry & { time: number }) | undefined

export function rememberCover(entry: CoverEntry) {
  pending = { ...entry, time: performance.now() }
}

export function takeCover(songId?: string, returning = false) {
  const entry = pending
  pending = undefined
  if (entry && Boolean(entry.returning) === returning && entry.songId === songId && performance.now() - entry.time < 2000) return entry
}
