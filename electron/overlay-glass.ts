import { BrowserWindow, type BrowserWindowConstructorOptions } from 'electron'
import { menuGlassFrame, type OverlayKind, type OverlayGlassBounds } from '../shared/window-glass.ts'
import type { MacToolbar } from './window-glass'

/** Keep text in a transparent child window so the parent glass samples only the page behind it. */
export function overlayGlass(parent: BrowserWindow, toolbar: MacToolbar, kind: OverlayKind) {
  const handle = parent.getNativeWindowHandle()
  let popup: BrowserWindow | undefined
  let frame: Electron.Rectangle | undefined
  let placed: Electron.Rectangle | undefined
  let pending: NodeJS.Immediate | undefined
  function placeControls(origin: Electron.Rectangle) {
    if (!popup || !frame) return
    const next = { ...frame, x: origin.x + frame.x, y: origin.y + frame.y }
    if (placed && placed.x === next.x && placed.y === next.y &&
        placed.width === next.width && placed.height === next.height) return
    popup.setBounds(next)
    placed = next
  }
  function moved() {
    // A live resize may also emit a move before Chromium sends the new layout.
    if (!frame || pending) return
    pending = setImmediate(() => {
      pending = undefined
      if (!parent.isDestroyed()) placeControls(parent.getContentBounds())
    })
  }
  // Non-activating panels can outlive the parent's visibility. Keep their
  // frames so a stationary player can return without a new renderer layout.
  function hideControls() {
    if (popup && !popup.isDestroyed() && popup.isVisible()) popup.hide()
  }
  function showControls() {
    if (frame && popup && !popup.isDestroyed() && parent.isVisible() && !parent.isMinimized() && !popup.isVisible()) {
      popup.showInactive()
    }
  }
  function hide() {
    frame = undefined
    placed = undefined
    clearImmediate(pending)
    pending = undefined
    if (!parent.isDestroyed()) toolbar.setOverlayGlass?.(handle, null, kind)
  }
  function close() {
    const child = popup
    popup = undefined
    hide()
    if (child && !child.isDestroyed()) child.destroy()
  }
  function dismiss() {
    // The renderer reuses the empty menu document briefly. Clear its frame as
    // well as its glass so restoring the main window cannot resurrect the menu.
    if (kind !== 'menu' || !popup || popup.isDestroyed()) return close()
    hide()
    popup.hide()
  }
  function create(options: BrowserWindowConstructorOptions) {
    close()
    // The panel needs its own compositor above the glass, but mouse clicks must
    // leave the library key. showInactive alone only prevents activation on open.
    const child = new BrowserWindow({
      ...options, parent, type: 'panel', focusable: false, frame: false, transparent: true, backgroundColor: '#00000000',
      show: false, hasShadow: false, roundedCorners: false, resizable: false, skipTaskbar: true,
      fullscreenable: false, minimizable: false, maximizable: false, movable: false,
      webPreferences: { ...options.webPreferences, sandbox: true, nodeIntegration: false, contextIsolation: true, preload: undefined },
    })
    popup = child
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    child.webContents.on('will-navigate', event => event.preventDefault())
    child.once('closed', () => { if (popup === child) close() })
    return child.webContents
  }
  function position(bounds: OverlayGlassBounds) {
    if (!popup || !bounds || ![bounds.x, bounds.y, bounds.width, bounds.height, bounds.radius].every(Number.isFinite)) return false
    const zoom = parent.webContents.getZoomFactor()
    const area = parent.getContentBounds()
    const x = Math.max(0, Math.round(bounds.x * zoom))
    const y = Math.max(0, Math.round(bounds.y * zoom))
    const width = Math.min(area.width - x, Math.round(bounds.width * zoom))
    const height = Math.min(area.height - y, Math.round(bounds.height * zoom))
    if (width < 1 || height < 1) return false
    const radius = Math.min(width / 2, height / 2, Math.max(0, bounds.radius * zoom))
    frame = { x, y, width, height }
    const glass = kind === 'menu'
      ? menuGlassFrame({ ...frame, radius }, bounds.scale, bounds.pivot)
      : { ...frame, radius, detail: kind === 'player' && bounds.detail === true }
    placeControls(area)
    // The menu's native transform uses the child panel's final unscaled bounds.
    // Only the main process can supply a window handle to the AppKit bridge.
    const controls = kind === 'menu' ? popup.getNativeWindowHandle() : undefined
    if (!toolbar.setOverlayGlass?.(handle, { ...glass, lightInk: bounds.lightInk === true }, kind, controls)) return false
    if (popup.webContents.getZoomFactor() !== zoom) popup.webContents.setZoomFactor(zoom)
    showControls()
    return true
  }
  // The parent receives native key events while the non-activating form is open.
  // Forward only form navigation; application shortcuts and IME remain with the key window.
  const formKeys = new Set(['Tab', 'Space', 'Enter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageDown', 'PageUp'])
  parent.webContents.on('before-input-event', (event, input) => {
    if (kind === 'player' || kind === 'notice' || !popup?.isVisible() || input.isComposing ||
        input.control || input.meta || input.alt || !formKeys.has(input.code)) return
    event.preventDefault()
    popup.webContents.sendInputEvent({
      type: input.type === 'keyUp' ? 'keyUp' : 'keyDown',
      keyCode: input.code === 'Space' ? ' ' : input.code.replace(/^Arrow/, ''),
      modifiers: input.shift ? ['shift'] : [],
    })
  })
  parent.on('move', moved)
  parent.on('resize', moved)
  parent.on('hide', hideControls)
  parent.on('minimize', hideControls)
  parent.on('show', showControls)
  parent.on('restore', showControls)
  parent.webContents.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) close()
  })
  parent.once('closed', close)
  return { create, position, dismiss }
}
