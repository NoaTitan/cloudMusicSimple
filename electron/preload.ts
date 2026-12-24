import { contextBridge, ipcRenderer } from 'electron'
import type { DesktopLyricsState, PlaybackPoll, PlaybackSnapshot } from '../shared/music'
import type { DesktopWindowState } from '../src/desktop-window'
import type { OverlayKind, OverlayGlassBounds, GlassLayout } from '../shared/window-glass'

// Startup timing stays a one-way message: the main process owns the flag, the file and the clock.
contextBridge.exposeInMainWorld('startupTrace', {
  mark: (name: string) => ipcRenderer.send('startup:mark', name),
})

// The renderer only reports that the user is still active; the main process owns the idle
// countdown that decides when creating the player costs nothing.
contextBridge.exposeInMainWorld('desktopStartup', {
  activity: () => ipcRenderer.send('startup:activity'),
})

contextBridge.exposeInMainWorld('desktopWindow', {
  usesCustomTitleBar: process.platform !== 'darwin',
  minimize: () => ipcRenderer.send('window:minimize'),
  toggleMaximize: () => ipcRenderer.send('window:toggle-maximize'),
  close: () => ipcRenderer.send('window:close'),
  getState: () => ipcRenderer.invoke('window:get-state') as Promise<DesktopWindowState>,
  positionOverlay: (kind: OverlayKind, bounds: OverlayGlassBounds | null) => ipcRenderer.invoke('window:position-overlay', kind, bounds) as Promise<boolean>,
  setGlass: (layout: GlassLayout | null) => ipcRenderer.invoke('window:set-glass', layout) as Promise<boolean>,
  onStateChanged: (listener: (state: DesktopWindowState) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: DesktopWindowState) => listener(state)
    ipcRenderer.on('window:state-changed', handler)
    return () => ipcRenderer.removeListener('window:state-changed', handler)
  },
})

contextBridge.exposeInMainWorld('desktopPlayback', {
  getSnapshot: () => ipcRenderer.invoke('desktop-playback:get-snapshot') as Promise<PlaybackSnapshot>,
  setVisible: (visible: boolean) => ipcRenderer.send('desktop-playback:set-visible', visible),
  setPendingSong: (id: string | null) => ipcRenderer.send('desktop-playback:pending', id),
  onPendingSong: (listener: (id: string | null) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, id: string | null) => listener(id)
    ipcRenderer.on('desktop-playback:pending', handler)
    return () => ipcRenderer.removeListener('desktop-playback:pending', handler)
  },
  // Steady-state ticks may omit queue when queueVersion is unchanged; merge on the renderer.
  onPlaybackChanged: (listener: (snapshot: PlaybackPoll) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, snapshot: PlaybackPoll) => listener(snapshot)
    ipcRenderer.on('desktop-playback:changed', handler)
    return () => ipcRenderer.removeListener('desktop-playback:changed', handler)
  },
})

contextBridge.exposeInMainWorld('desktopLyrics', {
  open: () => ipcRenderer.invoke('desktop-lyrics:open') as Promise<DesktopLyricsState>,
  close: () => ipcRenderer.invoke('desktop-lyrics:close') as Promise<DesktopLyricsState>,
  lock: () => ipcRenderer.invoke('desktop-lyrics:lock') as Promise<DesktopLyricsState>,
  unlock: () => ipcRenderer.invoke('desktop-lyrics:unlock') as Promise<DesktopLyricsState>,
  setTranslation: (show: boolean) => ipcRenderer.invoke('desktop-lyrics:set-translation', show) as Promise<DesktopLyricsState>,
  resize: (size: { width: number; height: number }) => ipcRenderer.send('desktop-lyrics:resize', size),
  getState: () => ipcRenderer.invoke('desktop-lyrics:get-state') as Promise<DesktopLyricsState>,
  getHoverState: () => ipcRenderer.invoke('desktop-lyrics:get-hover-state') as Promise<boolean>,
  onStateChanged: (listener: (state: DesktopLyricsState) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: DesktopLyricsState) => listener(state)
    ipcRenderer.on('desktop-lyrics:state-changed', handler)
    return () => ipcRenderer.removeListener('desktop-lyrics:state-changed', handler)
  },
  onHoverChanged: (listener: (hovered: boolean) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, hovered: boolean) => listener(hovered)
    ipcRenderer.on('desktop-lyrics:hover-changed', handler)
    return () => ipcRenderer.removeListener('desktop-lyrics:hover-changed', handler)
  },
})
