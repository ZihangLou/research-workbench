'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const { readSettings, makeWriter } = require('../src/config.cjs')

const yieldTurn = () => new Promise(resolve => setImmediate(resolve))

test('an empty configuration creates fresh defaults without enabling external integration', () => {
  const first = readSettings(null)
  assert.equal(first.openOnStartup, true)
  assert.equal(first.restReminderMinutes, 45)
  assert.equal(first.researchWorkspaceUrl, '')
  assert.equal(first.researchWorkspaceLauncher, '')
  assert.equal(first.allowWorkspaceRestart, false)
  assert.equal(first.manuscriptLibraryDir, '')
  assert.deepEqual(first.ddls, [])
  assert.deepEqual(first.events, [])
  assert.deepEqual(first.studyTimer, { date: '', elapsedSeconds: 0 })

  first.ddls.push({ title: 'Example' })
  first.events.push({ title: 'Example meeting' })
  first.studyTimer.elapsedSeconds = 60
  const second = readSettings(null)
  assert.deepEqual(second.ddls, [])
  assert.deepEqual(second.events, [])
  assert.deepEqual(second.studyTimer, { date: '', elapsedSeconds: 0 })
})

test('existing preferences and unknown fields survive loading without changing the input', () => {
  const raw = {
    openOnStartup: false,
    restReminderMinutes: 0,
    researchWorkspaceUrl: 'http://localhost:8080',
    researchWorkspaceLauncher: 'example-launcher',
    allowWorkspaceRestart: true,
    manuscriptLibraryDir: 'example-library',
    manuscriptMeta: { 'example.md': { stage: 'draft', pinned: false } },
    ddls: [{ title: 'Review draft', date: '2040-01-17' }],
    events: [{ title: 'Discuss draft', date: '2040-01-18' }],
    studyTimer: { date: '2040-01-16', elapsedSeconds: 77 },
    extraPreference: { compact: false, pinned: ['example'] },
  }
  const original = structuredClone(raw)
  const settings = readSettings(raw)
  assert.deepEqual(raw, original)
  for (const [key, value] of Object.entries(original)) {
    assert.deepEqual(settings[key], value, key)
  }

  const partial = { openOnStartup: false, restReminderMinutes: 0 }
  const complete = readSettings(partial)
  assert.deepEqual(partial, { openOnStartup: false, restReminderMinutes: 0 })
  assert.deepEqual(complete.events, [])
  assert.equal(complete.openOnStartup, false)
  assert.equal(complete.restReminderMinutes, 0)
})

test('the settings writer captures each call immediately and serializes writes', async () => {
  const started = []
  let releaseFirst
  const firstWrite = new Promise(resolve => { releaseFirst = resolve })
  const writer = makeWriter(async snapshot => {
    started.push(snapshot)
    if (started.length === 1) await firstWrite
  })

  const source = { events: [{ completed: false }], sequence: 1 }
  const first = writer(source)
  source.events[0].completed = true
  source.sequence = 2
  const second = writer(source)
  source.events.push({ completed: false })
  source.sequence = 3

  await yieldTurn()
  try {
    assert.deepEqual(started, [{ events: [{ completed: false }], sequence: 1 }])
  } finally {
    releaseFirst()
    await Promise.all([first, second])
  }
  assert.deepEqual(started, [
    { events: [{ completed: false }], sequence: 1 },
    { events: [{ completed: true }], sequence: 2 },
  ])
})

test('a failed write rejects its own caller and later writes still run in order', async () => {
  const started = []
  const failure = new Error('temporary save failure')
  const writer = makeWriter(async snapshot => {
    started.push(snapshot.id)
    if (snapshot.id === 1) throw failure
  })

  const first = assert.rejects(writer({ id: 1 }), error => error === failure)
  const second = writer({ id: 2 })
  await Promise.all([first, second])
  await writer({ id: 3 })
  assert.deepEqual(started, [1, 2, 3])
})
