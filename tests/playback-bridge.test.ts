import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PlaybackBridge, playbackPollFor } from '../electron/playback-bridge.ts'
import { emptyPlayback, mergePlaybackSnapshot, needsPlaybackQueue, type PlaybackPoll, type PlaybackSnapshot, type Song } from '../shared/music.ts'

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

test('a slow subscription never reopens a hidden or destroyed window or cancels a newer show', async () => {
  const clock = scheduler()
  const first = Promise.withResolvers<PlaybackSnapshot>()
  const sent: number[] = []
  const bridge = new PlaybackBridge({
    sample: () => first.promise, scheduler: clock, send: id => sent.push(id),
  })
  bridge.setVisible(1, true)
  const requests = [bridge.subscribe(1), bridge.subscribe(2), bridge.subscribe(3, false)]
  // Closing a lyrics window or minimizing the main window can beat the mpv reply.
  bridge.setVisible(1, false)
  bridge.unsubscribe(2)
  bridge.setVisible(3, true)
  first.resolve(snapshot())
  await Promise.all(requests)
  sent.length = 0
  bridge.publish(snapshot({ position: 7 }))
  assert.deepEqual(sent, [3])
  bridge.unsubscribe(3)
  assert.equal(clock.tasks.size, 0)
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

test('a missed full queue never commits an orphaned version and the next full packet repairs it', () => {
  const original = snapshot({ index: 0 })
  const replacement = snapshot({ queueVersion: 'replacement', index: 0, queue: [{ ...song, id: 'other' }], song: { ...song, id: 'other' } })
  const lean = playbackPollFor(replacement, 'replacement')
  assert.ok(needsPlaybackQueue(original, lean))
  const missed = mergePlaybackSnapshot(original, lean)
  assert.equal(missed.queue, original.queue)
  assert.equal(missed.queueVersion, original.queueVersion)
  assert.equal(missed.song, original.song)
  const repaired = mergePlaybackSnapshot(missed, replacement)
  assert.equal(repaired.queue, replacement.queue)
  const damaged = { ...repaired, queue: [] }
  assert.ok(needsPlaybackQueue(damaged, lean))
  assert.equal(mergePlaybackSnapshot(damaged, replacement).queue, replacement.queue)
  // A partially restored cache can have the expected length and the wrong song.
  const mixed = { ...repaired, queue: original.queue }
  assert.ok(needsPlaybackQueue(mixed, lean))
  assert.equal(mergePlaybackSnapshot(mixed, replacement).queue, replacement.queue)
  const stopped = snapshot({ queue: [], song: null, index: -1, queueVersion: 'empty' })
  assert.equal(needsPlaybackQueue(stopped, playbackPollFor(stopped, 'empty')), false)
  assert.equal(mergePlaybackSnapshot(repaired, stopped).queue.length, 0)
})

test('an immediate playback event beats an older in-flight sample without waking hidden windows', async () => {
  const clock = scheduler()
  const sent: number[] = []
  const slow = Promise.withResolvers<PlaybackSnapshot>()
  const bridge = new PlaybackBridge({
    scheduler: clock, sample: () => slow.promise,
    send: id => sent.push(id),
  })
  const initial = bridge.subscribe(8, true)
  bridge.publish(snapshot({ position: 5 }))
  slow.resolve(snapshot({ position: 2 }))
  assert.equal((await initial).position, 5)
  await bridge.subscribe(9, false)
  bridge.publish(snapshot({ position: 7, playing: true }))
  assert.deepEqual(sent, [8])
  assert.equal([...clock.tasks.values()][0].delay, 2200)
  bridge.setVisible(8, false)
  bridge.publish(snapshot({ position: 10, playing: true }))
  assert.equal(bridge.current().position, 10)
  assert.equal(clock.tasks.size, 0)
  assert.deepEqual(sent, [8])
  bridge.close()
  bridge.publish(snapshot({ position: 12 }))
  assert.equal(bridge.current().position, 10)
})
