import { contextBridge, ipcRenderer } from 'electron'

type WindowState = { maximized: boolean }

contextBridge.exposeInMainWorld('desktopWindow', {
  usesCustomTitleBar: process.platform !== 'darwin',
  minimize: () => ipcRenderer.send('window:minimize'),
  toggleMaximize: () => ipcRenderer.send('window:toggle-maximize'),
  close: () => ipcRenderer.send('window:close'),
  getState: () => ipcRenderer.invoke('window:get-state') as Promise<WindowState>,
  onStateChanged: (listener: (state: WindowState) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: WindowState) => listener(state)
    ipcRenderer.on('window:state-changed', handler)
    return () => ipcRenderer.removeListener('window:state-changed', handler)
  },
})
