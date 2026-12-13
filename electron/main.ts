import { readFile, stat } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http'
import { createRequire } from 'node:module'
import { extname, join, normalize, sep } from 'node:path'
import { app, BrowserWindow, ipcMain, Menu, nativeImage, screen, shell, Tray, webContents } from 'electron'
import { dpapiProtector } from '../server/credential-store.ts'
import { closeAudio, playerHost, playerOrigin, samplePlayback, serveApi, setPlaybackListener, setPlayerPort, setSessionProtector, warmupPlayer, warmupSession } from '../server/index.ts'
import { electronDevApiPort } from '../server/dev-config.ts'
import { safeStorageProtector } from './credential-store.ts'
import { closeDesktopLyrics, getDesktopLyricsWindow, initDesktopLyrics, restoreDesktopLyrics } from './desktop-lyrics.ts'
import { PlaybackBridge } from './playback-bridge.ts'
import { rendererUrl } from './renderer-url.ts'
import { backgroundFile } from '../server/background-file.ts'
import { overlayKinds, type OverlayKind } from '../shared/window-glass.ts'
import { overlayGlass } from './overlay-glass.ts'
import { windowGlass, type MacToolbar } from './window-glass.ts'
import { IdleWarmup } from './idle-warmup.ts'
import { flushStartupTrace, mark, startupTraceEnabled } from './startup-trace.ts'
import { clampWindowBounds, MainWindowLifecycle, type MainWindowSnapshot, type WindowBounds } from './window-lifecycle.ts'

const contentTypes: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
}

const root = join(app.getAppPath(), 'dist')
const preload = join(app.getAppPath(), 'dist-electron', 'preload.cjs')
const isMac = process.platform === 'darwin'
const hasMacToolbarCorners = isMac && Number.parseInt(process.getSystemVersion(), 10) >= 26
let windowCornerRadius = isMac ? (hasMacToolbarCorners ? 16 : 10) : 0
let applyGlass: ReturnType<typeof windowGlass> | undefined
const overlays = new Map<OverlayKind, ReturnType<typeof overlayGlass>>()
let server: Server | undefined
let window: InstanceType<typeof BrowserWindow> | undefined
let tray: InstanceType<typeof Tray> | undefined
let quitting = false
let shuttingDown = false
let shutdownComplete = false
let playbackBridge: PlaybackBridge | undefined
let pendingSongId: string | null = null
let lastNormalBounds: WindowBounds | undefined
let startupDeferredScheduled = false
let lyricsRestoreTimer: NodeJS.Timeout | undefined
const trackedPlaybackSenders = new WeakSet<Electron.WebContents>()
// The player spawn freezes Windows while the process image loads, so it waits for a moment the
// user cannot feel: the window hidden/minimized, or thirty seconds without any input. Opening the
// app never warms mpv, and the first play still connects lazily through the transport.
const idleWarmup = new IdleWarmup({
  warmup: warmupPlayer,
  // The marks bracket the real spawn, which is what a slow first play would otherwise hide.
  onWarmup: (work: Promise<unknown>) => {
    mark('mpv-warmup-start')
    void work.finally(() => mark('mpv-warmup-done'))
  },
})
const windowLifecycle = new MainWindowLifecycle({ onRelease: releaseMainWindow })

/** Serve the built interface from the same origin as the API, so every origin check still holds. */
async function serveFile(req: IncomingMessage, res: ServerResponse) {
  const path = normalize(decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname)).replace(/^[\\/]+/, '')
  const file = join(root, path || 'index.html')
  if (file !== root && !file.startsWith(root + sep)) {
    res.writeHead(403).end()
    return
  }
  try {
    const stats = await stat(file)
    if (!stats.isFile()) throw new Error('not a file')
    // Built assets carry a content hash, so the browser may keep them for a year.
    // The path is normalised, so it uses the platform separator.
    const cacheControl = path.startsWith('assets' + sep) ? 'public, max-age=31536000, immutable' : 'no-cache'
    const etag = `W/"${stats.size.toString(16)}-${Math.floor(stats.mtimeMs).toString(16)}"`
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { 'Cache-Control': cacheControl, ETag: etag }).end()
      return
    }
    res.writeHead(200, {
      'Content-Type': contentTypes[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Cache-Control': cacheControl,
      ETag: etag,
    })
    res.end(await readFile(file))
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found')
  }
}

