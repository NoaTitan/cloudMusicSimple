import type { PlayMode, Song } from '../shared/music.ts'

export class ServiceError extends Error {
  status: number
  code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export function playableTracks(ids: string[], catalog: Map<string, Song>) {
  const songs = ids.map(id => catalog.get(id))
  if (songs.some(song => !song)) {
    throw new ServiceError(400, 'UNKNOWN_TRACK', '曲目信息已过期，请刷新列表')
  }
  const playable = songs.filter((song): song is Song => Boolean(song && song.availability !== 'unavailable'))
  if (!playable.length) throw new ServiceError(422, 'NO_AUDIO', '这首曲目暂时没有可播放的音源')
  return playable
}

export function startIndex(queue: Song[], start?: string) {
  const index = start ? queue.findIndex(song => song.id === start) : 0
  return index < 0 ? 0 : index
}

export class PlayOrder {
  private mode: PlayMode
  private length = 0
  private order: number[] = []
  private positions = new Map<number, number>()
  private cursor = -1

  constructor(mode: PlayMode = 'loop') { this.mode = mode }

  get current() { return this.mode }

  reset(length: number) {
    this.length = Math.max(0, length)
    this.order = []
    this.positions.clear()
    this.cursor = -1
  }

  append(count: number) {
    if (count <= 0) return
    const start = this.length
    this.length += count
    if (this.mode === 'shuffle') {
      for (let index = start; index < this.length; index++) {
        this.positions.set(index, this.order.length)
        this.order.push(index)
      }
    }
  }

  /** New tracks should be the next ones reached, including while the queue is shuffled. */
  insertAfter(currentIndex: number, count: number) {
    if (count <= 0) return
    const at = currentIndex + 1
    const current = this.valid(currentIndex)
    const built = this.mode === 'shuffle' && this.order.length === this.length && this.positions.has(current)
    this.length += count
    if (this.mode !== 'shuffle') return
    if (!built) {
      this.build(current)
      this.placeNext(at, count)
      return
    }
    const shifted = this.order.map(index => index >= at ? index + count : index)
    const cursor = shifted.indexOf(current)
    const injected = Array.from({ length: count }, (_, offset) => at + offset)
    this.order = [...shifted.slice(0, cursor + 1), ...injected, ...shifted.slice(cursor + 1)]
    this.cursor = cursor
    this.reindex()
  }

  setMode(mode: PlayMode, currentIndex: number) {
    this.mode = mode
    this.order = []
    this.positions.clear()
    this.cursor = -1
    if (mode === 'shuffle' && this.length > 0) this.build(this.valid(currentIndex))
  }

  advance(index: number) {
    if (this.length === 0) return -1
    if (this.mode === 'loop' || this.mode === 'repeat-one') return (this.valid(index) + 1) % this.length
    this.locate(index)
    if (this.cursor + 1 < this.order.length) {
      this.cursor += 1
      return this.order[this.cursor]
    }
    this.build(this.valid(index))
    return this.order[Math.min(1, this.order.length - 1)]
  }

  /**
   * Tracks still ahead of this one before loop wraps or shuffle reshuffles.
   * Heart mode uses this so a refill lands before that boundary.
   */
  remainingAhead(index: number) {
    if (this.length === 0) return 0
    if (this.mode !== 'shuffle') return Math.max(0, this.length - 1 - this.valid(index))
    this.locate(index)
    return Math.max(0, this.order.length - 1 - this.cursor)
  }

  /** Natural playback repeats only the current track in single-repeat mode. */
  naturalAdvance(index: number) {
    if (this.length === 0) return -1
    if (this.mode === 'repeat-one') return this.valid(index)
    return this.advance(index)
  }

  rewind(index: number) {
    if (this.length === 0) return -1
    if (this.mode === 'loop' || this.mode === 'repeat-one') return (this.valid(index) - 1 + this.length) % this.length
    this.locate(index)
    this.cursor = this.cursor === 0 ? this.order.length - 1 : this.cursor - 1
    return this.order[this.cursor]
  }

  private valid(index: number) {
    return index >= 0 && index < this.length ? index : 0
  }

  /** Keep an inserted block immediately after the current track once a shuffle order exists. */
  private placeNext(at: number, count: number) {
    const injected = new Set(Array.from({ length: count }, (_, offset) => at + offset))
    const rest = this.order.filter(index => !injected.has(index))
    const block = Array.from({ length: count }, (_, offset) => at + offset)
    this.order = [rest[0], ...block, ...rest.slice(1)]
    this.cursor = 0
    this.reindex()
  }

  private reindex() {
    this.positions.clear()
    for (let position = 0; position < this.order.length; position++) this.positions.set(this.order[position], position)
  }

  private locate(index: number) {
    if (this.order.length !== this.length || !this.positions.has(index)) this.build(this.valid(index))
    else this.cursor = this.positions.get(index)!
  }

  private build(first: number) {
    const rest: number[] = []
    for (let index = 0; index < this.length; index++) if (index !== first) rest.push(index)
    for (let index = rest.length - 1; index > 0; index--) {
      const swap = Math.floor(Math.random() * (index + 1))
      const held = rest[index]
      rest[index] = rest[swap]
      rest[swap] = held
    }
    this.order = [first, ...rest]
    this.positions.clear()
    for (let index = 0; index < this.order.length; index++) this.positions.set(this.order[index], index)
    this.cursor = 0
  }
}
