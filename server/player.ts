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
