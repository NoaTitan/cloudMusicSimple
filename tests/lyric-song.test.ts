import assert from 'node:assert/strict'
import { test } from 'node:test'
import { effectScope, ref, watch } from 'vue'
import { useLyricSong } from '../src/lyric-song.ts'

test('late audio events cannot restore intermediate lyrics during a rapid selection', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const scope = effectScope()
  t.after(() => scope.stop())
  const pending = ref<string>()
  const playing = ref('old')
  const requests: string[] = []
  scope.run(() => {
    const id = useLyricSong(() => pending.value, () => playing.value)
    watch(id, value => { if (value) requests.push(value) }, { flush: 'sync' })
    for (let index = 1; index <= 20; index++) {
      pending.value = String(index)
      t.mock.timers.tick(20)
      assert.equal(id.value, undefined)
    }
    // mpv may finish two superseded loads before the final one is ready.
    playing.value = '1'
    t.mock.timers.tick(60)
    playing.value = '12'
    assert.equal(id.value, '20')
    playing.value = '20'
    pending.value = undefined
    assert.deepEqual(requests, ['20'])
  })
})

test('a fast response or a failed selection releases the lyric preview immediately', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const scope = effectScope()
  const pending = ref<string | undefined>('new')
  const playing = ref('old')
  const id = scope.run(() => useLyricSong(() => pending.value, () => playing.value))!
  playing.value = 'new'
  pending.value = undefined
  assert.equal(id.value, 'new')
  pending.value = 'failed'
  t.mock.timers.tick(80)
  assert.equal(id.value, 'failed')
  pending.value = undefined
  assert.equal(id.value, 'new')
  pending.value = 'unmounted'
  scope.stop()
  t.mock.timers.tick(100)
  assert.equal(id.value, undefined)
})
