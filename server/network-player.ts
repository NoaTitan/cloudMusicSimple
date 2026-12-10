import { randomUUID } from 'node:crypto'
import type { PlaybackPoll, PlaybackSnapshot, PlayerAction, PlayMode, Song } from '../shared/music.ts'
import { emptyPlayback, maxQueueLength } from '../shared/music.ts'
import { Mpv, type MpvEvent } from './mpv.ts'
import { playableTracks, PlayOrder, ServiceError, startIndex } from './player.ts'

export interface SoundSource {
  url: string
  trial?: { start: number; end: number }
}

export interface PlayerTransport {
  readonly started: boolean
  send(command: (string | number | boolean)[]): Promise<unknown>
  close(): void
  /** Optional: bring the transport up early so the first playback does not wait for it. */
  warmup?(): Promise<unknown>
}

export class NetworkPlayer {
  private state: PlaybackSnapshot = { ...emptyPlayback(), queueVersion: randomUUID() }
  private source?: SoundSource
  private playbackChange = 0
  private tail: Promise<unknown> = Promise.resolve()
  private resolveSource: (id: string) => Promise<SoundSource>
  private mpv: PlayerTransport
  private order: PlayOrder
  private readonly queueLimit: number

  constructor(
    resolveSource: (id: string) => Promise<SoundSource>,
    createMpv: (event: (event: MpvEvent) => void) => PlayerTransport = event => new Mpv(event),
    mode: PlayMode = 'loop',
    queueLimit = maxQueueLength,
  ) {
    this.resolveSource = resolveSource
    this.mpv = createMpv(event => this.onEvent(event))
    this.order = new PlayOrder(mode)
    this.state.mode = mode
    this.queueLimit = Math.max(1, queueLimit)
  }

  setPlayMode(mode: PlayMode) {
    this.order.setMode(mode, this.state.index)
    this.apply({ mode })
  }

  /** IDs that must remain in the community catalog while the queue is active. */
  queueIds() {
    return this.state.queue.map(song => song.id)
  }

  private apply(patch: Partial<PlaybackSnapshot>) {
    this.state = { ...this.state, ...patch }
  }

  private onEvent(event: MpvEvent) {
    if (event.event === 'file-loaded') this.apply({ buffering: false })
    if (event.event !== 'end-file') return
    if (event.reason === 'error') {
      this.apply({ playing: false, buffering: false, error: '网易云音源未能播放，请重试或切歌' })
    }
    if (event.reason === 'eof') {
      const change = this.playbackChange
      void this.run(async () => {
        if (change !== this.playbackChange) return
        const next = this.order.naturalAdvance(this.state.index)
        if (next >= 0) await this.play(this.state.queue, next)
        else this.apply({ playing: false, buffering: false, position: this.state.duration })
      }).catch(() => {
        this.apply({ playing: false, buffering: false, error: '下一首没有可用音源' })
      })
    }
  }

  /** Bring the transport up while the interface is idle. */
  async warmup() {
    await this.mpv.warmup?.()
  }

  reset() {
    ++this.playbackChange
    this.mpv.close()
    this.state = { ...emptyPlayback(), mode: this.order.current, queueVersion: randomUUID() }
    this.order.reset(0)
    this.source = undefined
  }

  private run<T>(job: () => Promise<T>): Promise<T> {
    const request = this.tail.then(job)
    this.tail = request.catch(() => undefined)
    return request
  }

  private async play(queue: Song[], index: number) {
    const song = queue[index]
    if (!song) return
    const change = ++this.playbackChange
    const source = await this.resolveSource(song.id)
    if (change !== this.playbackChange) return
    const options = source.trial ? `start=${source.trial.start},end=${source.trial.end}` : ''
    const duration = source.trial ? source.trial.end - source.trial.start : song.duration
    this.source = source
    this.state = {
      song: source.trial ? { ...song, availability: 'preview' } : song,
      // Store the version with its queue so async samples cannot mix versions and data.
      queueVersion: queue === this.state.queue ? this.state.queueVersion : randomUUID(),
      queue, index, position: 0, duration, mode: this.order.current, playing: true, buffering: true, sampledAt: Date.now(),
    }
    try {
      await this.mpv.send(['loadfile', source.url, 'replace', -1, options])
      await this.mpv.send(['set_property', 'pause', false])
    } catch (error) {
      this.apply({ playing: false, buffering: false })
      throw error
    }
  }

