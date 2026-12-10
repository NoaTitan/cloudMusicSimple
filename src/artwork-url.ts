/** Use the NetEase image CDN's resize parameter for small covers and blurred backdrops. */
export function coverThumbnail(source: string, size = 160): string {
  try {
    const url = new URL(source)
    // Leave existing variants and URLs with query parameters in their original form.
    if (url.protocol !== 'https:' || !/^p\d+c?\.music\.126\.net$/.test(url.hostname)
      || url.port || url.username || url.password || url.search || url.hash) return source
    const edge = Math.max(1, Math.round(size))
    url.searchParams.set('param', `${edge}y${edge}`)
    return url.href
  } catch {
    return source
  }
}

/** Downscale the now-playing backdrop so Chromium blurs fewer decoded pixels. */
export function coverBackdrop(source: string): string {
  return coverThumbnail(source, 400)
}
