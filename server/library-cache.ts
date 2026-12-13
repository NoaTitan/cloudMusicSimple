import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { parseLibraryCache, type LibraryCache, type Playlist, type TrackList } from '../shared/music.ts'
import { dataDirectory } from './data-directory.ts'

export interface LibraryCacheStore {
  /** Returns the cached library or null when the file is missing, corrupt, stale, or from another account. */
  load(accountId: string): Promise<LibraryCache | null>
  /** Persist a partial snapshot, keeping the parts the caller did not supply. */
  save(accountId: string, patch: Partial<Pick<LibraryCache, 'playlists' | 'likedIds' | 'daily'>>): Promise<void>
  clear(): Promise<void>
}

/**
 * Serialises writes so a likes write racing a playlist write cannot interleave two temp files
 * and leave a torn library behind. Reads stay independent because they only ever see the renamed file.
 */
function createWriter() {
  let queue: Promise<void> = Promise.resolve()
  return (work: () => Promise<void>) => {
    // A rejected write must not poison the queue for the next one.
    queue = queue.then(work).catch(() => undefined)
    return queue
  }
}

/**
 * Build the library cache for one directory.
 * The factory takes the directory explicitly because tests must never touch the user's real data folder.
 */
export function createLibraryCache(directory: string): LibraryCacheStore {
  const file = join(directory, 'library-cache.json')
  const enqueue = createWriter()
  // A partial save has to merge with what is already on disk, so the last good copy is kept in memory.
  let current: LibraryCache | undefined
  // Bumped on every clear: a save queued before a sign-out must not write the old account back.
  let generation = 0

  async function read(accountId: string): Promise<LibraryCache | null> {
    if (current) return current.accountId === accountId ? current : null
    let text: string
    try { text = await readFile(file, 'utf8') }
    catch { return null }
    let value: unknown
    try { value = JSON.parse(text) }
    catch { return null }
    const cache = parseLibraryCache(value)
    // Another account's library would show the wrong playlists, so it is treated as absent.
    if (!cache || cache.accountId !== accountId) return null
    current = cache
    return cache
  }

  async function write(accountId: string, patch: Partial<Pick<LibraryCache, 'playlists' | 'likedIds' | 'daily'>>) {
    // Reload before merging so a process that just started still keeps the sections it did not refresh.
    const previous = current ?? await read(accountId)
    current = {
      accountId,
      savedAt: Date.now(),
      playlists: patch.playlists ?? previous?.playlists ?? [],
      likedIds: patch.likedIds ?? previous?.likedIds ?? [],
      daily: patch.daily === undefined ? previous?.daily ?? null : patch.daily,
    }
    const temporary = file + '.' + process.pid + '.tmp'
    try {
      await mkdir(dirname(file), { recursive: true })
      await writeFile(temporary, JSON.stringify(current), { mode: 0o600 })
      await rename(temporary, file)
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined)
    }
  }

  return {
    async load(accountId) {
      return read(accountId)
    },
    save(accountId, patch) {
      const version = generation
      // Reads the current generation lazily so a clear that happened while queued wins.
      return enqueue(async () => {
        if (version !== generation) return
        await write(accountId, patch)
      })
    },
    clear() {
      ++generation
      current = undefined
      return enqueue(async () => { await rm(file, { force: true }) })
    },
  }
}

/** The cache the desktop server writes into its own data directory. */
export const libraryCache = createLibraryCache(dataDirectory)