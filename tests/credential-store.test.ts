import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { SessionProtector } from '../server/credential-store.ts'

/**
 * A stand-in store that keeps its cipher in the open, so the test needs no
 * credential store. The format names the store, like the real ones do.
 */
function fakeStore(format: 'safeStorage' | 'dpapi'): SessionProtector {
  return {
    format,
    async protect(plain: string) { return format + ':' + plain },
    async unprotect(cipher: string) {
      if (!cipher.startsWith(format + ':')) throw new Error('the cipher belongs to another store')
      return cipher.slice(format.length + 1)
    },
  }
}

// The data directory is read when the module loads, so it is set before the import.
const directory = await mkdtemp(join(tmpdir(), 'cloud-music-session-'))
const previousDirectory = process.env.CLOUDMUSIC_DATA_DIR
process.env.CLOUDMUSIC_DATA_DIR = directory
const { communitySessionFile, setSessionProtector } = await import('../server/session-file.ts')
const sessionFile = join(directory, 'community-session.dat')

test('a session written by the previous store is read and rewritten in the current envelope', async () => {
  const legacy = fakeStore('dpapi')
  setSessionProtector(fakeStore('safeStorage'), legacy)

  // A file from before the envelope existed holds the raw protected value.
  await writeFile(sessionFile, await legacy.protect('MUSIC_U=token'), 'ascii')

  assert.equal(await communitySessionFile.load(), 'MUSIC_U=token')
  const rewritten = JSON.parse(await readFile(sessionFile, 'utf8'))
  assert.deepEqual(rewritten.copies, [
    { format: 'safeStorage', data: 'safeStorage:MUSIC_U=token' },
    { format: 'dpapi', data: 'dpapi:MUSIC_U=token' },
  ])
  assert.equal(await communitySessionFile.load(), 'MUSIC_U=token')
})

test('a session from a store this build cannot read leaves the app signed out', async () => {
  setSessionProtector(fakeStore('dpapi'), fakeStore('dpapi'))
  await writeFile(sessionFile, JSON.stringify({ copies: [{ format: 'safeStorage', data: 'safeStorage:value' }] }), 'utf8')

  assert.equal(await communitySessionFile.load(), '')
})

test('a session keeps a copy that the other build can read', async () => {
  setSessionProtector(fakeStore('safeStorage'), fakeStore('dpapi'))
  await communitySessionFile.save('MUSIC_U=token')

  const stored = JSON.parse(await readFile(sessionFile, 'utf8'))
  assert.deepEqual(stored.copies.map((copy: { format: string }) => copy.format), ['safeStorage', 'dpapi'])

  // The other build reads the copy it can open.
  setSessionProtector(fakeStore('dpapi'), fakeStore('dpapi'))
  assert.equal(await communitySessionFile.load(), 'MUSIC_U=token')
})

test('a removed session file leaves the app signed out', async () => {
  setSessionProtector(fakeStore('safeStorage'), fakeStore('dpapi'))
  await communitySessionFile.clear()

  assert.equal(await communitySessionFile.load(), '')
})

test.after(async () => {
  if (previousDirectory === undefined) delete process.env.CLOUDMUSIC_DATA_DIR
  else process.env.CLOUDMUSIC_DATA_DIR = previousDirectory
  await rm(directory, { recursive: true, force: true })
})
