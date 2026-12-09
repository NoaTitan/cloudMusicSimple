import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { maxBackgroundBytes } from '../shared/music.ts'
import { ServiceError } from './player.ts'
import { settingsDirectory } from './settings-file.ts'

export type BackgroundType = 'png' | 'jpeg' | 'webp' | 'gif'

export interface BackgroundImage {
  type: BackgroundType
  data: Buffer
  etag: string
}

const contentTypes: Record<BackgroundType, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
}

const fileNames: Record<BackgroundType, string> = {
  png: 'background.png',
  jpeg: 'background.jpg',
  webp: 'background.webp',
  gif: 'background.gif',
}

export function backgroundContentType(type: BackgroundType) {
  return contentTypes[type]
}

export function detectImageType(data: Uint8Array): BackgroundType | null {
  if (data.length < 12) return null
  const [a, b, c, d] = [data[0], data[1], data[2], data[3]]
  if (a === 0xff && b === 0xd8 && c === 0xff) return 'jpeg'
  if (a === 0x89 && b === 0x50 && c === 0x4e && d === 0x47) return 'png'
  if (a === 0x47 && b === 0x49 && c === 0x46 && d === 0x38) return 'gif'
  if (a === 0x52 && b === 0x49 && c === 0x46 && d === 0x46 && data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50) return 'webp'
  return null
}

export function createBackgroundFile(directory: string) {
  const path = (type: BackgroundType) => join(directory, fileNames[type])
  const types = Object.keys(fileNames) as BackgroundType[]
  let cached: BackgroundImage | null | undefined
  let pending: Promise<BackgroundImage | null> | undefined
  let generation = 0

  const image = (type: BackgroundType, data: Uint8Array): BackgroundImage => {
    const buffer = Buffer.from(data)
    return { type, data: buffer, etag: `"${createHash('sha256').update(buffer).digest('hex')}"` }
  }

  return {
    async save(data: Uint8Array): Promise<BackgroundImage> {
      const type = detectImageType(data)
      if (!type) throw new ServiceError(400, 'INVALID_INPUT', '只支持 PNG、JPEG、WebP 或 GIF 图片')
      if (data.length > maxBackgroundBytes) throw new ServiceError(413, 'INVALID_INPUT', '图片太大，请换一张 8 MB 以内的图片')
      await mkdir(directory, { recursive: true })
      for (const other of types) {
        if (other !== type) await rm(path(other), { force: true }).catch(() => undefined)
      }
      await writeFile(path(type), data, { mode: 0o600 })
      const saved = image(type, data)
      // A save supersedes any disk read that was already in flight.
      generation++
      cached = saved
      return saved
    },
    async load(): Promise<BackgroundImage | null> {
      if (cached !== undefined) return cached
      if (pending) return pending
      const version = generation
      const request = (async () => {
        for (const type of types) {
          try {
            const loaded = image(type, await readFile(path(type)))
            if (version === generation) cached = loaded
            return version === generation ? loaded : cached ?? null
          } catch { /* Try the next extension. */ }
        }
        if (version === generation) cached = null
        return version === generation ? null : cached ?? null
      })()
      pending = request
      try { return await request }
      finally { if (pending === request) pending = undefined }
    },
    async clear(): Promise<void> {
      generation++
      cached = null
      for (const type of types) await rm(path(type), { force: true }).catch(() => undefined)
    },
  }
}

export const backgroundFile = createBackgroundFile(settingsDirectory)
