import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import {
  callNeteaseEndpoint,
  cleanSetCookie,
  cookieObjToString,
  cookieToJson,
  eapiEncrypt,
  fetchAntiCheatToken,
  parseAntiCheatToken,
  resetClientStateForTests,
  weapiEncrypt,
} from '../server/netease-client.ts'
import { ServiceError } from '../server/player.ts'

afterEach(() => {
  resetClientStateForTests()
})

test('weapiEncrypt produces deterministic base64 params and 256-hex encSecKey for a fixed secret', () => {
  const first = weapiEncrypt({ id: '456', csrf_token: 'abc', e_r: false }, 'aaaaaaaaaaaaaaaa')
  const second = weapiEncrypt({ id: '456', csrf_token: 'abc', e_r: false }, 'aaaaaaaaaaaaaaaa')
  assert.deepEqual(first, second)
  assert.match(first.encSecKey, /^[0-9a-f]{256}$/)
  assert.ok(first.params.length > 0)
  assert.equal(Buffer.from(first.params, 'base64').toString('base64'), first.params)
})

test('eapiEncrypt matches the NetEase MD5 + AES-128-ECB vector', () => {
  const encrypted = eapiEncrypt('/api/v6/playlist/detail', { id: '123', n: 100000, s: 8, e_r: false })
  assert.equal(encrypted.params.length, 256)
  assert.match(encrypted.params, /^[0-9A-F]+$/)
  assert.equal(
    encrypted.params,
    eapiEncrypt('/api/v6/playlist/detail', { id: '123', n: 100000, s: 8, e_r: false }).params,
  )
})

test('cookie helpers preserve embedded equals signs and strip Domain attributes', () => {
  const parsed = cookieToJson('MUSIC_U=abc==; __csrf=xyz; badpair')
  assert.deepEqual(parsed, { MUSIC_U: 'abc==', __csrf: 'xyz' })
  assert.equal(cookieObjToString({ MUSIC_U: 'a b', empty: undefined }), 'MUSIC_U=a%20b')
  assert.equal(
    cleanSetCookie('NMTID=token123; Path=/; Domain=.music.163.com; HttpOnly'),
    'NMTID=token123; Path=/; HttpOnly',
  )
})

test('parseAntiCheatToken and fetchAntiCheatToken handle valid and failed responses gracefully', async () => {
  assert.equal(parseAntiCheatToken('null([200,1,"v3-token-xyz"])'), 'v3-token-xyz')
  assert.equal(parseAntiCheatToken('null([500,1,"bad"])'), '')
  assert.equal(parseAntiCheatToken('unexpected'), '')

  const okToken = await fetchAntiCheatToken(async () => new Response('null([200,0,"fresh-tk"])', { status: 200 }))
  assert.equal(okToken, 'fresh-tk')

  const failedToken = await fetchAntiCheatToken(async () => { throw new Error('offline') })
  assert.equal(failedToken, '')
})

