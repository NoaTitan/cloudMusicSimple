import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PageCache, pageCacheTtlMs } from '../src/page-cache.ts'

test('a successful page stays fresh for ten minutes and can be refreshed early', async context => {
  let time = 1000
  context.mock.method(Date, 'now', () => time)
  const cache = new PageCache<number>()
  let requests = 0
  const fetchPage = async () => ++requests

  assert.equal(await cache.load('daily', fetchPage), 1)
  time += pageCacheTtlMs - 1
  assert.deepEqual(cache.read('daily'), { data: 1, fresh: true })
  assert.equal(await cache.load('daily', fetchPage), 1)
  time++
  assert.deepEqual(cache.read('daily'), { data: 1, fresh: false })
  assert.equal(await cache.load('daily', fetchPage), 2)
  assert.equal(await cache.load('daily', fetchPage, true), 3)
  assert.equal(await cache.load('favorites', fetchPage), 4)
  assert.equal(await cache.load('daily', fetchPage), 3)
})

test('concurrent navigation shares a request and a previous session cannot refill cleared pages', async () => {
  const cache = new PageCache<string>()
  let finish!: (value: string) => void
  const previous = new Promise<string>(resolve => { finish = resolve })
  const first = cache.load('playlists/a', () => previous)
  assert.equal(cache.load('playlists/a', async () => 'duplicate', true), first)
  cache.clear()
  assert.equal(await cache.load('playlists/a', async () => 'new account'), 'new account')
  finish('old account')
  await first
  assert.deepEqual(cache.read('playlists/a'), { data: 'new account', fresh: true })
})

test('deleting a page forces a new request and an in-flight request cannot refill it', async () => {
  const cache = new PageCache<string>()
  let finish!: (value: string) => void
  const pending = new Promise<string>(resolve => { finish = resolve })
  const stale = cache.load('favorites', () => pending)
  cache.delete('favorites')
  assert.equal(await cache.load('favorites', async () => 'fresh'), 'fresh')
  finish('stale')
  await stale
  assert.deepEqual(cache.read('favorites'), { data: 'fresh', fresh: true })
})

test('refresh failures preserve the last success and a first-time failure remains retryable', async () => {
  const cache = new PageCache<string[]>()
  const offline = async () => { throw new Error('offline') }
  await cache.load('search?q=empty', async () => [])
  await assert.rejects(cache.load('search?q=empty', offline, true), /offline/)
  assert.deepEqual(cache.read('search?q=empty')?.data, [])
  await assert.rejects(cache.load('search?q=retry', offline), /offline/)
  assert.equal(cache.read('search?q=retry'), undefined)
  assert.deepEqual(await cache.load('search?q=retry', async () => ['song']), ['song'])
})

test('entry and payload limits evict the least recently used pages', async () => {
  const entries = new PageCache<string>({ maxEntries: 2 })
  await entries.load('a', async () => 'a')
  await entries.load('b', async () => 'b')
  assert.equal(entries.read('a')?.data, 'a')
  await entries.load('c', async () => 'c')
  assert.equal(entries.read('b'), undefined)
  assert.equal(entries.read('a')?.data, 'a')
  assert.equal(entries.read('c')?.data, 'c')

  const weighted = new PageCache<string[]>({ maxWeight: 4, weightOf: page => page.length })
  await weighted.load('large', async () => ['one', 'two'])
  await weighted.load('small', async () => ['three'])
  assert.equal(weighted.read('large')?.data.length, 2)
  await weighted.load('next', async () => ['four', 'five'])
  assert.equal(weighted.read('small'), undefined)
  assert.equal(weighted.read('large')?.data.length, 2)
  assert.equal(weighted.read('next')?.data.length, 2)
})

test('seeded pages are visible immediately, read as expired, and still trigger a refresh', async context => {
  const cache = new PageCache<string>()
  cache.seed('daily', 'cached')
  assert.deepEqual(cache.read('daily'), { data: 'cached', fresh: false })
  // A stale seed is exactly what the view shows while the real request is in flight.
  let requests = 0
  assert.equal(await cache.load('daily', async () => `fresh ${++requests}`), 'fresh 1')
  assert.deepEqual(cache.read('daily'), { data: 'fresh 1', fresh: true })
  context.mock.method(Date, 'now', () => 1000)
  assert.deepEqual(cache.read('favorites'), undefined)
})

test('expired pages are released while the requested stale page remains a refresh fallback', async context => {
  let time = 1000
  context.mock.method(Date, 'now', () => time)
  const cache = new PageCache<string>()
  await cache.load('old', async () => 'old')
  time += pageCacheTtlMs + 1
  await cache.load('current', async () => 'current')
  time += pageCacheTtlMs + 1
  assert.deepEqual(cache.read('current'), { data: 'current', fresh: false })
  assert.equal(cache.read('old'), undefined)
})
