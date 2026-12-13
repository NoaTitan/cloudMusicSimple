import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PlaybackActions, type PlaybackAction } from '../src/playback-actions.ts'
import type { Song } from '../shared/music.ts'

const queue: Song[] = Array.from({ length: 20 }, (_, i) => ({
  id: String(i), title: String(i), artist: '歌手', album: '专辑', duration: 100, availability: 'available',
}))

test('twenty rapid choices send only the in-flight and last song, never committing stale metadata', async () => {
  const actions = new PlaybackActions()
  const latch = Promise.withResolvers<void>()
  const sent: number[] = []
  const committed: number[] = []
  const run = async (action: PlaybackAction, latest: () => boolean) => {
    if (action.type !== 'select') return false
    sent.push(action.index)
    await latch.promise
    if (latest()) committed.push(action.index)
    return true
  }
  const results = queue.map((_, index) => actions.submit({ type: 'select', index }, queue, run))
  assert.equal(await actions.submit({ type: 'next' }, queue, run), false)
  latch.resolve()
  assert.deepEqual(await Promise.all(results), [...Array(19).fill(false), true])
  assert.deepEqual(sent, [0, 19])
  assert.deepEqual(committed, [19])
  assert.equal(actions.busy, false)
})

test('a selection queued during playlist replacement remains tied to the displayed song', async () => {
  const actions = new PlaybackActions()
  const sent: PlaybackAction[] = []
  const run = async (a: PlaybackAction) => { sent.push(a); return true }
  const first = actions.submit({ type: 'play', ids: ['unrelated'] }, queue, run)
  const second = actions.submit({ type: 'select', index: 4 }, queue, run)
  assert.deepEqual(await Promise.all([first, second]), [false, true])
  assert.deepEqual(sent[1], { type: 'play', ids: queue.map(s => s.id), start: '4' })
})

test('a logout invalidates pending actions even if a new session starts before the old request completes', async () => {
  const actions = new PlaybackActions()
  const old = Promise.withResolvers<boolean>()
  const select = { type: 'select' as const, index: 1 }
  const first = actions.submit(select, queue, () => old.promise)
  const second = actions.submit(select, queue, () => old.promise)
  actions.clear()
  const fresh = actions.submit(select, queue, async () => true)
  old.resolve(true)
  assert.deepEqual(await Promise.all([first, second, fresh]), [false, false, true])
})
