import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { DesktopLyricsSettings } from '../shared/music.ts'

test('desktop lyrics bounds survive ordered asynchronous settings writes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cloud-music-settings-'))
  const previousDirectory = process.env.CLOUDMUSIC_DATA_DIR
  process.env.CLOUDMUSIC_DATA_DIR = directory
  try {
    const { getDesktopLyricsSettings, saveDesktopLyricsSettings } = await import('../server/index.ts')
    const first: DesktopLyricsSettings = {
      enabled: true,
      locked: false,
      showTranslation: false,
      bounds: { x: 10, y: 20, width: 640, height: 120 },
    }
    const latest: DesktopLyricsSettings = {
      ...first,
      bounds: { x: 300, y: 400, width: 320, height: 144 },
    }

    // The final write must include earlier queued writes, so a quit cannot restore stale bounds.
    await Promise.all([saveDesktopLyricsSettings(first), saveDesktopLyricsSettings(latest)])
    assert.deepEqual(await getDesktopLyricsSettings(), latest)
    const saved = JSON.parse(await readFile(join(directory, 'settings.json'), 'utf8'))
    assert.deepEqual(saved.desktopLyrics, latest)
  } finally {
    if (previousDirectory === undefined) delete process.env.CLOUDMUSIC_DATA_DIR
    else process.env.CLOUDMUSIC_DATA_DIR = previousDirectory
    await rm(directory, { recursive: true, force: true })
  }
})
