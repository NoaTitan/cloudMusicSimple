import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PlaybackBridge, playbackPollFor } from '../electron/playback-bridge.ts'
import { emptyPlayback, type PlaybackPoll, type PlaybackSnapshot, type Song } from '../shared/music.ts'

const song: Song = {
  id: 'song-1', title: '曲目', artist: '歌手', album: '专辑', duration: 32, availability: 'available',
}

function snapshot(patch: Partial<PlaybackSnapshot> = {}): PlaybackSnapshot {
  return { ...emptyPlayback(), queueVersion: 'queue-1', queue: [song], song, ...patch }
}

function scheduler() {
  let nextId = 1
  const tasks = new Map<number, { callback: () => void; delay: number }>()
  return {
    tasks,
    set(callback: () => void, delay: number) {
      const id = nextId++
      tasks.set(id, { callback, delay })
      return id
    },
    clear(handle: unknown) { tasks.delete(Number(handle)) },
    async runNext() {
      const entry = tasks.entries().next().value
      assert.ok(entry)
      const [id, task] = entry
      tasks.delete(id)
      task.callback()
      await Promise.resolve()
      await Promise.resolve()
    },
  }
}

test('two visible subscribers share one playback sample per timer tick', async () => {
  const clock = scheduler()
  const requested: Array<string | null> = []
  const sent: Array<[number, PlaybackPoll]> = []
  let position = 0
  const bridge = new PlaybackBridge({
    scheduler: clock,
    sample: async version => {
      requested.push(version)
      position++
      return snapshot({ position, sampledAt: position, playing: true }) as PlaybackPoll
    },
    send: (id, value) => sent.push([id, value]),
  })

  await bridge.subscribe(1, false)
  await bridge.subscribe(2, false)
  assert.equal(requested.length, 1)
  bridge.setVisible(1, true)
  bridge.setVisible(2, true)
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(requested.length, 2)
  assert.equal(clock.tasks.size, 1)
  assert.equal(clock.tasks.values().next().value?.delay, 2200)

  await clock.runNext()
  assert.equal(requested.length, 3)
  assert.deepEqual(sent.slice(-2).map(([id]) => id), [1, 2])
  assert.equal(sent.at(-1)?.[1], sent.at(-2)?.[1])
})

test('all hidden subscribers stop sampling and becoming visible samples immediately', async () => {
  const clock = scheduler()
  let samples = 0
  const bridge = new PlaybackBridge({
    scheduler: clock,
    sample: async () => { samples++; return snapshot({ sampledAt: samples }) },
    send: () => undefined,
  })

  await bridge.subscribe(1, false)
  bridge.setVisible(1, true)
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(samples, 2)
  bridge.setVisible(1, false)
  assert.equal(clock.tasks.size, 0)
  await clock.runNext().catch(() => undefined)
  assert.equal(samples, 2)

  bridge.setVisible(1, true)
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(samples, 3)
  assert.equal(clock.tasks.size, 1)
})

test('a new subscriber receives the current full snapshot without another sample', async () => {
  let samples = 0
  const bridge = new PlaybackBridge({
    sample: async () => { samples++; return snapshot({ sampledAt: samples }) },
    send: () => undefined,
  })

  const first = await bridge.subscribe(1, false)
  const second = await bridge.subscribe(2, false)
  assert.equal(samples, 1)
  assert.equal(first, second)
  assert.deepEqual(second.queue, [song])
})

test('shared samples reuse queue and song objects when only playback changes', async () => {
  const clock = scheduler()
  let position = 0
  const bridge = new PlaybackBridge({
    scheduler: clock,
    sample: async () => snapshot({
      sampledAt: ++position,
      playing: true,
      position,
      song: position === 1 ? song : { ...song },
    }),
    send: () => undefined,
  })
  await bridge.subscribe(1, true)
  const previous = bridge.current()
  await clock.runNext()
  const merged = bridge.current()
  assert.notEqual(merged, previous)
  assert.equal(merged.queue, previous.queue)
  assert.equal(merged.song, previous.song)
  assert.equal(merged.position, 2)
})

test('playbackPollFor omits queue only when the subscriber already holds the version', () => {
  const full = snapshot()
  assert.equal(playbackPollFor(full).queue, full.queue)
  assert.equal(playbackPollFor(full, 'other').queue, full.queue)
  assert.equal(playbackPollFor(full, full.queueVersion).queue, undefined)
})

test('visible ticks omit queue until the version changes', async () => {
  const clock = scheduler()
  const sent: PlaybackPoll[] = []
  let version = 'queue-1'
  let position = 0
  const bridge = new PlaybackBridge({
    scheduler: clock,
    sample: async () => snapshot({
      queueVersion: version,
      queue: version === 'queue-1' ? [song] : [{ ...song, id: 'song-2' }],
      song: version === 'queue-1' ? song : { ...song, id: 'song-2' },
      sampledAt: ++position,
      playing: true,
      position,
    }),
    send: (_id, value) => sent.push(value),
  })

  await bridge.subscribe(1, true)
  sent.length = 0
  await clock.runNext()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].queue, undefined)
  assert.equal(sent[0].queueVersion, 'queue-1')

  version = 'queue-2'
  await clock.runNext()
  assert.equal(sent.length, 2)
  assert.deepEqual(sent[1].queue, [{ ...song, id: 'song-2' }])
  assert.equal(sent[1].queueVersion, 'queue-2')
})
