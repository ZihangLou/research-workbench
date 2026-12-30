'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { EventEmitter } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')
const { connect } = require('../src/client.cjs')
const { experimentId, makeSnapshotFixture, specText, writeEvent: writeFixtureEvent } = require('./fixture.cjs')

const source = require('../output/engine.cjs')

function start(t, options = {}) {
  let client
  t.after(() => client?.close())
  const root = makeSnapshotFixture(t)

  const inbox = []
  const signal = new EventEmitter()
  client = connect(source, { root, debounceMs: 100, pollMs: 250, ...options }, message => {
    inbox.push(message)
    signal.emit('message', message)
  })

  function next(type, { after = inbox.length, where = () => true } = {}) {
    return new Promise((resolve, reject) => {
      function finish(error, message) {
        clearTimeout(timer)
        signal.removeListener('message', inspect)
        if (error) reject(error)
        else resolve(message)
      }
      function inspect() {
        const messages = inbox.slice(after)
        const failure = messages.find(message => message.type === 'fatal')
        if (failure) {
          finish(new Error(failure.detail))
          return
        }
        const match = messages.find(message => message.type === type && where(message))
        if (match) finish(null, match)
      }
      const timer = setTimeout(() => {
        const received = inbox.slice(after).map(message => [message.type, message.reason, message.detail])
        finish(new Error('Timed out waiting for ' + type + '. Received ' + JSON.stringify(received)))
      }, 7000)
      signal.on('message', inspect)
      inspect()
    })
  }

  return { root, client, inbox, next }
}

function writeEvent(root, id, title) {
  return writeFixtureEvent(root, id, { title })
}

function dataFrom(message) {
  assert.ok(message.html, 'Expected a new HTML snapshot')
  const match = message.html.match(/<script[^>]+type="application\/json"[^>]*>([\s\S]*?)<\/script>/)
  assert.ok(match, 'Expected embedded data')
  return JSON.parse(match[1])
}

test('session opens the project, re-reads changed sources, and suppresses duplicate HTML', async t => {
  const { root, client, inbox, next } = start(t)
  const opening = await next('snapshot', { after: 0 })
  const original = dataFrom(opening)
  assert.equal(opening.reason, 'open')
  assert.equal(opening.stats.events, 4)
  assert.equal(opening.stats.specs, 2)
  assert.equal(opening.stats.frozen, 0)
  assert.equal(opening.stats.pass, 0)
  assert.equal(opening.warnings, 0)
  assert.match(client.channel, /^[a-f0-9]{32}$/)
  assert.ok(opening.html.includes('const FRAME_CHANNEL="' + client.channel + '";'))

  const manual = next('snapshot', { where: msg => msg.reason === 'refresh' })
  client.refresh()
  const unchanged = await manual
  assert.equal(unchanged.html, null)
  assert.equal(unchanged.digest, opening.digest)

  const updatedEvent = next('snapshot', { where: msg => msg.stats.events === 5 })
  writeEvent(root, 'autorefresh', 'Synthetic automatic refresh')
  const withNewEvent = await updatedEvent
  assert.equal(dataFrom(withNewEvent).rows[0].id, 'autorefresh')
  assert.notEqual(withNewEvent.digest, opening.digest)

  const specDirectory = path.join(root, 'research_specs', experimentId)
  const specV5 = path.join(specDirectory, 'spec.v5.md')
  const v5 = specText(5, 'candidate')
  const updatedSpec = next('snapshot', { where: msg => msg.stats.specs === 3 })
  fs.writeFileSync(specV5, v5, 'utf8')
  const withNewSpec = await updatedSpec
  const includedSpec = dataFrom(withNewSpec).docs.find(doc => doc.exp === experimentId && doc.rev === 5)
  assert.ok(includedSpec)
  assert.equal(includedSpec.specStatus, 'candidate')

  const moreSpec = next('snapshot', { where: msg => msg.digest !== withNewSpec.digest && msg.stats.specs === 3 })
  fs.writeFileSync(specV5, specText(5, 'candidate', 'Edited spec fixture'), 'utf8')
  const withChangedSpec = await moreSpec
  const editedSpec = dataFrom(withChangedSpec).docs.find(doc => doc.exp === experimentId && doc.rev === 5)
  assert.match(editedSpec.original, /Edited spec fixture/)
  assert.notEqual(editedSpec.sha, includedSpec.sha)
  assert.equal(withChangedSpec.stats.pass, original.stats.pass)

  const deletedSpec = next('snapshot', { where: msg => msg.stats.specs === 2 })
  fs.unlinkSync(specV5)
  assert.ok(dataFrom(await deletedSpec).docs.every(doc => doc.rev !== 5))

  client.close()
  const closedCount = inbox.length
  writeEvent(root, 'after-close', 'Synthetic edit after close')
  client.refresh()
  await delay(1100)
  assert.equal(inbox.length, closedCount)
})

test('write lock and partial JSON retain the latest successful snapshot until recovery', async t => {
  const { root, inbox, next } = start(t)
  const stable = await next('snapshot', { after: 0 })
  const lock = path.join(root, 'research_log/.write.lock')
  let from = inbox.length
  const locked = next('problem')
  fs.writeFileSync(lock, 'synthetic lock', 'utf8')
  writeEvent(root, 'behind-lock', 'Synthetic event behind lock')
  const waitingForLock = await locked
  assert.equal(waitingForLock.retained, true)
  assert.match(waitingForLock.detail, /写入|解锁/)
  assert.ok(!inbox.slice(from).some(message => message.type === 'snapshot' && message.digest !== stable.digest))

  const settledLock = next('snapshot', { where: msg => msg.stats.events === 5 })
  fs.unlinkSync(lock)
  const unlocked = await settledLock
  assert.ok(dataFrom(unlocked).rows.some(row => row.id === 'behind-lock'))

  from = inbox.length
  const invalidFile = path.join(root, 'research_log/events/partial.json')
  const invalid = next('problem')
  fs.writeFileSync(invalidFile, '{"id":', 'utf8')
  const waitingForJson = await invalid
  assert.equal(waitingForJson.retained, true)
  assert.match(waitingForJson.detail, /日志|元数据/)
  assert.ok(!inbox.slice(from).some(message => message.type === 'snapshot' && message.digest !== unlocked.digest))

  const repaired = next('snapshot', { where: msg => msg.stats.events === 6 })
  writeEvent(root, 'partial', 'Synthetic repaired JSON')
  assert.ok(dataFrom(await repaired).rows.some(row => row.id === 'partial'))
})

test('a project with automatic refresh disabled updates only after a manual request', async t => {
  const { root, client, inbox, next } = start(t, { auto: false })
  const opening = await next('snapshot', { after: 0 })
  assert.equal(opening.stats.events, 4)
  const count = inbox.length
  writeEvent(root, 'manual', 'Synthetic manual update')
  await delay(900)
  assert.equal(inbox.length, count)
  const manual = next('snapshot', { where: msg => msg.reason === 'refresh' })
  client.refresh()
  const updated = await manual
  assert.equal(updated.stats.events, 5)
  assert.ok(dataFrom(updated).rows.some(row => row.id === 'manual'))
})
