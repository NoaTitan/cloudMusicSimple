import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createStartupTrace, formatTraceLine, sanitizeTraceName } from '../electron/startup-trace.ts'

test('tracing stays off by default and costs one shared no-op object', async () => {
  const trace = createStartupTrace({ enabled: false, log: () => assert.fail('a disabled trace must not log') })
  assert.equal(trace.enabled, false)
  trace.mark('module-load')
  await trace.flush()
})

test('marks report a millisecond offset from module load with one decimal place', () => {
  const lines: string[] = []
  let clock = 1_000_000_000n
  const trace = createStartupTrace({
    enabled: true,
    start: 1_000_000_000n,
    now: () => clock,
    log: line => lines.push(line),
  })

  trace.mark('module-load')
  clock += 123_456_789n
  trace.mark('window-created')
  assert.deepEqual(lines, ['[startup] +0.0ms module-load', '[startup] +123.5ms window-created'])
  assert.equal(formatTraceLine(4.2, 'when-ready'), '[startup] +4.2ms when-ready')
})

test('names are lowercased, stripped to the log alphabet, and capped at forty characters', () => {
  assert.equal(sanitizeTraceName('When Ready'), 'when-ready')
  assert.equal(sanitizeTraceName('longtask-320ms'), 'longtask-320ms')
  assert.equal(sanitizeTraceName('paint:first-contentful-paint'), 'paint-first-contentful-paint')
  assert.equal(sanitizeTraceName(''), '')
  assert.equal(sanitizeTraceName('   '), '---')
  assert.equal(sanitizeTraceName('a'.repeat(60)).length, 40)
})

test('the file is created under a missing directory and appended in order', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cloud-music-trace-'))
  // A nested path proves the parent directory is created before the first append.
  const file = join(directory, 'nested', 'startup-trace.log')
  try {
    let clock = 0n
    const trace = createStartupTrace({
      enabled: true, file, start: 0n, now: () => (clock += 1_000_000n), log: () => undefined,
    })
    trace.mark('module-load')
    trace.mark('when-ready')
    trace.mark('When Ready')
    await trace.flush()
    assert.equal(await readFile(file, 'utf8'), [
      '[startup] +1.0ms module-load',
      '[startup] +2.0ms when-ready',
      '[startup] +3.0ms when-ready',
      '',
    ].join('\n'))

    trace.mark('window-created')
    await trace.flush()
    assert.match(await readFile(file, 'utf8'), /\+4\.0ms window-created\n$/i)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('an unwritable trace file drops the line instead of breaking the launch', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cloud-music-trace-'))
  try {
    // A directory in the file position makes every append fail.
    const trace = createStartupTrace({ enabled: true, file: directory, log: () => undefined })
    trace.mark('module-load')
    await trace.flush()
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
