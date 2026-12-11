import { constants, createCipheriv, createHash, publicEncrypt, randomBytes } from 'node:crypto'
import { ServiceError } from './player.ts'

export type NeteaseResult = { body: unknown; cookie: string[] }
type Json = Record<string, unknown>

export interface NeteaseClientDeps {
  fetcher?: typeof fetch
  getAntiCheatToken?: () => Promise<string>
}

const DOMAIN = 'https://music.163.com'
const EAPI_DOMAIN = 'https://interfacepc.music.163.com'
const DUN_V3_URL = 'https://ac.dun.163yun.com/v3/b?pn=YD00000558929251'

const PRESET_KEY = '0CoJUm6Qyw8W8jud'
const WEAPI_IV = '0102030405060708'
const EAPI_KEY = 'e82ckenh8dichen8'
const BASE62 = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
const RSA_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDgtQn2JZ34ZC28NWYpAUd98iZ37BUrX/aKzmFbt7clFSs6sXqHauqKWqdtLkF2KexO40H1YTX8z2lSgBBOAxLsvaklV8k4cBFK9snQXE9/DDaFt6Rr7iVZMldczhC0JNgTz+SHXT6CBHuX3e9SdB1Ua44oncaTWz7OBGLbCiK45wIDAQAB
-----END PUBLIC KEY-----`

const WEAPI_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Edg/124.0.0.0'
const EAPI_IPHONE_USER_AGENT = 'NeteaseMusic 9.0.90/5038 (iPhone; iOS 16.2; zh_CN)'
const EAPI_OSX_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'

const SPECIAL_STATUS_CODES = new Set([201, 302, 400, 502, 800, 801, 802, 803])

const osMap: Record<string, { os: string; appver: string; osver: string; channel: string }> = {
  pc: {
    os: 'pc',
    appver: '3.1.17.204416',
    osver: 'Microsoft-Windows-10-Professional-build-19045-64bit',
    channel: 'netease',
  },
  linux: {
    os: 'linux',
    appver: '1.2.1.0428',
    osver: 'Deepin 20.9',
    channel: 'netease',
  },
  android: {
    os: 'android',
    appver: '8.20.20.231215173437',
    osver: '14',
    channel: 'xiaomi',
  },
  iphone: {
    os: 'iPhone OS',
    appver: '9.0.90',
    osver: '16.2',
    channel: 'distribution',
  },
  osx: {
    os: 'osx',
    appver: '3.1.10.5100',
    osver: '15.5',
    channel: 'netease',
  },
}

// Generated once per process to mirror the desktop client session identifier.
const WNMCID = (() => {
  const letters = 'abcdefghijklmnopqrstuvwxyz'
  let prefix = ''
  const bytes = randomBytes(6)
  for (let i = 0; i < 6; i++) prefix += letters[bytes[i] % letters.length]
  return `${prefix}.${Date.now()}.01.0`
})()

let cachedNmtid = ''
let nmtidRetriesLeft = 3

/** Reset mutable probe state so unit tests stay deterministic. */
export function resetClientStateForTests() {
  cachedNmtid = ''
  nmtidRetriesLeft = 3
}

function record(value: unknown): Json {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {}
}

function randomBase62Key(length = 16): string {
  const bytes = randomBytes(length)
  let key = ''
  for (let i = 0; i < length; i++) key += BASE62[bytes[i] % BASE62.length]
  return key
}

function aes128CbcBase64(plainText: string, key: string, iv: string): string {
  const cipher = createCipheriv('aes-128-cbc', Buffer.from(key, 'utf8'), Buffer.from(iv, 'utf8'))
  return Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]).toString('base64')
}

/** Encrypt payload using NetEase weapi double AES-128-CBC + raw RSA-1024. */
export function weapiEncrypt(object: Json, secretKey = randomBase62Key(16)): { params: string; encSecKey: string } {
  const text = JSON.stringify(object)
  const first = aes128CbcBase64(text, PRESET_KEY, WEAPI_IV)
  const params = aes128CbcBase64(first, secretKey, WEAPI_IV)
  const reversed = Buffer.from(secretKey.split('').reverse().join(''), 'utf8')
  // NetEase RSA uses raw 128-byte zero-left-padded input (no PKCS#1 padding).
  const padded = Buffer.concat([Buffer.alloc(Math.max(0, 128 - reversed.length)), reversed])
  const encSecKey = publicEncrypt(
    { key: RSA_PUBLIC_KEY, padding: constants.RSA_NO_PADDING },
    padded,
  ).toString('hex')
  return { params, encSecKey }
}

/** Encrypt payload using NetEase eapi MD5 + AES-128-ECB. */
export function eapiEncrypt(uri: string, object: Json): { params: string } {
  const text = JSON.stringify(object)
  const digest = createHash('md5').update(`nobody${uri}use${text}md5forencrypt`).digest('hex')
  const plain = `${uri}-36cd479b6b5-${text}-36cd479b6b5-${digest}`
  const cipher = createCipheriv('aes-128-ecb', Buffer.from(EAPI_KEY, 'utf8'), null)
  const params = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]).toString('hex').toUpperCase()
  return { params }
}

/** Parse semicolon-delimited cookies while preserving '=' inside values. */
export function cookieToJson(cookie: string): Record<string, string> {
  if (!cookie) return {}
  const result: Record<string, string> = {}
  for (const pair of cookie.split(';')) {
    const sep = pair.indexOf('=')
    if (sep <= 0) continue
    const key = pair.slice(0, sep).trim()
    const value = pair.slice(sep + 1).trim()
    if (key) result[key] = value
  }
  return result
}

export function cookieObjToString(cookie: Record<string, string | undefined>): string {
  const parts: string[] = []
  for (const [key, value] of Object.entries(cookie)) {
    if (!key || value === undefined) continue
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
  }
  return parts.join('; ')
}

export function cleanSetCookie(cookie: string): string {
  return cookie.replace(/\s*Domain=[^(;|$)]+;*/, '')
}

export function parseAntiCheatToken(body: string): string {
  const match = /null\(\[(\d+),\d+,"([^"]+)"\]\)/.exec(body)
  return match?.[1] === '200' ? match[2] : ''
}

/** Fetch a lightweight HTTP anti-cheat token without spawning jsdom; degrades cleanly on failure. */
export async function fetchAntiCheatToken(fetcher: typeof fetch = fetch): Promise<string> {
  try {
    const response = await fetcher(DUN_V3_URL, { signal: AbortSignal.timeout(8000) })
    if (!response.ok) return ''
    return parseAntiCheatToken(await response.text())
  } catch {
    return ''
  }
}

function processCookieObject(cookie: Record<string, string>, mode: 'weapi' | 'eapi'): Record<string, string> {
  const nuid = randomBytes(32).toString('hex')
  const os = osMap[cookie.os] ?? osMap.pc
  const processed: Record<string, string> = {
    ...cookie,
    __remember_me: 'true',
    ntes_kaola_ad: '1',
    _ntes_nuid: cookie._ntes_nuid || nuid,
    _ntes_nnid: cookie._ntes_nnid || `${nuid},${Date.now()}`,
    WNMCID: cookie.WNMCID || WNMCID,
    WEVNSM: cookie.WEVNSM || '1.0.0',
    osver: cookie.osver || os.osver,
    os: cookie.os || os.os,
    channel: cookie.channel || os.channel,
    appver: cookie.appver || os.appver,
  }
  if (cookie.deviceId) processed.deviceId = cookie.deviceId

  if (cookie.NMTID) {
    processed.NMTID = cookie.NMTID
  } else if (cachedNmtid) {
    processed.NMTID = cachedNmtid
  } else if (nmtidRetriesLeft <= 0 || mode !== 'eapi') {
    processed.NMTID = '00O' + randomBytes(19).toString('hex')
  }

  return processed
}

function generateRequestId(): string {
  return `${Date.now()}_${String(Math.floor(Math.random() * 1000)).padStart(4, '0')}`
}

function extractSetCookies(headers: Headers): string[] {
  if (typeof headers.getSetCookie === 'function') return headers.getSetCookie()
  const single = headers.get('set-cookie')
  return single ? [single] : []
}

async function sendRequest(
  uri: string,
  payload: Json,
  mode: 'weapi' | 'eapi',
  options: Json,
  checkToken: boolean,
  deps: NeteaseClientDeps,
): Promise<NeteaseResult> {
  const fetcher = deps.fetcher ?? fetch
  const token = checkToken ? await (deps.getAntiCheatToken ?? (() => fetchAntiCheatToken(fetcher)))() : ''

  const rawCookie = options.cookie
  const parsedCookie = typeof rawCookie === 'string'
    ? cookieToJson(rawCookie)
    : Object.fromEntries(
      Object.entries(record(rawCookie))
        .filter(([, value]) => value !== undefined && value !== null)
        .map(([key, value]) => [key, String(value)]),
    )
  const cookie = processCookieObject(parsedCookie, mode)
  const csrfToken = cookie.__csrf ?? ''
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
  }

  let url = ''
  let formFields: Record<string, string>

  if (mode === 'weapi') {
    headers.Referer = DOMAIN
    headers['User-Agent'] = WEAPI_USER_AGENT
    headers.Cookie = cookieObjToString(cookie)
    const body = { ...payload, csrf_token: csrfToken, e_r: false }
    formFields = weapiEncrypt(body)
    url = `${DOMAIN}/weapi/${uri.slice(5)}`
  } else {
    const headerObj: Record<string, string> = {
      osver: cookie.osver,
      os: cookie.os,
      appver: cookie.appver,
      versioncode: cookie.versioncode || '140',
      mobilename: cookie.mobilename || '',
      buildver: cookie.buildver || String(Date.now()).slice(0, 10),
      resolution: cookie.resolution || '1920x1080',
      __csrf: csrfToken,
      channel: cookie.channel,
      requestId: generateRequestId(),
    }
    if (cookie.deviceId) headerObj.deviceId = cookie.deviceId
    if (cookie.MUSIC_U) headerObj.MUSIC_U = cookie.MUSIC_U
    if (cookie.MUSIC_A) headerObj.MUSIC_A = cookie.MUSIC_A
    if (checkToken && token) headerObj['X-antiCheatToken'] = token
    if (cookie.NMTID) headerObj.NMTID = cookie.NMTID

    headers.Cookie = cookieObjToString(headerObj)
    headers['User-Agent'] = cookie.os === 'osx' ? EAPI_OSX_USER_AGENT : EAPI_IPHONE_USER_AGENT
    formFields = eapiEncrypt(uri, { ...payload, header: headerObj, e_r: false })
    url = `${EAPI_DOMAIN}/eapi/${uri.slice(5)}`
  }

  let response: Response
  try {
    response = await fetcher(url, {
      method: 'POST',
      headers,
      body: new URLSearchParams(formFields).toString(),
      signal: AbortSignal.timeout(15000),
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw { status: 502, body: { code: 502, msg: message }, cookie: [] }
  }

  const rawCookies = extractSetCookies(response.headers)
  let cleanedCookies: string[]
  if (mode === 'eapi' && !cachedNmtid && nmtidRetriesLeft > 0 && !cookie.NMTID) {
    nmtidRetriesLeft--
    cleanedCookies = rawCookies.map(entry => {
      const match = /(?:^|;\s*)NMTID=([^;]+)/.exec(entry)
      if (match?.[1]) cachedNmtid = match[1]
      return cleanSetCookie(entry)
    })
  } else {
    cleanedCookies = rawCookies.map(cleanSetCookie)
  }

  const rawText = await response.text()
  let parsedBody: unknown = rawText
  let status = response.status
  try {
    const json = JSON.parse(rawText) as Json
    if (json && typeof json === 'object' && !Array.isArray(json)) {
      if (json.code !== undefined) json.code = Number(json.code)
      parsedBody = json
      const bodyCode = typeof json.code === 'number' && Number.isFinite(json.code) ? json.code : undefined
      status = bodyCode ?? response.status
      if (bodyCode !== undefined && SPECIAL_STATUS_CODES.has(bodyCode)) status = 200
    }
  } catch {
    parsedBody = rawText
  }

  status = status > 100 && status < 600 ? status : 400
  const answer: NeteaseResult = { body: parsedBody, cookie: cleanedCookies }
  if (status === 200) return answer
  throw { ...answer, status }
}

/** Call one of the 19 NetEase endpoints used by CloudMusic Simple directly via native crypto + fetch. */
export async function callNeteaseEndpoint(
  name: string,
  options: Json = {},
  deps: NeteaseClientDeps = {},
): Promise<NeteaseResult> {
  switch (name) {
    case 'user_account':
      return sendRequest('/api/nuser/account/get', {}, 'weapi', options, false, deps)
    case 'login_qr_key': {
      const res = await sendRequest('/api/login/qrcode/unikey', { type: 3 }, 'eapi', options, false, deps)
      return { body: { data: res.body, code: 200 }, cookie: res.cookie }
    }
    case 'login_qr_check': {
      try {
        const res = await sendRequest(
          '/api/login/qrcode/client/login',
          { key: options.key, type: 3 },
          'eapi',
          options,
          false,
          deps,
        )
        return {
          body: { ...record(res.body), cookie: res.cookie.join(';') },
          cookie: res.cookie,
        }
      } catch (error) {
        const cookie = Array.isArray(record(error).cookie) ? (record(error).cookie as string[]) : []
        return { body: {}, cookie }
      }
    }
    case 'login_qr_create':
      return {
        body: {
          code: 200,
          data: {
            qrurl: `https://music.163.com/login?codekey=${String(options.key ?? '')}`,
            qrimg: '',
          },
        },
        cookie: [],
      }
    case 'song_detail': {
      const ids = String(options.ids ?? '')
        .split(/\s*,\s*/)
        .filter(Boolean)
      return sendRequest(
        '/api/v3/song/detail',
        { c: '[' + ids.map(id => `{"id":${id}}`).join(',') + ']' },
        'weapi',
        options,
        false,
        deps,
      )
    }
    case 'recommend_songs':
      return sendRequest(
        '/api/v3/discovery/recommend/songs',
        options.afresh !== undefined ? { afresh: options.afresh } : {},
        'weapi',
        options,
        false,
        deps,
      )
    case 'cloudsearch':
      return sendRequest(
        '/api/cloudsearch/pc',
        {
          s: options.keywords,
          type: options.type ?? 1,
          limit: options.limit ?? 30,
          offset: options.offset ?? 0,
          total: true,
        },
        'eapi',
        options,
        false,
        deps,
      )
    case 'likelist':
      return sendRequest('/api/song/like/get', { uid: options.uid }, 'eapi', options, false, deps)
    case 'playlist_detail':
      return sendRequest(
        '/api/v6/playlist/detail',
        { id: options.id, n: 100000, s: options.s ?? 8 },
        'eapi',
        options,
        false,
        deps,
      )
    case 'playmode_intelligence_list':
      return sendRequest(
        '/api/playmode/intelligence/list',
        {
          songId: options.id,
          type: 'fromPlayOne',
          playlistId: options.pid,
          startMusicId: options.sid ?? options.id,
          count: options.count ?? 1,
        },
        'eapi',
        options,
        false,
        deps,
      )
    case 'song_like': {
      const like = options.like !== 'false' && options.like !== false
      return sendRequest(
        '/api/song/like',
        { trackId: options.id, userid: options.uid, like },
        'eapi',
        options,
        false,
        deps,
      )
    }
    case 'playlist_subscribe': {
      const action = String(options.t) === '1' ? 'subscribe' : 'unsubscribe'
      return sendRequest(`/api/playlist/${action}`, { id: options.id }, 'eapi', options, true, deps)
    }
    case 'lyric_new':
      return sendRequest(
        '/api/song/lyric/v1',
        { id: options.id, cp: false, tv: 0, lv: 0, rv: 0, kv: 0, yv: 0, ytv: 0, yrv: 0 },
        'eapi',
        options,
        false,
        deps,
      )
    case 'song_chorus':
      return sendRequest(
        '/api/song/chorus',
        { ids: JSON.stringify([options.id]) },
        'eapi',
        options,
        false,
        deps,
      )
    case 'user_playlist':
      return sendRequest(
        '/api/user/playlist',
        {
          uid: options.uid,
          limit: options.limit ?? 30,
          offset: options.offset ?? 0,
          includeVideo: true,
        },
        'weapi',
        options,
        false,
        deps,
      )
    case 'recommend_resource':
      return sendRequest('/api/v1/discovery/recommend/resource', {}, 'weapi', options, false, deps)
    case 'personalized':
      return sendRequest(
        '/api/personalized/playlist',
        { limit: options.limit ?? 30, total: true, n: 1000 },
        'weapi',
        options,
        false,
        deps,
      )
    case 'top_playlist_highquality':
      return sendRequest(
        '/api/playlist/highquality/list',
        {
          cat: options.cat ?? '全部',
          limit: options.limit ?? 50,
          lasttime: options.before ?? 0,
          total: true,
        },
        'weapi',
        options,
        false,
        deps,
      )
    case 'song_url_v1':
      return sendRequest(
        '/api/song/enhance/player/url/v1',
        { ids: `[${String(options.id ?? '')}]`, level: options.level, encodeType: 'flac' },
        'weapi',
        options,
        false,
        deps,
      )
    default:
      throw new ServiceError(502, 'UPSTREAM', '网易云接口暂时不可用')
  }
}
