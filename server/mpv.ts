import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createConnection, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { spawnPlayer, type PlayerSpawn } from './mpv-spawn.ts'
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

export interface MpvOptions {
  /**
   * Replaces the worker-thread spawn. Only tests use it, so the pipe handshake can be exercised
   * without an installed mpv.
   */
  spawn?: (executable: string, args: string[]) => PlayerSpawn
  /** Pause between pipe attempts; tests shorten it so the retry budget stays observable in milliseconds. */
  pipeRetryDelayMs?: number
}

export class Mpv {
  private spawn?: PlayerSpawn
  private socket?: Socket
  private connecting?: Promise<Socket>
  private sequence = 0
  private pending = new Map<number, { timer: NodeJS.Timeout; finish: (response?: { error?: string; data?: unknown }) => void }>()
  private event: (event: MpvEvent) => void
  private readonly createSpawn: (executable: string, args: string[]) => PlayerSpawn
  private readonly pipeRetryDelayMs: number

  constructor(event: (event: MpvEvent) => void, options: MpvOptions = {}) {
    this.event = event
    this.createSpawn = options.spawn ?? spawnPlayer
    this.pipeRetryDelayMs = options.pipeRetryDelayMs ?? 50
  }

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
    // The child lives on a worker thread, so it is stopped through its handle instead of a local kill.
    this.spawn?.dispose()
    this.socket = undefined
    this.spawn = undefined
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
    // Keep the platform-specific arguments but spawn off the main thread so
    // Windows image loading cannot stall the window on a cold start.
    const spawn = this.createSpawn(file, [
      '--idle=yes', '--no-config', '--no-terminal', '--no-video', '--force-window=no', '--tls-verify=yes', '--volume=100',
      ...options,
      '--input-ipc-server=' + address,
    ])
    this.spawn = spawn
    let ended = false
    spawn.onEnded(() => { ended = true })

    // The child is created on another thread, so its cost must not consume the pipe retries: on a
    // cold machine that call alone takes seconds, and spending the retry budget while no process
    // exists yet made the first play fail with "cannot start mpv". Waiting here restores the old
    // order, where the retries only began once the process creation had returned.
    await new Promise<void>(resolve => {
      spawn.onStarted(() => resolve())
      spawn.onEnded(() => resolve())
    })

    for (let attempt = 0; attempt < 60 && !ended && this.spawn === spawn; attempt++) {
      const socket = await new Promise<Socket | undefined>(resolve => {
        const candidate = createConnection(address)
        candidate.once('error', () => resolve(undefined))
        candidate.once('connect', () => resolve(candidate))
      })
      if (socket) {
        if (this.spawn !== spawn) { socket.destroy(); break }
        this.socket = socket
        this.listen(socket)
        return socket
      }
      await delay(this.pipeRetryDelayMs)
    }
    if (this.spawn === spawn) this.close()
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
