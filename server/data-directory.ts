import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/**
 * Where the login session, settings and wallpaper live.
 * A portable build keeps everything in a data folder beside the executable,
 * every other run keeps the per-user folder the dev server has always used.
 */
function portableDirectory() {
  if (process.env.PORTABLE_EXECUTABLE_DIR) return process.env.PORTABLE_EXECUTABLE_DIR
  if (process.env.PORTABLE_EXECUTABLE_FILE) return dirname(process.env.PORTABLE_EXECUTABLE_FILE)
  return ''
}

const portable = portableDirectory()
const override = process.env.CLOUDMUSIC_DATA_DIR

export const dataDirectory = override
  ? override
  : portable
    ? join(portable, 'data')
    : process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Application Support', 'CloudMusicSimple')
      : join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'CloudMusicSimple')