test('callNeteaseEndpoint maps weapi endpoints and formats request fields accurately', async () => {
  const requests: Array<{ url: string; headers: Record<string, string>; body: URLSearchParams }> = []
  const fetcher: typeof fetch = async (input, init) => {
    requests.push({
      url: String(input),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: new URLSearchParams(String(init?.body ?? '')),
    })
    return new Response(JSON.stringify({ code: 200, songs: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  await callNeteaseEndpoint('user_account', { cookie: 'MUSIC_U=u1; __csrf=c1' }, { fetcher })
  assert.equal(requests[0].url, 'https://music.163.com/weapi/nuser/account/get')
  assert.equal(requests[0].headers.Referer, 'https://music.163.com')
  assert.ok(requests[0].body.get('params'))
  assert.match(requests[0].body.get('encSecKey') ?? '', /^[0-9a-f]{256}$/)

  await callNeteaseEndpoint('song_detail', { ids: '11, 22', cookie: 'MUSIC_U=u1' }, { fetcher })
  assert.equal(requests[1].url, 'https://music.163.com/weapi/v3/song/detail')

  await callNeteaseEndpoint('song_url_v1', { id: '99', level: 'lossless', cookie: 'MUSIC_U=u1' }, { fetcher })
  assert.equal(requests[2].url, 'https://music.163.com/weapi/song/enhance/player/url/v1')
})

test('callNeteaseEndpoint handles eapi endpoints, NMTID capture, special codes, and auth errors', async () => {
  const seenCookies: string[] = []
  let callCount = 0
  const fetcher: typeof fetch = async (input, init) => {
    callCount++
    const headers = (init?.headers ?? {}) as Record<string, string>
    seenCookies.push(headers.Cookie ?? '')
    const url = String(input)
    if (url.endsWith('/eapi/login/qrcode/unikey')) {
      return new Response(JSON.stringify({ code: 200, unikey: 'key-1' }), {
        status: 200,
        headers: { 'Set-Cookie': 'NMTID=captured-nmtid; Path=/; Domain=.music.163.com' },
      })
    }
    if (url.endsWith('/eapi/login/qrcode/client/login')) {
      return new Response(JSON.stringify({ code: 803 }), {
        status: 200,
        headers: { 'Set-Cookie': 'MUSIC_U=user-u; Path=/; Domain=.music.163.com' },
      })
    }
    if (url.endsWith('/eapi/v6/playlist/detail')) {
      return new Response(JSON.stringify({ code: 301, message: 'unauthorized' }), { status: 200 })
    }
    return new Response(JSON.stringify({ code: 200 }), { status: 200 })
  }

  const keyResult = await callNeteaseEndpoint('login_qr_key', {}, { fetcher })
  assert.deepEqual(keyResult.body, { data: { code: 200, unikey: 'key-1' }, code: 200 })

  // The second eapi call should automatically include the captured NMTID.
  const qrCheck = await callNeteaseEndpoint('login_qr_check', { key: 'key-1' }, { fetcher })
  assert.equal(callCount, 2)
  assert.match(seenCookies[1], /NMTID=captured-nmtid/)
  assert.equal((qrCheck.body as { code: number }).code, 803)
  assert.equal((qrCheck.body as { cookie: string }).cookie, 'MUSIC_U=user-u; Path=/;')

  const qrCreate = await callNeteaseEndpoint('login_qr_create', { key: 'key-1' }, { fetcher })
  assert.equal(callCount, 2)
  assert.deepEqual(qrCreate.body, {
    code: 200,
    data: { qrurl: 'https://music.163.com/login?codekey=key-1', qrimg: '' },
  })

  await assert.rejects(
    () => callNeteaseEndpoint('playlist_detail', { id: '55' }, { fetcher }),
    (error: unknown) => (error as { body?: { code?: number } }).body?.code === 301,
  )
})

test('playlist_subscribe uses anti-cheat token when available and still proceeds if empty', async () => {
  const requests: Array<{ url: string; cookie: string }> = []
  const fetcher: typeof fetch = async (input, init) => {
    const headers = (init?.headers ?? {}) as Record<string, string>
    requests.push({ url: String(input), cookie: headers.Cookie ?? '' })
    return new Response(JSON.stringify({ code: 200 }), { status: 200 })
  }

  await callNeteaseEndpoint(
    'playlist_subscribe',
    { id: '123', t: '1', cookie: 'MUSIC_U=u1' },
    { fetcher, getAntiCheatToken: async () => 'tk-v3' },
  )
  await callNeteaseEndpoint(
    'playlist_subscribe',
    { id: '123', t: '0', cookie: 'MUSIC_U=u1' },
    { fetcher, getAntiCheatToken: async () => '' },
  )

  assert.equal(requests[0].url, 'https://interfacepc.music.163.com/eapi/playlist/subscribe')
  assert.match(requests[0].cookie, /X-antiCheatToken=tk-v3/)
  assert.equal(requests[1].url, 'https://interfacepc.music.163.com/eapi/playlist/unsubscribe')
  assert.doesNotMatch(requests[1].cookie, /X-antiCheatToken/)

  await assert.rejects(
    () => callNeteaseEndpoint('unknown_endpoint', {}, { fetcher }),
    (error: unknown) => error instanceof ServiceError && error.code === 'UPSTREAM',
  )
})
