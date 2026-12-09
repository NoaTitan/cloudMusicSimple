import assert from 'node:assert/strict'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { maxBackgroundBytes } from '../shared/music.ts'
import { backgroundFile, createBackgroundFile, detectImageType } from '../server/background-file.ts'
import { playerHost, playerOrigin, playerPort, serveApi } from '../server/index.ts'
import { ServiceError } from '../server/player.ts'

const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const jpeg = Buffer.from('ffd8ffe000104a4649460001', 'hex')
const gif = Buffer.from('474946383961000100000000', 'hex')
const webp = Buffer.from('524946461a00000057454250', 'hex')

async function withDirectory(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'cloud-music-background-'))
  try { await run(directory) } finally { await rm(directory, { recursive: true, force: true }) }
}

test('only real image headers are accepted as a background', () => {
  assert.equal(detectImageType(png), 'png')
  assert.equal(detectImageType(jpeg), 'jpeg')
  assert.equal(detectImageType(gif), 'gif')
  assert.equal(detectImageType(webp), 'webp')
  assert.equal(detectImageType(Buffer.from('not an image at all')), null)
  assert.equal(detectImageType(Buffer.from('8950', 'hex')), null)
})

test('a saved background survives a reload and replacing it leaves a single file', async () => {
  await withDirectory(async (directory) => {
    const file = createBackgroundFile(directory)
    assert.equal(await file.load(), null)
    const saved = await file.save(png)
    assert.match(saved.etag, /^"[a-f0-9]{64}"$/)

    const reloaded = createBackgroundFile(directory)
    const loaded = await reloaded.load()
    assert.equal(loaded?.type, 'png')
    assert.deepEqual(loaded?.data, png)
    assert.equal(loaded?.etag, saved.etag)
    assert.equal(await reloaded.load(), loaded)

    await reloaded.save(jpeg)
    const replaced = await reloaded.load()
    assert.equal(replaced?.type, 'jpeg')
    assert.deepEqual(replaced?.data, jpeg)
    assert.notEqual(replaced?.etag, loaded?.etag)
    assert.deepEqual(await readdir(directory), ['background.jpg'])
    await reloaded.clear()
    assert.equal(await reloaded.load(), null)
  })
})

test('background metadata routes support HEAD, ETag revalidation and empty 304 bodies', async t => {
  const image = { type: 'png' as const, data: png, etag: '"fixture-etag"' }
  t.mock.method(backgroundFile, 'load', async () => image)
  const request = (method: string, headers: Record<string, string> = {}) => ({
    method,
    url: '/api/background',
    headers: { host: `${playerHost}:${playerPort}`, origin: playerOrigin, ...headers },
    async *[Symbol.asyncIterator]() {},
  }) as unknown as IncomingMessage
  const response = () => {
    const state = { status: 0, headers: {} as Record<string, unknown>, body: Buffer.alloc(0) }
    const stream = {
      writeHead(status: number, headers: Record<string, unknown>) {
        state.status = status
        state.headers = headers
        return stream
      },
      end(chunk?: unknown) {
        state.body = chunk ? Buffer.from(chunk as Uint8Array) : Buffer.alloc(0)
        return stream
      },
    } as unknown as ServerResponse
    return { stream, state }
  }

  const head = response()
  await serveApi(request('HEAD'), head.stream)
  assert.equal(head.state.status, 200)
  assert.equal(head.state.headers.ETag, image.etag)
  assert.equal(head.state.headers['Content-Length'], png.length)
  assert.equal(head.state.body.length, 0)

  const cached = response()
  await serveApi(request('GET', { 'if-none-match': image.etag }), cached.stream)
  assert.equal(cached.state.status, 304)
  assert.equal(cached.state.headers.ETag, image.etag)
  assert.equal(cached.state.body.length, 0)

  const full = response()
  await serveApi(request('GET'), full.stream)
  assert.equal(full.state.status, 200)
  assert.deepEqual(full.state.body, png)
})

test('unsupported and oversized uploads are rejected without touching the stored background', async () => {
  await withDirectory(async (directory) => {
    const file = createBackgroundFile(directory)
    await file.save(png)
    await assert.rejects(
      () => file.save(Buffer.from('hello world, not an image')),
      (error: unknown) => error instanceof ServiceError && error.status === 400,
    )
    await assert.rejects(
      () => file.save(Buffer.concat([png, Buffer.alloc(maxBackgroundBytes)])),
      (error: unknown) => error instanceof ServiceError && error.status === 413,
    )
    assert.equal((await file.load())?.type, 'png')
  })
})
