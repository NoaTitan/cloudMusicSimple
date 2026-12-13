import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createConnection, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { ServiceError } from './player.ts'

type CommandValue = string | number | boolean

/** Finder supplies a minimal PATH, so prefer the bundled macOS executable and its adjacent libraries. */
function mpvLaunch() {
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  const portable = process.env.PORTABLE_EXECUTABLE_DIR
  const mac = process.platform === 'darwin'
  const executable = mac ? join('mpv.app', 'Contents', 'MacOS', 'mpv') : 'mpv.exe'
  const bundled = resources ? join(resources, 'mpv', executable) : undefined
  const candidates = [
    process.env.CLOUDMUSIC_MPV,
    portable ? join(portable, 'mpv', executable) : undefined,
    bundled,
    join(dirname(fileURLToPath(import.meta.url)), '..', '.local', mac ? 'mpv-macos' : 'mpv', executable),
  ]
  const file = candidates.find((candidate): candidate is string => typeof candidate === 'string' && existsSync(candidate)) ?? 'mpv'
  // macOS re-encodes the Now Playing image on time updates. Give our bundled
  // audio-only mpv a small local cover instead of its full-size Quick Look
  // thumbnail. Custom executables and Windows retain their original options.
  const cover = mac && file === bundled && resources ? join(resources, 'assets', 'brand-logo.png') : undefined
  const options = cover && existsSync(cover) ? ['--cover-art-file=' + cover] : []
  return { file, options }
}
export type MpvEvent = { event: string; reason?: string; playlist_entry_id?: number }

export class Mpv {
  private child?: ChildProcess
  private socket?: Socket
  private connecting?: Promise<Socket>
  private sequence = 0
  private pending = new Map<number, { timer: NodeJS.Timeout; finish: (response?: { error?: string; data?: unknown }) => void }>()
  private event: (event: MpvEvent) => void

  constructor(event: (event: MpvEvent) => void) { this.event = event }

  get started() { return Boolean(this.socket) }

  /** Start the player process before the first command, so playback does not wait for the spawn. */
  async warmup() {
    await this.connection()
  }

  send(command: CommandValue[]): Promise<unknown> {
    return this.connection().then(socket => new Promise((resolve, reject) => {
      const id = ++this.sequence
      const finish = (response?: { error?: string; data?: unknown }) => {
        clearTimeout(timer)
        this.pending.delete(id)
        if (response?.error === 'success') resolve(response.data)
        else reject(new ServiceError(502, 'PLAYER', '播放器未能完成这次操作'))
      }
      const timer = setTimeout(finish, 3500)
      this.pending.set(id, { timer, finish })
      socket.write(JSON.stringify({ command, request_id: id }) + '\n', error => { if (error) finish() })
    }))
  }

  close() {
    this.socket?.destroy()
    this.child?.kill()
    this.socket = undefined
    this.child = undefined
    for (const request of this.pending.values()) request.finish()
  }

  private connection() {
    if (this.socket && !this.socket.destroyed) return Promise.resolve(this.socket)
    this.connecting ??= this.start().finally(() => { this.connecting = undefined })
    return this.connecting
  }

  private async start() {
    const name = 'CloudMusicSimple-' + randomUUID()
    const address = process.platform === 'win32' ? '\\\\.\\pipe\\' + name : join(tmpdir(), name)
    const { file, options } = mpvLaunch()
    const child = spawn(file, [
      '--idle=yes', '--no-config', '--no-terminal', '--no-video', '--force-window=no', '--tls-verify=yes', '--volume=100',
      ...options,
      '--input-ipc-server=' + address,
    ], { windowsHide: true, stdio: 'ignore' })
    this.child = child
    let ended = false
    child.once('error', () => { ended = true })
    child.once('exit', () => { ended = true })

    for (let attempt = 0; attempt < 60 && !ended && this.child === child; attempt++) {
      const socket = await new Promise<Socket | undefined>(resolve => {
        const candidate = createConnection(address)
        candidate.once('error', () => resolve(undefined))
        candidate.once('connect', () => resolve(candidate))
      })
      if (socket) {
        if (this.child !== child) { socket.destroy(); break }
        this.socket = socket
        this.listen(socket)
        return socket
      }
      await delay(50)
    }
    if (this.child === child) this.close()
    throw new ServiceError(503, 'PLAYER', '无法启动 mpv，请确认本机可运行便携播放器')
  }

  private listen(socket: Socket) {
    let buffer = ''
    socket.setEncoding('utf8')
    socket.on('data', chunk => {
      buffer += chunk
      let newline = buffer.indexOf('\n')
      while (newline !== -1) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        if (line.trim()) {
          const message = JSON.parse(line)
          if (typeof message.request_id === 'number') this.pending.get(message.request_id)?.finish(message)
          if (typeof message.event === 'string') this.event(message)
        }
        newline = buffer.indexOf('\n')
      }
    })
    socket.once('close', () => { if (this.socket === socket) this.close() })
  }
}
