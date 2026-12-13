import { BrowserWindow, ipcMain, screen, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import {
  clampDesktopLyricsSize,
  defaultDesktopLyricsSettings,
  preserveDesktopLyricsSize,
  type DesktopLyricsBounds,
  type DesktopLyricsSettings,
  type DesktopLyricsState,
} from '../shared/music.ts'
import { getDesktopLyricsSettings, saveDesktopLyricsSettings } from '../server/index.ts'
import { rendererUrl } from './renderer-url.ts'

type IpcEvent = IpcMainEvent | IpcMainInvokeEvent

let lyricsWindow: BrowserWindow | undefined
let mainWindow: (() => BrowserWindow | undefined) | undefined
let preloadPath = ''
let settings: DesktopLyricsSettings = { ...defaultDesktopLyricsSettings }
let interactive = false
let hovered = false
let registered = false
let boundsTimer: NodeJS.Timeout | undefined
let pendingPersist: Promise<void> = Promise.resolve()
let interactionTimer: NodeJS.Timeout | undefined
let contentBounds: Electron.Rectangle | undefined
const unlockSize = 28
const unlockTop = 5

function state(): DesktopLyricsState {
  return {
    open: Boolean(lyricsWindow && !lyricsWindow.isDestroyed()),
    locked: settings.locked,
    showTranslation: settings.showTranslation,
  }
}

function broadcastState() {
  const target = mainWindow?.()
  if (target && !target.isDestroyed()) target.webContents.send('desktop-lyrics:state-changed', state())
}

function persist() {
  const snapshot = { ...settings, bounds: settings.bounds ? { ...settings.bounds } : undefined }
  pendingPersist = saveDesktopLyricsSettings(snapshot).catch(() => undefined)
  return pendingPersist
}

function isMainEvent(event: IpcEvent) {
  const target = mainWindow?.()
  return Boolean(target && !target.isDestroyed() && event.senderFrame === event.sender.mainFrame && event.sender === target.webContents)
}

function isLyricsEvent(event: IpcEvent) {
  return Boolean(lyricsWindow && !lyricsWindow.isDestroyed() && event.senderFrame === event.sender.mainFrame && event.sender === lyricsWindow.webContents)
}

function defaultBounds(): DesktopLyricsBounds {
  const area = screen.getPrimaryDisplay().workArea
  const size = clampDesktopLyricsSize(640, 120, area.width, area.height)
  return {
    x: Math.round(area.x + (area.width - size.width) / 2),
    y: Math.round(Math.max(area.y, area.y + area.height - size.height - 48)),
    ...size,
  }
}

function visibleOnDisplay(bounds: DesktopLyricsBounds) {
  return screen.getAllDisplays().some(display => {
    const area = display.workArea
    return bounds.x < area.x + area.width && bounds.x + bounds.width > area.x
      && bounds.y < area.y + area.height && bounds.y + bounds.height > area.y
  })
}

function normalizeBounds(bounds: DesktopLyricsBounds | undefined): DesktopLyricsBounds {
  if (!bounds || !visibleOnDisplay(bounds)) return defaultBounds()
  const area = screen.getDisplayMatching(bounds).workArea
  const size = clampDesktopLyricsSize(bounds.width, bounds.height, area.width, area.height)
  return {
    x: Math.round(Math.min(Math.max(bounds.x, area.x), area.x + area.width - size.width)),
    y: Math.round(Math.min(Math.max(bounds.y, area.y), area.y + area.height - size.height)),
    ...size,
  }
}

function scheduleBoundsSave() {
  if (boundsTimer) clearTimeout(boundsTimer)
  boundsTimer = setTimeout(() => {
    boundsTimer = undefined
    void persist()
  }, 300)
}

function cacheContentBounds(target: BrowserWindow) {
  if (!target.isDestroyed()) contentBounds = target.getContentBounds()
}

function rememberBounds(target: BrowserWindow) {
  if (target.isDestroyed()) return
  // Track the latest position without saving native creation adjustments as a new requested size.
  settings.bounds = preserveDesktopLyricsSize(settings.bounds, target.getBounds())
  cacheContentBounds(target)
}

function flushBoundsSave() {
  const shouldPersist = Boolean(boundsTimer) || Boolean(lyricsWindow && !lyricsWindow.isDestroyed())
  if (boundsTimer) clearTimeout(boundsTimer)
  boundsTimer = undefined
  if (lyricsWindow && !lyricsWindow.isDestroyed()) rememberBounds(lyricsWindow)
  return shouldPersist ? persist() : pendingPersist
}

function cursorIsOverWindow(cursor: Electron.Point, bounds: Electron.Rectangle) {
  return cursor.x >= bounds.x && cursor.x <= bounds.x + bounds.width
    && cursor.y >= bounds.y && cursor.y <= bounds.y + bounds.height
}

function cursorIsOverUnlock(cursor: Electron.Point, bounds: Electron.Rectangle) {
  const left = bounds.x + (bounds.width - unlockSize) / 2
  const top = bounds.y + unlockTop
  return cursor.x >= left && cursor.x <= left + unlockSize
    && cursor.y >= top && cursor.y <= top + unlockSize
}

function updateHoverTracking() {
  const target = lyricsWindow
  if (!target || target.isDestroyed()) return
  // Hidden and minimized native windows do not need cursor samples.
  if (!target.isVisible() || target.isMinimized()) {
    stopHoverTracking()
    return
  }
  const bounds = contentBounds ?? target.getContentBounds()
  contentBounds = bounds
  // One native cursor sample feeds both hover and the locked unlock hotspot.
  const cursor = screen.getCursorScreenPoint()
  const next = cursorIsOverWindow(cursor, bounds)
  if (next !== hovered) {
    hovered = next
    target.webContents.send('desktop-lyrics:hover-changed', next)
  }
  if (settings.locked) setInteractive(cursorIsOverUnlock(cursor, bounds))
}

function stopHoverTracking() {
  if (!interactionTimer) return
  clearInterval(interactionTimer)
  interactionTimer = undefined
}

function startHoverTracking() {
  stopHoverTracking()
  const target = lyricsWindow
  if (!target || target.isDestroyed() || !target.isVisible() || target.isMinimized()) return
  updateHoverTracking()
  // Locked windows still need native cursor hits for the unlock strip; 100ms is enough without a 25Hz tax.
  interactionTimer = setInterval(updateHoverTracking, settings.locked ? 100 : 150)
  interactionTimer.unref()
}

function applyInteraction() {
  const target = lyricsWindow
  if (!target || target.isDestroyed()) return
  target.setMovable(!settings.locked)
  interactive = false
  target.setIgnoreMouseEvents(settings.locked)
  startHoverTracking()
}

function setInteractive(value: boolean) {
  const target = lyricsWindow
  if (!settings.locked || !target || target.isDestroyed() || interactive === value) return
  interactive = value
  target.setIgnoreMouseEvents(!value)
}

function createWindow() {
  const bounds = normalizeBounds(settings.bounds)
  settings.bounds = bounds
  const created = new BrowserWindow({
    ...bounds,
    minWidth: 280,
    minHeight: 120,
    maxWidth: 1200,
    maxHeight: 360,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    resizable: false,
    movable: !settings.locked,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    roundedCorners: false,
    acceptFirstMouse: true,
    show: false,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      v8CacheOptions: 'bypassHeatCheck',
    },
  })
  lyricsWindow = created
  hovered = false
  cacheContentBounds(created)
  created.setAlwaysOnTop(true, 'screen-saver')
  if (process.platform === 'darwin') created.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  created.once('ready-to-show', () => {
    if (lyricsWindow !== created || created.isDestroyed()) return
    applyInteraction()
    created.show()
    broadcastState()
  })
  created.on('closed', () => {
    if (lyricsWindow !== created) return
    stopHoverTracking()
    lyricsWindow = undefined
    contentBounds = undefined
    interactive = false
    hovered = false
    settings.enabled = false
    broadcastState()
    persist()
  })
  created.on('move', () => { rememberBounds(created); scheduleBoundsSave() })
  created.on('resize', () => { rememberBounds(created); scheduleBoundsSave() })
  created.on('show', startHoverTracking)
  created.on('hide', stopHoverTracking)
  created.on('minimize', stopHoverTracking)
  created.on('restore', startHoverTracking)
  void created.loadURL(rendererUrl('/desktop-lyrics.html'))
}

