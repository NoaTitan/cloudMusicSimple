import { randomUUID } from 'node:crypto'
import type { PlaybackPoll, PlaybackSnapshot, PlayerAction, PlayMode, Song } from '../shared/music.ts'
import { emptyPlayback, maxQueueLength } from '../shared/music.ts'
import { Mpv, type MpvEvent } from './mpv.ts'
import { playableTracks, PlayOrder, ServiceError, startIndex } from './player.ts'

/** Heart mode keeps asking NetEase for songs, so the live queue stays a sliding window. */
export const heartQueueLimit = 200
const heartRefillLead = 3

export interface SoundSource {
  url: string
  trial?: { start: number; end: number }
}

/** An idle player never creates a timer. Only committed changes wake the desktop bridge. */
export type PlaybackListener = (state: PlaybackSnapshot) => void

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
  private heart = false
  private extend?: () => Promise<Song[]>
  private listener?: PlaybackListener
  private loadStarted?: number
  // mpv still reports the previous file just after loadfile. Once file-loaded
  // arrives, a later paused-for-cache must be rechecked by ordinary samples.
  private awaitingFile = false
  private expectedEntry?: number
  private startedEntry?: number
  private loadingEvents?: MpvEvent[]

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

  /** Keep transport events and HTTP controls on the same ordered snapshot stream. */
  setPlaybackListener(listener?: PlaybackListener) {
    this.listener = listener
  }

  private notify() {
    this.listener?.({ ...this.state, sampledAt: Date.now() })
  }

  /** Heart mode refills through this callback; it runs inside the player lock. */
  setExtender(extend: () => Promise<Song[]>) {
    this.extend = extend
  }

  setHeart(active: boolean) {
    this.heart = active
    if (this.state.heart !== active) this.apply({ heart: active })
  }

  currentTrackId() {
    return this.state.song?.id
  }

  /** IDs that must remain in the community catalog while the queue is active. */
  queueIds() {
    return this.state.queue.map(song => song.id)
  }

  private apply(patch: Partial<PlaybackSnapshot>) {
    this.state = { ...this.state, ...patch }
  }

  private onEvent(event: MpvEvent) {
    if (!this.state.song || !['start-file', 'file-loaded', 'end-file'].includes(event.event)) return
    // The last events of the outgoing track may share a socket read with the
    // loadfile reply. Wait for its entry ID before attributing them to a song.
    if (this.loadingEvents) {
      this.loadingEvents.push(event)
      return
    }
    if (event.event === 'start-file') {
      this.startedEntry = event.playlist_entry_id
      return
    }
    // file-loaded has no ID of its own. mpv associates it with the last start-file.
    const entry = event.playlist_entry_id ?? this.startedEntry
    if (this.expectedEntry !== undefined && entry !== undefined && entry !== this.expectedEntry) return
    if (event.event === 'file-loaded') {
      this.awaitingFile = false
      if (this.loadStarted !== undefined) {
        console.info('[playback] mpv-ms', Math.round(performance.now() - this.loadStarted))
        this.loadStarted = undefined
      }
      this.apply({ buffering: false })
      this.notify()
    }
    if (event.event !== 'end-file') return
    if (event.reason === 'error') {
      this.awaitingFile = false
      this.loadStarted = undefined
      this.apply({ playing: false, buffering: false, error: '网易云音源未能播放，请重试或切歌' })
      this.notify()
    }
    if (event.reason === 'eof') {
      const change = this.playbackChange
      void this.run(async () => {
        if (change !== this.playbackChange) return
        await this.maybeExtend()
        // Logout or a failed session can reset the player while a refill is in flight.
        if (change !== this.playbackChange) return
        const next = this.order.naturalAdvance(this.state.index)
        if (next >= 0) await this.play(this.state.queue, next)
        else this.apply({ playing: false, buffering: false, position: this.state.duration })
        this.notify()
      }).catch(() => {
        this.apply({ playing: false, buffering: false, error: '下一首没有可用音源' })
        this.notify()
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
    this.heart = false
    this.state = { ...emptyPlayback(), mode: this.order.current, queueVersion: randomUUID() }
    this.order.reset(0)
    this.source = undefined
    this.loadingEvents = undefined
    this.expectedEntry = this.startedEntry = undefined
    this.awaitingFile = false
    this.loadStarted = undefined
    this.notify()
  }

  private run<T>(job: () => Promise<T>): Promise<T> {
    const request = this.tail.then(job)
    this.tail = request.catch(() => undefined)
    return request
  }

  /**
   * Ask for more heart-mode songs before the order wraps.
   * At the window cap, drop tracks already heard so the request can continue.
   */
  private async maybeExtend() {
    if (!this.heart || !this.extend || this.order.current === 'repeat-one') return
    const index = this.state.index
    if (index < 0 || this.order.remainingAhead(index) > heartRefillLead) return
    if (this.state.queue.length >= heartQueueLimit && index > 0) this.dropHeard(index)
    const change = this.playbackChange
    let added: Song[] = []
    try { added = await this.extend() }
    catch { added = [] }
    if (change !== this.playbackChange || !added.length) return
    const queued = new Set(this.state.queue.map(song => song.id))
    const room = heartQueueLimit - this.state.queue.length
    const songs = added.filter(song => !queued.has(song.id)).slice(0, room)
    if (!songs.length) return
    this.apply({ queue: [...this.state.queue, ...songs], queueVersion: randomUUID() })
    this.order.append(songs.length)
  }

  /** Move the current song to the front and forget everything that already played. */
  private dropHeard(index: number) {
    if (index <= 0) return
    const queue = this.state.queue.slice(index)
    const mode = this.order.current
    this.order.reset(queue.length)
    if (mode === 'shuffle') this.order.setMode(mode, 0)
    this.apply({ queue, index: 0, queueVersion: randomUUID() })
  }

  private async play(queue: Song[], index: number) {
    const song = queue[index]
    if (!song) return
    const change = this.playbackChange
    // Only log durations in opt-in diagnostics. Signed URLs and song metadata stay private.
    const started = process.env.CLOUDMUSIC_PLAYBACK_TIMINGS === '1' ? performance.now() : undefined
    const source = await this.resolveSource(song.id)
    if (change !== this.playbackChange) return
    // The old stream can finish while the URL is resolving. Invalidate its queued
    // EOF only when we actually replace it, so a failed request keeps normal advance.
    ++this.playbackChange
    if (started !== undefined) {
      this.loadStarted = performance.now()
      console.info('[playback] source-ms', Math.round(this.loadStarted - started))
    }
    const options = source.trial ? `start=${source.trial.start},end=${source.trial.end}` : ''
    const duration = source.trial ? source.trial.end - source.trial.start : song.duration
    this.source = source
    this.state = {
      song: source.trial ? { ...song, availability: 'preview' } : song,
      // Store the version with its queue so async samples cannot mix versions and data.
      queueVersion: queue === this.state.queue ? this.state.queueVersion : randomUUID(),
      queue, index, position: 0, duration, mode: this.order.current, heart: this.heart,
      playing: true, buffering: true, sampledAt: Date.now(),
    }
    await this.replaceStream(source.url, options, true)
  }

  /** Both quality changes and new songs replace the mpv playlist entry. */
  private async replaceStream(url: string, options: string, playing: boolean) {
    const change = this.playbackChange
    this.awaitingFile = true
    this.loadingEvents = []
    try {
      const reply = await this.mpv.send(['loadfile', url, 'replace', -1, options])
      if (change !== this.playbackChange) return
      // Older transports return no entry ID and continue using ordered events.
      this.expectedEntry = reply && typeof reply === 'object' && 'playlist_entry_id' in reply
        && typeof reply.playlist_entry_id === 'number' ? reply.playlist_entry_id : undefined
      const events = this.loadingEvents
      this.loadingEvents = undefined
      for (const event of events) this.onEvent(event)
      await this.mpv.send(['set_property', 'pause', !playing])
    } catch (error) {
      if (change !== this.playbackChange) return
      this.loadingEvents = undefined
      this.awaitingFile = false
      this.loadStarted = undefined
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
      const change = this.playbackChange
      // Sample mpv directly; cached state.position can lag while the UI interpolates.
      let resumeAt = this.state.position
      if (this.mpv.started && this.state.buffering !== true) {
        const timePos = await this.mpv.send(['get_property', 'time-pos']).catch(() => undefined)
        if (typeof timePos === 'number' && Number.isFinite(timePos)) {
          resumeAt = Math.max(0, timePos - (this.source?.trial?.start ?? 0))
        }
      }
      if (change !== this.playbackChange) return this.read()
      const source = await this.resolveSource(song.id)
      if (change !== this.playbackChange) return this.read()
      // Quality changes replace the stream too, even though the song stays the same.
      ++this.playbackChange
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
      await this.replaceStream(source.url, options, playing)
      this.notify()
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
    if (!this.mpv.started || !current.song || this.awaitingFile) return { ...current, sampledAt: Date.now() }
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
          const index = this.state.index
          // Nothing is playing yet, so the added track is the one that should start.
          if (index < 0 || !this.state.queue.length) {
            this.order.reset(added.length)
            await this.play(added, 0)
            break
          }
          // Play-next sits directly after the current track, ahead of anything already queued.
          const at = index + 1
          this.order.insertAfter(index, added.length)
          this.apply({
            queue: [...this.state.queue.slice(0, at), ...added, ...this.state.queue.slice(at)],
            queueVersion: randomUUID(),
          })
          break
        }
        case 'select': {
          if (this.state.queue[action.index]) await this.play(this.state.queue, action.index)
          break
        }
        case 'next': {
          const change = this.playbackChange
          await this.maybeExtend()
          if (change !== this.playbackChange) break
          const next = this.order.advance(this.state.index)
          if (next >= 0) await this.play(this.state.queue, next)
          break
        }
        case 'previous': {
          // The played prefix has been discarded, so wrapping would open an unplayed recommendation.
          if (this.heart && this.state.index <= 0) break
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
      if (!snapshot) {
        this.notify()
        return { ok: true }
      }
      const result = await this.read()
      this.listener?.(result)
      return result
    })
  }
}
