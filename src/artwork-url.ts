/** Use the NetEase image CDN's resize parameter for small covers. */
export function coverThumbnail(source: string): string {
  try {
    const url = new URL(source)
    // Leave existing variants and URLs with query parameters in their original form.
    if (url.protocol !== 'https:' || !/^p\d+c?\.music\.126\.net$/.test(url.hostname)
      || url.port || url.username || url.password || url.search || url.hash) return source
    url.searchParams.set('param', '160y160')
    return url.href
  } catch {
    return source
  }
}
