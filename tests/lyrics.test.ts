import assert from 'node:assert/strict'
import { test } from 'node:test'
import { activeLineIndex, normalizeLyrics, parseLrc, parseYrcLines } from '../shared/lyrics.ts'

test('LRC parses multiple timestamps, offsets and metadata in time order', () => {
  assert.deepEqual(parseLrc([
    '[ti:Fixture]',
    '[offset:-250]',
    '[00:10.00][00:12.50]Hello',
    '[00:05.25]World',
    '[00:01.2]Short fraction',
  ].join('\n')), {
    timed: true,
    lines: [
      { timeMs: 950, text: 'Short fraction' },
      { timeMs: 5000, text: 'World' },
      { timeMs: 9750, text: 'Hello' },
      { timeMs: 12250, text: 'Hello' },
    ],
  })
})

test('LRC falls back to plain text and removes duplicate timed lines', () => {
  assert.deepEqual(parseLrc('[ar:Artist]\n第一行\n\n第二行'), {
    timed: false,
    lines: [{ text: '第一行' }, { text: '第二行' }],
  })
  assert.deepEqual(parseLrc('[offset:-2000]\n[00:01.00]Same\n[00:01.00]Same'), {
    timed: true,
    lines: [{ timeMs: 0, text: 'Same' }],
  })
})

test('YRC line parsing joins word segments and ignores metadata', () => {
  assert.deepEqual(parseYrcLines([
    '{"t":0,"c":[{"tx":"作曲"}]}',
    '[1000,2000](1000,500,0)你(1500,500,0)好',
    '[3000,1000]世界',
  ].join('\n')), {
    timed: true,
    lines: [
      { timeMs: 1000, text: '你好' },
      { timeMs: 3000, text: '世界' },
    ],
  })
})

test('lyric normalization prefers timed LRC, then timed YRC, then untimed text', () => {
  const timedLrc = { lrc: { lyric: '[00:01.00]LRC' }, yrc: { lyric: '[2000,1000]YRC' } }
  assert.deepEqual(normalizeLyrics(timedLrc), { timed: true, lines: [{ timeMs: 1000, text: 'LRC' }] })
  assert.deepEqual(normalizeLyrics({ lrc: { lyric: 'Plain' }, yrc: { lyric: '[2000,1000]YRC' } }), {
    timed: true,
    lines: [{ timeMs: 2000, text: 'YRC' }],
  })
  assert.deepEqual(normalizeLyrics({ lrc: { lyric: 'Plain' } }), { timed: false, lines: [{ text: 'Plain' }] })
  assert.deepEqual(normalizeLyrics({}), { timed: false, lines: [] })
})

test('LRC translations match timestamps and leave untranslated rows in place', () => {
  assert.deepEqual(normalizeLyrics({
    lrc: { lyric: '[00:01.00]One\n[00:02.00]Two\n[00:03.00]Three' },
    tlyric: { lyric: '[00:03.000]三\n[00:01.0]一\n[00:02.25]未对齐' },
    yrc: { lyric: '[900,1000]One' },
    ytlrc: { lyric: '[00:00.900]一' },
  }), {
    timed: true,
    lines: [
      { timeMs: 1000, text: 'One', translation: '一' },
      { timeMs: 2000, text: 'Two' },
      { timeMs: 3000, text: 'Three', translation: '三' },
    ],
  })
})

test('aligned YRC translations are used when ordinary lyrics have no matching translation', () => {
  assert.deepEqual(normalizeLyrics({
    lrc: { lyric: '[00:01.00]One\n[00:03.00]Two' },
    tlyric: { lyric: '[00:00.900]与 LRC 不对齐' },
    yrc: { lyric: '[900,1000](900,1000,0)One\n[2900,1000]Two' },
    ytlrc: { lyric: '[00:00.900]一' },
  }), {
    timed: true,
    lines: [{ timeMs: 900, text: 'One', translation: '一' }, { timeMs: 2900, text: 'Two' }],
  })
})

test('untimed and mismatched translations do not add translation text to timed lyrics', () => {
  assert.deepEqual(normalizeLyrics({
    lrc: { lyric: '[00:01.00]Original' },
    tlyric: { lyric: '无时间戳的译词' },
    ytlrc: { lyric: '[00:01.00]没有对应逐字歌词' },
  }), { timed: true, lines: [{ timeMs: 1000, text: 'Original' }] })
})

test('active lyric line follows the last timestamp at or before playback', () => {
  const lines = [
    { timeMs: 1000, text: '一' },
    { timeMs: 3000, text: '二' },
    { timeMs: 5000, text: '三' },
  ]
  assert.equal(activeLineIndex(lines, 999), -1)
  assert.equal(activeLineIndex(lines, 1000), 0)
  assert.equal(activeLineIndex(lines, 2999), 0)
  assert.equal(activeLineIndex(lines, 3000), 1)
  assert.equal(activeLineIndex(lines, 9000), 2)
  assert.equal(activeLineIndex([{ text: '无时间' }], 9000), -1)
  assert.equal(activeLineIndex([], 9000), -1)
})
