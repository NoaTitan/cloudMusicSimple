import type { PlayerAction, Song } from '../shared/music.ts'

export type PlaybackAction = Exclude<PlayerAction, { type: 'seek' }>

interface Request {
  action: PlaybackAction
  resolve: (success: boolean) => void
}

/** Keep one transport operation in flight and one replaceable, explicit song choice. */
export class PlaybackActions {
  private current?: Request
  private next?: Request

  get busy() { return Boolean(this.current) }

  /** A queue index from the old screen is unsafe once another command replaces the queue. */
  submit(action: PlaybackAction, queue: Song[], run: (action: PlaybackAction, latest: () => boolean) => Promise<boolean>) {
    if (this.current && action.type !== 'play' && action.type !== 'play-all' && action.type !== 'select') {
      return Promise.resolve(false)
    }
    if (action.type === 'select' && this.current && this.current.action.type !== 'select') {
      const selected = queue[action.index]
      if (!selected) return Promise.resolve(false)
      action = { type: 'play', ids: queue.map(song => song.id), start: selected.id }
    }
    return new Promise<boolean>(resolve => {
      const request = { action, resolve }
      if (this.current) {
        this.next?.resolve(false)
        this.next = request
      } else {
        this.current = request
        void this.drain(run)
      }
    })
  }

  /** A logout invalidates both slots, including a response already on its way back. */
  clear() {
    this.current?.resolve(false)
    this.next?.resolve(false)
    this.current = this.next = undefined
  }

  private async drain(run: (action: PlaybackAction, latest: () => boolean) => Promise<boolean>) {
    while (this.current) {
      const request: Request = this.current
      const latest = () => this.current === request && !this.next
      const success = await run(request.action, latest).catch(() => false)
      if (this.current !== request) return
      request.resolve(success && latest())
      this.current = this.next
      this.next = undefined
    }
  }
}