function startServer(port = 0) {
  const created = createServer((req, res) => {
    if (/^\/api(?:\/|\?|$)/.test(req.url ?? '')) {
      void serveApi(req, res)
      return
    }
    void serveFile(req, res)
  })
  return new Promise<void>((resolve, reject) => {
    created.once('error', reject)
    created.listen(port, playerHost, () => {
      const address = created.address()
      setPlayerPort(typeof address === 'object' && address ? address.port : 0)
      server = created
      resolve()
    })
  })
}

/**
 * Renderer markers share one channel; only the main window may report them, and only when tracing
 * is on. The names are sanitised here so a compromised renderer cannot inject log lines.
 */
function registerStartupTrace() {
  ipcMain.on('startup:mark', (event, name: unknown) => {
    if (!startupTraceEnabled || !isMainWindowEvent(event) || typeof name !== 'string') return
    mark(name)
  })
  // Pointer and keyboard heartbeats only reset the idle countdown; they never start the player,
  // because the spawn would then land exactly while the user is interacting.
  ipcMain.on('startup:activity', event => {
    if (!isMainWindowEvent(event)) return
    idleWarmup.notifyActivity()
  })
}

function isMainWindowEvent(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) {
  return Boolean(window && event.senderFrame === event.sender.mainFrame && BrowserWindow.fromWebContents(event.sender) === window)
}

function isPlaybackEvent(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) {
  const lyrics = getDesktopLyricsWindow()
  return isMainWindowEvent(event) || Boolean(lyrics && event.senderFrame === event.sender.mainFrame && event.sender === lyrics.webContents)
}

function setNativePlaybackVisibility(sender: Electron.WebContents, visible: boolean) {
  // Initial native show can precede renderer subscription; the renderer reports its own visibility later.
  if (trackedPlaybackSenders.has(sender)) playbackBridge?.setVisible(sender.id, visible)
}

// An older load can complete while the user has already picked a different track.
// Keep this short-lived intent separate from the real mpv state and queue version.
function previewLyrics(id: string | null) {
  pendingSongId = id
  const lyrics = getDesktopLyricsWindow()
  if (lyrics && !lyrics.isDestroyed() && lyrics.isVisible()) lyrics.webContents.send('desktop-playback:pending', id)
}

function registerPlaybackBridge() {
  const bridge = new PlaybackBridge({
    sample: samplePlayback,
    send: (id, snapshot) => {
      const contents = webContents.fromId(id)
      if (contents && !contents.isDestroyed()) contents.send('desktop-playback:changed', snapshot)
    },
  })
  playbackBridge = bridge
  setPlaybackListener(snapshot => bridge.publish(snapshot))
  const track = (sender: Electron.WebContents) => {
    if (trackedPlaybackSenders.has(sender)) return
    trackedPlaybackSenders.add(sender)
    sender.once('destroyed', () => bridge.unsubscribe(sender.id))
  }
  ipcMain.handle('desktop-playback:get-snapshot', event => {
    if (!isPlaybackEvent(event)) throw new Error('Unauthorized playback request')
    track(event.sender)
    return bridge.subscribe(event.sender.id, false)
  })
  ipcMain.on('desktop-playback:pending', (event, id: unknown) => {
    if (!isMainWindowEvent(event)) return
    if (id === null || (typeof id === 'string' && id.length > 0 && id.length <= 128)) previewLyrics(id)
  })
  ipcMain.on('desktop-playback:set-visible', (event, visible: unknown) => {
    if (!isPlaybackEvent(event) || typeof visible !== 'boolean') return
    track(event.sender)
    // A lyrics window opened midway through a switch missed the initial selection.
    if (visible && event.sender === getDesktopLyricsWindow()?.webContents) event.sender.send('desktop-playback:pending', pendingSongId)
    bridge.setVisible(event.sender.id, visible)
  })
}