function openWindow() {
  settings.enabled = true
  if (!lyricsWindow || lyricsWindow.isDestroyed()) createWindow()
  else {
    applyInteraction()
    lyricsWindow.show()
  }
  broadcastState()
  persist()
}

async function closeWindow() {
  const target = lyricsWindow
  stopHoverTracking()
  settings.enabled = false
  const save = flushBoundsSave()
  lyricsWindow = undefined
  contentBounds = undefined
  interactive = false
  hovered = false
  target?.destroy()
  broadcastState()
  await save
}

function setLocked(locked: boolean) {
  settings.locked = locked
  applyInteraction()
  broadcastState()
  persist()
}

function resizeWindow(width: number, height: number) {
  const target = lyricsWindow
  if (settings.locked || !target || target.isDestroyed()) return
  const bounds = target.getBounds()
  const area = screen.getDisplayMatching(bounds).workArea
  const size = clampDesktopLyricsSize(width, height, area.width, area.height)
  target.setContentSize(size.width, size.height)
  // Keep the whole window visible when the drag handle reaches a screen edge.
  const resized = target.getBounds()
  const x = Math.round(Math.min(Math.max(resized.x, area.x), area.x + area.width - resized.width))
  const y = Math.round(Math.min(Math.max(resized.y, area.y), area.y + area.height - resized.height))
  if (x !== resized.x || y !== resized.y) target.setPosition(x, y)
  // Explicit renderer resizing is the only operation that should change the saved size.
  settings.bounds = { x, y, width: size.width, height: size.height }
  cacheContentBounds(target)
  scheduleBoundsSave()
}

