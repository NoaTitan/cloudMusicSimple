import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { libraryCacheMaxAgeMs, parseLibraryCache, type Playlist, type TrackList } from '../shared/music.ts'
import { createLibraryCache } from '../server/library-cache.ts'

const song = { id: '500', title: '曲目', artist: '歌手', album: '专辑', duration: 30, availability: 'available' as const }
const playlist: Playlist = { id: '900', title: '歌单', count: 3, artwork: { url: 'https://p1.music.126.net/cover.jpg' } }
const daily: TrackList = { songs: [song], total: 1, incomplete: false }

test('a well-formed cache parses and an account mismatch, corruption, or old file returns null', () => {
  const now = 1_700_000_000_000
  const stored = { accountId: '42', savedAt: now - 1000, playlists: [playlist], likedIds: ['500', '501'], daily }
  assert.deepEqual(parseLibraryCache(stored, now), { accountId: '42', savedAt: now - 1000, playlists: [playlist], likedIds: ['500', '501'], daily })

  // A cache older than a week cannot describe today's recommendations.
  assert.equal(parseLibraryCache({ ...stored, savedAt: now - libraryCacheMaxAgeMs - 1 }, now), null)
  assert.equal(parseLibraryCache({ ...stored, savedAt: now - libraryCacheMaxAgeMs }, now)?.accountId, '42')
  // A file from the future means a different clock wrote it.
  assert.equal(parseLibraryCache({ ...stored, savedAt: now + libraryCacheMaxAgeMs + 1 }, now), null)

  assert.equal(parseLibraryCache(null, now), null)
  assert.equal(parseLibraryCache('cache', now), null)
  assert.equal(parseLibraryCache({ ...stored, accountId: 'not an id' }, now), null)
  assert.equal(parseLibraryCache({ ...stored, savedAt: 'yesterday' }, now), null)
  assert.equal(parseLibraryCache({ ...stored, playlists: 'none' }, now), null)
  assert.equal(parseLibraryCache({ ...stored, likedIds: [500] }, now), null)
  assert.equal(parseLibraryCache({ ...stored, likedIds: ['../escape'] }, now), null)
  assert.equal(parseLibraryCache({ ...stored, daily: { songs: [{ ...song, availability: 'weird' }] } }, now), null)
  assert.equal(parseLibraryCache({ ...stored, daily: { songs: [{ ...song, id: '' }] } }, now), null)
  assert.equal(parseLibraryCache({ ...stored, playlists: [{ title: '没有 id' }] }, now), null)
})

test('a stored library round-trips and only the refreshed section changes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cloud-music-library-'))
  try {
    const cache = createLibraryCache(directory)
    assert.equal(await cache.load('42'), null)
    await cache.save('42', { playlists: [playlist] })
    await cache.save('42', { likedIds: ['500'] })
    assert.deepEqual(await cache.load('42'), {
      accountId: '42', savedAt: (await cache.load('42'))?.savedAt, playlists: [playlist], likedIds: ['500'], daily: null,
    })
    await cache.save('42', { daily })
    const loaded = await cache.load('42')
    assert.deepEqual(loaded?.playlists, [playlist])
    assert.deepEqual(loaded?.likedIds, ['500'])
    assert.deepEqual(loaded?.daily, daily)
    // Nothing secret may reach the file: only the ids and titles the interface already shows.
    const text = await readFile(join(directory, 'library-cache.json'), 'utf8')
    assert.doesNotMatch(text, /MUSIC_U|cookie|token|csrf/i)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('another account, a corrupt file, and a cleared cache all read as empty', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cloud-music-library-'))
  try {
    const cache = createLibraryCache(directory)
    await cache.save('42', { playlists: [playlist] })
    assert.equal(await cache.load('99'), null)
    await writeFile(join(directory, 'library-cache.json'), '{ torn', 'utf8')
    assert.equal(await createLibraryCache(directory).load('42'), null)

    await cache.save('42', { playlists: [playlist] })
    await cache.clear()
    assert.equal(await cache.load('42'), null)
    assert.equal(await createLibraryCache(directory).load('42'), null)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('serialized writes leave a complete file and do not resurrect a cleared login', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cloud-music-library-'))
  try {
    const cache = createLibraryCache(directory)
    // A clear must win over a save that was already queued, because the account has signed out.
    const saving = cache.save('42', { playlists: [playlist], likedIds: ['500'], daily })
    const clearing = cache.clear()
    await Promise.all([saving, clearing])
    assert.equal(await cache.load('42'), null)

    await Promise.all([
      cache.save('42', { playlists: [playlist] }),
      cache.save('42', { likedIds: ['500'] }),
      cache.save('42', { daily }),
    ])
    const loaded = await cache.load('42')
    assert.deepEqual(loaded, {
      accountId: '42', savedAt: loaded?.savedAt, playlists: [playlist], likedIds: ['500'], daily,
    })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