// Native fullscreen moves the traffic lights into the system toolbar above our content.
function windowState(target?: BrowserWindow) {
  const fullScreen = target?.isFullScreen() ?? false
  const visible = Boolean(target?.isVisible() && !target.isMinimized())
  return { visible, maximized: target?.isMaximized() ?? false, fullScreen, windowCornerRadius: fullScreen ? 0 : windowCornerRadius, glassAvailable: Boolean(target && applyGlass) }
}

function sendWindowState() {
  if (!window || window.webContents.isDestroyed()) return
  window.webContents.send('window:state-changed', windowState(window))
}

function showWindow() {
  if (!window || window.isDestroyed()) {
    createWindow(windowLifecycle.snapshot())
    return
  }
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

function releaseMainWindow() {
  if (!window || window.isDestroyed() || window.isVisible() || shuttingDown) return
  // The closed handler owns the window reference until it has dropped the old
  // AppKit handles and pending lyrics preview. mpv and desktop lyrics stay active.
  window.destroy()
}

function scheduleStartupTasks() {
  if (startupDeferredScheduled || shuttingDown) return
  startupDeferredScheduled = true
  // Defer the secondary window until after the main first paint.
  lyricsRestoreTimer = setTimeout(() => {
    lyricsRestoreTimer = undefined
    if (shuttingDown) return
    mark('lyrics-restore-start')
    void restoreDesktopLyrics().finally(() => mark('lyrics-restore-done'))
  }, 300)
  lyricsRestoreTimer.unref()
  // Startup only arms the idle countdown; the actual warmup stays out of the opening seconds.
  idleWarmup.arm()
}

function quitApp() {
  quitting = true
  app.quit()
}

/** Decoding the 1.7 MB icon is only needed once the window can be hidden, so the tray starts late. */
function createTray() {
  if (tray) return
  mark('tray-created')
  const candidates = [
    join(process.resourcesPath, 'assets', 'icon.png'),
    join(app.getAppPath(), 'assets', 'icon.png'),
  ]
  let image = nativeImage.createEmpty()
  for (const path of candidates) {
    image = nativeImage.createFromPath(path)
    if (!image.isEmpty()) break
  }
  if (image.isEmpty()) image = nativeImage.createFromPath(process.execPath)
  tray = new Tray(image.resize({ width: 16, height: 16 }))
  tray.setToolTip('CloudMusic Simple')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '显示窗口', click: showWindow },
    { type: 'separator' },
    { label: '退出 CloudMusic Simple', click: quitApp },
  ]))
  tray.on('click', showWindow)
}

function registerWindowControls() {
  ipcMain.on('window:minimize', event => {
    if (isMainWindowEvent(event)) window?.minimize()
  })
  ipcMain.on('window:toggle-maximize', event => {
    if (!isMainWindowEvent(event) || !window) return
    if (window.isMaximized()) window.unmaximize()
    else window.maximize()
  })
  ipcMain.on('window:close', event => {
    if (isMainWindowEvent(event)) window?.close()
  })
  ipcMain.handle('window:get-state', event => windowState(isMainWindowEvent(event) ? window : undefined))
  ipcMain.handle('window:position-overlay', (event, kind, bounds) => {
    const overlay = overlays.get(kind)
    if (!isMainWindowEvent(event) || !overlay) return false
    if (bounds === null) {
      overlay.dismiss()
      return true
    }
    return overlay.position(bounds)
  })
  ipcMain.handle('window:set-glass', (event, layout) => {
    if (!isMainWindowEvent(event) || !applyGlass) return false
    return applyGlass(layout, event.sender.getZoomFactor())
  })
}

