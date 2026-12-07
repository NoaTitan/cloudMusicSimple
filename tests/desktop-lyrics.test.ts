import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clampDesktopLyricsSize, defaultDesktopLyricsSettings, parseDesktopLyricsSettings } from '../shared/music.ts'
import { mergeSettings, parseSettings } from '../server/settings-file.ts'

test('desktop lyrics settings use safe defaults and preserve valid bounds', () => {
  assert.deepEqual(parseDesktopLyricsSettings({}), defaultDesktopLyricsSettings)
  assert.deepEqual(parseDesktopLyricsSettings({
    enabled: true,
    locked: true,
    showTranslation: true,
    bounds: { x: 100.4, y: 200.6, width: 640, height: 120 },
  }), {
    enabled: true,
    locked: true,
    showTranslation: true,
    bounds: { x: 100, y: 201, width: 640, height: 120 },
  })
})

test('desktop lyrics settings ignore malformed values and bounds', () => {
  assert.equal(parseDesktopLyricsSettings(null), undefined)
  assert.equal(parseDesktopLyricsSettings([]), undefined)
  assert.deepEqual(parseDesktopLyricsSettings({
    enabled: 'true',
    locked: 1,
    showTranslation: 'yes',
    bounds: { x: 0, y: 0, width: -1, height: 120 },
  }), defaultDesktopLyricsSettings)
})

test('desktop lyrics size stays within the supported range and display work area', () => {
  assert.deepEqual(clampDesktopLyricsSize(100, 20, 1000, 500), { width: 280, height: 120 })
  assert.deepEqual(clampDesktopLyricsSize(2000, 1000, 900, 300), { width: 900, height: 300 })
  assert.deepEqual(clampDesktopLyricsSize(640.4, 119.6, 1920, 1080), { width: 640, height: 120 })
})

test('saved settings preserve desktop lyrics when unrelated settings change', () => {
  const desktopLyrics = {
    enabled: true,
    locked: false,
    showTranslation: true,
    bounds: { x: 10, y: 20, width: 640, height: 120 },
  }
  const settings = parseSettings(JSON.stringify({ playMode: 'shuffle', desktopLyrics }))
  assert.deepEqual(settings.desktopLyrics, desktopLyrics)
  assert.deepEqual(mergeSettings(settings, { playMode: 'loop' }).desktopLyrics, desktopLyrics)
  assert.deepEqual(parseSettings('{"playMode":"loop","desktopLyrics":"bad"}'), { playMode: 'loop' })
})