export function initDesktopLyrics(options: { getMainWindow: () => BrowserWindow | undefined; preloadPath: string }) {
  mainWindow = options.getMainWindow
  preloadPath = options.preloadPath
  if (registered) return
  registered = true

  ipcMain.handle('desktop-lyrics:open', event => {
    if (!isMainEvent(event)) throw new Error('Unauthorized desktop lyrics request')
    openWindow()
    return state()
  })
  ipcMain.handle('desktop-lyrics:close', async event => {
    if (!isMainEvent(event) && !isLyricsEvent(event)) throw new Error('Unauthorized desktop lyrics request')
    // The renderer hides Close while locked; enforce the same rule at the IPC boundary.
    if (isLyricsEvent(event) && settings.locked) return state()
    await closeWindow()
    return state()
  })
  ipcMain.handle('desktop-lyrics:lock', event => {
    if (!isLyricsEvent(event)) throw new Error('Unauthorized desktop lyrics request')
    setLocked(true)
    return state()
  })
  ipcMain.handle('desktop-lyrics:unlock', event => {
    if (!isLyricsEvent(event)) throw new Error('Unauthorized desktop lyrics request')
    setLocked(false)
    return state()
  })
  ipcMain.handle('desktop-lyrics:set-translation', (event, show: unknown) => {
    if (!isLyricsEvent(event)) throw new Error('Unauthorized desktop lyrics request')
    if (typeof show === 'boolean') settings.showTranslation = show
    broadcastState()
    persist()
    return state()
  })
  ipcMain.handle('desktop-lyrics:get-state', event => {
    if (!isMainEvent(event) && !isLyricsEvent(event)) throw new Error('Unauthorized desktop lyrics request')
    return state()
  })
  ipcMain.handle('desktop-lyrics:get-hover-state', event => {
    if (!isLyricsEvent(event)) throw new Error('Unauthorized desktop lyrics request')
    return hovered
  })
  ipcMain.on('desktop-lyrics:resize', (event, value: unknown) => {
    if (!isLyricsEvent(event) || !value || typeof value !== 'object') return
    const size = value as { width?: unknown; height?: unknown }
    if (typeof size.width !== 'number' || !Number.isFinite(size.width)
      || typeof size.height !== 'number' || !Number.isFinite(size.height)) return
    resizeWindow(size.width, size.height)
  })
}

export function getDesktopLyricsWindow() {
  return lyricsWindow
}

export async function restoreDesktopLyrics() {
  try {
    settings = await getDesktopLyricsSettings()
    if (settings.enabled) openWindow()
    else broadcastState()
  } catch {
    settings = { ...defaultDesktopLyricsSettings }
  }
}

export async function closeDesktopLyrics() {
  stopHoverTracking()
  const target = lyricsWindow
  const save = flushBoundsSave()
  lyricsWindow = undefined
  contentBounds = undefined
  interactive = false
  hovered = false
  target?.destroy()
  await save
}
