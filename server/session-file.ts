import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { dataDirectory } from './data-directory.ts'
import { dpapiProtector, type SessionProtector } from './credential-store.ts'

const file = join(dataDirectory, 'community-session.dat')

/**
 * One protected copy of the cookie per credential store.
 * Electron's native store is bound to the app identity and the plain Node
 * server has no native store at all, so each build keeps a copy the other
 * build can still read.
 */
interface StoredCopy {
  format: SessionProtector['format']
  data: string
}

let protector: SessionProtector = dpapiProtector
let legacyProtector: SessionProtector = dpapiProtector

/** The desktop build swaps in the native store and keeps DPAPI for the other builds. */
export function setSessionProtector(next: SessionProtector, previous: SessionProtector = next) {
  protector = next
  legacyProtector = previous
}

/** Reads the current envelope and the single-copy envelope that came before it. */
function parseEnvelope(text: string): { copies: StoredCopy[], single: boolean } | undefined {
  let value: unknown
  try { value = JSON.parse(text) } catch { return undefined }
  if (!value || typeof value !== 'object') return undefined
  const stored = value as { copies?: unknown, format?: unknown, data?: unknown }
  const entries = Array.isArray(stored.copies) ? stored.copies : [stored]
  const copies: StoredCopy[] = []
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue
    const copy = entry as { format?: unknown, data?: unknown }
    if (copy.format !== 'safeStorage' && copy.format !== 'dpapi') continue
    if (typeof copy.data !== 'string' || !copy.data) continue
    copies.push({ format: copy.format, data: copy.data })
  }
  if (!copies.length) return undefined
  // The first envelope version held a single copy and named its cipher at the top level.
  return { copies, single: !Array.isArray(stored.copies) }
}

async function readCookie(): Promise<string> {
  let text: string
  try { text = await readFile(file, 'ascii') }
  catch { return '' }
  const envelope = parseEnvelope(text)
  if (envelope) {
    // Every store gets a turn, because a native copy may belong to another build.
    for (const copy of envelope.copies) {
      const store = copy.format === protector.format
        ? protector
        : copy.format === legacyProtector.format ? legacyProtector : undefined
      if (!store) continue
      try {
        const cookie = await store.unprotect(copy.data)
        // A file with a single copy is rewritten, so every store gets one.
        if (envelope.single) await saveCookie(cookie).catch(() => undefined)
        return cookie
      } catch { /* Another copy of the same cookie may still be readable. */ }
    }
    return ''
  }
  // A file from before the envelope existed holds the raw DPAPI blob.
  try {
    const cookie = await legacyProtector.unprotect(text)
    await saveCookie(cookie).catch(() => undefined)
    return cookie
  } catch { return '' }
}

async function saveCookie(cookie: string) {
  const copies: StoredCopy[] = []
  for (const store of [protector, legacyProtector]) {
    if (copies.some(copy => copy.format === store.format)) continue
    try { copies.push({ format: store.format, data: await store.protect(cookie) }) }
    catch { /* This store is unavailable on this platform. */ }
  }
  if (!copies.length) throw new Error('No credential store is available')
  const temporary = file + '.' + process.pid + '.tmp'
  try {
    await mkdir(dirname(file), { recursive: true })
    await writeFile(temporary, JSON.stringify({ copies }), { mode: 0o600 })
    await rename(temporary, file)
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined)
  }
}

export const communitySessionFile = {
  load: readCookie,
  save: saveCookie,
  clear() { return rm(file, { force: true }) },
}