  /** Re-resolve the active stream after quality changes without advancing the queue. */
  reloadCurrent() {
    return this.run(async () => {
      const { queue, index, playing } = this.state
      const song = queue[index]
      if (!song) return this.read()
      // Sample mpv directly; cached state.position can lag while the UI interpolates.
      let resumeAt = this.state.position
      if (this.mpv.started && this.state.buffering !== true) {
        const timePos = await this.mpv.send(['get_property', 'time-pos']).catch(() => undefined)
        if (typeof timePos === 'number' && Number.isFinite(timePos)) {
          resumeAt = Math.max(0, timePos - (this.source?.trial?.start ?? 0))
        }
      }
      const change = ++this.playbackChange
      const source = await this.resolveSource(song.id)
      if (change !== this.playbackChange) return this.read()
      const duration = source.trial ? source.trial.end - source.trial.start : song.duration
      resumeAt = Math.min(Math.max(0, resumeAt), duration)
      // Bake resume into loadfile so playback does not start at 0 before a later seek lands.
      const start = (source.trial?.start ?? 0) + resumeAt
      const options = [
        start > 0 ? `start=${start}` : '',
        source.trial ? `end=${source.trial.end}` : '',
      ].filter(Boolean).join(',')
      this.source = source
      this.apply({
        song: source.trial ? { ...song, availability: 'preview' } : song,
        duration,
        position: resumeAt,
        buffering: true,
        error: undefined,
      })
      try {
        await this.mpv.send(['loadfile', source.url, 'replace', -1, options])
        await this.mpv.send(['set_property', 'pause', !playing])
        this.apply({ playing, buffering: false, sampledAt: Date.now() })
      } catch (error) {
        this.apply({ playing: false, buffering: false })
        throw error
      }
      return this.read()
    })
  }

  /** Compare with the sampled snapshot, which may have changed while mpv was queried. */
  async poll(queueVersion: string | null): Promise<PlaybackPoll> {
    const snapshot = await this.read()
    if (queueVersion !== snapshot.queueVersion) return snapshot
    const { queue, ...status } = snapshot
    return status
  }

  async read(): Promise<PlaybackSnapshot> {
    const current = this.state
    if (!this.mpv.started || !current.song || current.buffering) return { ...current, sampledAt: Date.now() }
    const inputs = ['time-pos', 'duration', 'pause', 'paused-for-cache']
    const [position, duration, pause, waiting] = await Promise.all(inputs.map(name =>
      this.mpv.send(['get_property', name]).catch(() => undefined),
    ))
    if (current !== this.state) return { ...this.state, sampledAt: Date.now() }
    const offset = this.source?.trial?.start ?? 0
    const next: PlaybackSnapshot = { ...current, buffering: waiting === true, sampledAt: Date.now() }
    if (typeof position === 'number') next.position = Math.max(0, Math.min(current.duration || Infinity, position - offset))
    if (typeof duration === 'number' && !this.source?.trial) next.duration = duration
    if (position !== undefined && typeof pause === 'boolean') next.playing = !pause
    this.state = next
    return next
  }

  act(action: PlayerAction, catalog: Map<string, Song>, snapshot: boolean) {
    return this.run(async () => {
      this.apply({ error: undefined })
      switch (action.type) {
        case 'play':
        case 'play-all': {
          // Replace the queue; keep only the capped prefix so one huge playlist cannot pin the catalog.
          const queue = playableTracks(action.ids, catalog).slice(0, this.queueLimit)
          const start = action.start && !queue.some(song => song.id === action.start)
            ? undefined
            : action.start
          this.order.reset(queue.length)
          await this.play(queue, startIndex(queue, start))
          break
        }
        case 'enqueue': {
          const added = playableTracks(action.ids, catalog)
          if (!added.length) break
          if (this.state.queue.length + added.length > this.queueLimit) {
            throw new ServiceError(413, 'QUEUE_FULL', `播放队列最多 ${this.queueLimit} 首，请先清空或更换列表`)
          }
          this.apply({ queue: [...this.state.queue, ...added], queueVersion: randomUUID() })
          this.order.append(added.length)
          break
        }
        case 'select': {
          if (this.state.queue[action.index]) await this.play(this.state.queue, action.index)
          break
        }
        case 'next': {
          const next = this.order.advance(this.state.index)
          if (next >= 0) await this.play(this.state.queue, next)
          break
        }
        case 'previous': {
          const previous = this.order.rewind(this.state.index)
          if (previous >= 0) await this.play(this.state.queue, previous)
          break
        }
        case 'mode':
          this.setPlayMode(action.mode)
          break
        case 'pause':
          if (this.mpv.started && this.state.song) await this.mpv.send(['set_property', 'pause', true])
          this.apply({ playing: false })
          break
        case 'resume':
          if (!this.state.song || this.state.position >= this.state.duration || !this.mpv.started) {
            await this.play(this.state.queue, Math.max(0, this.state.index))
          } else {
            await this.mpv.send(['set_property', 'pause', false])
            this.apply({ playing: true })
          }
          break
        case 'seek':
          if (this.mpv.started && this.state.song) {
            const position = Math.min(action.position, this.state.duration || action.position)
            await this.mpv.send(['seek', position + (this.source?.trial?.start ?? 0), 'absolute+exact'])
            this.apply({ position })
          }
          break
      }
      return snapshot ? this.read() : { ok: true }
    })
  }
}