function createWindow(restore?: MainWindowSnapshot) {
  const minWidth = isMac ? 780 : 1024
  const minHeight = isMac ? 540 : 720
  const restoredBounds = clampWindowBounds(
    restore?.bounds,
    screen.getAllDisplays().map(display => display.workArea),
    minWidth,
    minHeight,
  )
  const created = new BrowserWindow({
    ...(restoredBounds ?? { width: 1280, height: 720 }),
    minWidth,
    minHeight,
    title: 'CloudMusic Simple',
    // Chromium must clear its backing store to alpha on every repaint. A clear background color
    // alone can leave the previous page visible in the holes after changing the wallpaper.
    transparent: hasMacToolbarCorners,
    backgroundColor: hasMacToolbarCorners ? '#00000000' : '#f4f4f6',
    // The window appears with its first painted frame instead of an empty one.
    show: false,
    // Let web content reach the top edge while AppKit draws the window corners and controls.
    titleBarStyle: 'hidden',
    ...(isMac && { trafficLightPosition: { x: 19, y: 19 } }),
    titleBarOverlay: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      v8CacheOptions: 'bypassHeatCheck',
      preload,
    },
  })
  if (hasMacToolbarCorners) {
    // Electron exposes its NSView handle but only AppKit can select the unified toolbar outline.
    const directory = app.isPackaged ? join(process.resourcesPath, 'native') : join(app.getAppPath(), '.local/mac-window')
    try {
      const attachToolbar: MacToolbar = createRequire(import.meta.url)(join(directory, 'window-toolbar.node'))
      const handle = created.getNativeWindowHandle()
      attachToolbar(handle)
      // A build made with an older SDK exports the entry point but has no glass implementation.
      if (attachToolbar.setOverlayGlass && attachToolbar.setGlass?.(handle, [], { veil: 0, zoom: 1 })) {
        applyGlass = windowGlass(attachToolbar, handle, async () => (await backgroundFile.load())?.data ?? null, () => !created.isDestroyed())
        for (const kind of overlayKinds) overlays.set(kind, overlayGlass(created, attachToolbar, kind))
      }
      windowCornerRadius = 26
    } catch (error) {
      // Keep the transparent title bar and ordinary native corners if the module cannot load.
      console.warn('无法启用 macOS 原生工具栏', error)
    }
  }
  window = created
  lastNormalBounds = restoredBounds
  const captureNormalBounds = () => {
    if (!created.isDestroyed() && !created.isMaximized() && !created.isFullScreen()) {
      lastNormalBounds = created.getBounds()
    }
  }
  created.removeMenu()
  // One presentation step for both the first paint and the fallback, guarded per window, so
  // neither can re-mark the window as shown nor arm the deferred timers twice.
  let presented = false
  const presentWindow = () => {
    if (presented) return
    presented = true
    mark('window-shown')
    // The tray image decode and the deferred player preload both wait for a visible window.
    createTray()
    scheduleStartupTasks()
  }
  created.once('ready-to-show', () => {
    mark('ready-to-show')
    if (restore?.maximized && !created.isMaximized()) created.maximize()
    created.show()
    presentWindow()
  })
  // A renderer that never paints must not leave the app without a window. The fallback has to present
  // the window too: without the tray, hiding would be unrecoverable, and lyrics restore plus the
  // player preload would never be scheduled at all.
  const showFallback = setTimeout(() => {
    // A user may already have closed the freshly presented window to the tray.
    if (presented || created.isDestroyed()) return
    if (!created.isVisible()) created.show()
    presentWindow()
  }, 3000)
  created.on('move', captureNormalBounds)
  created.on('resize', captureNormalBounds)
  created.on('ready-to-show', sendWindowState)
  created.on('maximize', sendWindowState)
  created.on('unmaximize', sendWindowState)
  created.on('enter-full-screen', sendWindowState)
  created.on('leave-full-screen', sendWindowState)
  created.on('close', event => {
    if (quitting) return
    event.preventDefault()
    let routeHash = ''
    try {
      routeHash = new URL(created.webContents.getURL()).hash
    } catch { /* Fall back to the default route when the window closes before navigation finishes. */ }
    const bounds = lastNormalBounds ?? created.getNormalBounds()
    const maximized = created.isMaximized()
    created.hide()
    windowLifecycle.markHidden({ bounds, maximized, routeHash })
  })
  // Chromium can still report a visible document on macOS. Keep the sampler,
  // renderer clock and deferred player warmup in sync with native visibility.
  function onHidden() {
    setNativePlaybackVisibility(created.webContents, false)
    sendWindowState()
    idleWarmup.notifyHidden()
  }
  function onShown() {
    windowLifecycle.markShown()
    setNativePlaybackVisibility(created.webContents, !created.isMinimized())
    sendWindowState()
  }
  created.on('hide', onHidden)
  created.on('minimize', onHidden)
  created.on('show', onShown)
  created.on('restore', onShown)
  created.webContents.on('did-finish-load', () => mark('did-finish-load'))
  created.on('page-title-updated', event => event.preventDefault())
  created.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (url === 'about:blank') {
      const currentPage = created.webContents.getURL().split('#')[0]
      const kind = overlayKinds.find(name => frameName === 'cloudmusic-' + name)
      const overlay = kind && overlays.get(kind)
      if (overlay && currentPage === rendererUrl('/')) {
        return { action: 'allow', createWindow: overlay.create, overrideBrowserWindowOptions: { transparent: true, backgroundColor: '#00000000', webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } } }
      }
      return { action: 'deny' }
    }
    void shell.openExternal(url)
    return { action: 'deny' }
  })
  // A reloaded or crashed renderer cannot send its usual completion message.
  const clearPreview = () => { if (pendingSongId && window === created) previewLyrics(null) }
  created.webContents.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) clearPreview()
  })
  created.webContents.on('render-process-gone', clearPreview)
  const hash = restore?.routeHash?.startsWith('#') ? restore.routeHash : ''
  void created.loadURL(rendererUrl('/' + hash))
  created.on('closed', () => {
    clearTimeout(showFallback)
    if (window !== created) return
    clearPreview()
    overlays.clear()
    applyGlass = undefined
    window = undefined
  })
}

