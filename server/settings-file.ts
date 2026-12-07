import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { parseDesktopLyricsSettings, parsePreferences, type DesktopLyricsSettings, type PlayMode, type Preferences } from '../shared/music.ts'
import { dataDirectory } from './data-directory.ts'

export const settingsDirectory = dataDirectory
const file = join(settingsDirectory, 'settings.json')

export interface Settings {
  playMode: PlayMode
  preferences?: Preferences
  desktopLyrics?: DesktopLyricsSettings
}

export function parseSettings(text: string): Settings {
  try {
    const value: unknown = JSON.parse(text)
    const stored = value && typeof value === 'object' ? value as { playMode?: unknown; preferences?: unknown; desktopLyrics?: unknown } : {}
    const playMode = stored.playMode === 'shuffle' || stored.playMode === 'repeat-one' ? stored.playMode : 'loop'
    const preferences = parsePreferences(stored.preferences)
    const desktopLyrics = parseDesktopLyricsSettings(stored.desktopLyrics)
    return {
      playMode,
      ...(preferences ? { preferences } : {}),
      ...(desktopLyrics ? { desktopLyrics } : {}),
    }
  } catch { return { playMode: 'loop' } }
}

export function mergeSettings(current: Settings, patch: Partial<Settings>): Settings {
  return { ...current, ...patch }
}

export const settingsFile = {
  async load(): Promise<Settings> {
    try { return parseSettings(await readFile(file, 'utf8')) }
    catch { return { playMode: 'loop' } }
  },
  async save(settings: Settings) {
    const temporary = file + '.' + process.pid + '.tmp'
    try {
      await mkdir(dirname(file), { recursive: true })
      await writeFile(temporary, JSON.stringify(settings), { mode: 0o600 })
      await rename(temporary, file)
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined)
    }
  },
}