async function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  if (lyricsRestoreTimer) {
    clearTimeout(lyricsRestoreTimer)
    lyricsRestoreTimer = undefined
  }
  idleWarmup.shutdown()
  // The trace file is appended asynchronously, so wait for the queued lines before Electron exits.
  if (startupTraceEnabled) await flushStartupTrace()
  windowLifecycle.cancel()
  await closeDesktopLyrics()
  setPlaybackListener(undefined)
  playbackBridge?.close()
  playbackBridge = undefined
  closeAudio()
  server?.close()
  server = undefined
  tray?.destroy()
  tray = undefined
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', showWindow)
  app.on('activate', showWindow)
  mark('module-load')
  app.whenReady().then(async () => {
    mark('when-ready')
    app.setAppUserModelId('com.cloudmusic.simple')
    registerStartupTrace()
    registerWindowControls()
    registerPlaybackBridge()
    initDesktopLyrics({ getMainWindow: () => window, preloadPath: preload })
    // Run credential-store initialization and local loopback HTTP startup in parallel.
    const [protector] = await Promise.all([
      safeStorageProtector(),
      // Vite proxies renderer API calls to this fixed loopback server during development.
      startServer(process.env.VITE_DEV_SERVER_URL ? electronDevApiPort : 0),
    ])
    // The files written before this change stay readable through DPAPI.
    if (protector) setSessionProtector(protector, dpapiProtector)
    mark('server-listening')
    if (protector) mark('protector-ready')
    // Pre-decrypt cookie and validate session while the main window loads its bundle.
    void warmupSession()
    mark('window-created')
    createWindow()
  }).catch(error => {
    console.error('启动失败', error)
    app.quit()
  })
  app.on('window-all-closed', () => undefined)
  app.on('before-quit', event => {
    if (shutdownComplete) return
    // Wait for the final desktop lyrics bounds write before Electron tears down native windows.
    event.preventDefault()
    if (shuttingDown) return
    quitting = true
    void shutdown()
      .catch(error => console.error('退出失败', error))
      .finally(() => {
        shutdownComplete = true
        app.quit()
      })
  })
}
