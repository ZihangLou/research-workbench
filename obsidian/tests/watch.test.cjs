'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { setTimeout: sleep } = require('node:timers/promises')
const { test } = require('node:test')
const { watchProject } = require('../src/watch.cjs')

function makeFixture(t) {
  const temp = fs.mkdtempSync(path.join(__dirname, 'watch-fixture-'))
  const root = path.join(temp, 'project')
  fs.mkdirSync(root)
  const notices = []
  const errors = []
  let watcher
  t.after(() => {
    watcher?.close()
    assert.equal(path.dirname(temp), __dirname)
    assert.match(path.basename(temp), /^watch-fixture-/)
    fs.rmSync(temp, { recursive: true, force: true })
  })

  return {
    temp, root, notices, errors,
    start(options = {}) {
      watcher = watchProject({
        root, debounceMs: 45, pollMs: 10_000,
        onChange: reason => notices.push(reason),
        onError: error => errors.push(error.message),
        ...options
      })
      return watcher
    },
    write(relative, bytes = '{}') {
      const file = path.join(root, relative)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, bytes)
      return file
    },
    async nextNotice(reason = 'filesystem') {
      await until(() => notices.includes(reason), 'expected ' + reason + ' refresh')
      notices.length = 0
    }
  }
}

async function until(condition, label) {
  const deadline = Date.now() + 4500
  while (!condition()) {
    if (Date.now() >= deadline) assert.fail(label)
    await sleep(15)
  }
}

test('discovers missing log and spec directories, then follows event and spec edits', async t => {
  const fixture = makeFixture(t)
  fixture.start()
  const event = fixture.write('research_log/events/e-1.json')
  await fixture.nextNotice()
  fs.writeFileSync(event, '{"changed":true}')
  await fixture.nextNotice()
  fs.unlinkSync(event)
  await fixture.nextNotice()

  fixture.write('research_specs/EXP-001/spec.v1.md', 'v1')
  await fixture.nextNotice()
  const rev = fixture.write('research_specs/EXP-001/spec.v2.md', 'v2')
  await fixture.nextNotice()
  fs.writeFileSync(rev, 'revised content')
  await fixture.nextNotice()
  fs.unlinkSync(rev)
  await fixture.nextNotice()
  assert.deepEqual(fixture.errors, [])
})

test('debounces a burst and refreshes again when a project write lock disappears', async t => {
  const fixture = makeFixture(t)
  fixture.write('research_log/events/existing.json')
  fixture.start({ debounceMs: 140 })
  for (let i = 0; i < 7; i++) {
    fixture.write('research_log/events/burst-' + i + '.json')
    await sleep(8)
  }
  await until(() => fixture.notices.length > 0, 'burst was not observed')
  await sleep(240)
  assert.deepEqual(fixture.notices, ['filesystem'])
  fixture.notices.length = 0
  const lock = fixture.write('research_log/.write.lock')
  await fixture.nextNotice()
  fs.unlinkSync(lock)
  await fixture.nextNotice()
  assert.deepEqual(fixture.errors, [])
})

test('rewatches an event directory that is replaced', async t => {
  const fixture = makeFixture(t)
  const first = fixture.write('research_log/events/before.json')
  fixture.start()
  const oldDirectory = path.dirname(first)
  fs.renameSync(oldDirectory, path.join(fixture.root, 'research_log', 'events-backup'))
  fixture.write('research_log/events/after.json')
  await fixture.nextNotice()
  // An unusual name still changes the inputs that the reader must validate.
  fixture.write('research_log/events/bad event name.json')
  await fixture.nextNotice()
})

test('filters irrelevant notices and follows sources added after startup', async t => {
  const fixture = makeFixture(t)
  const verify = fixture.write('outputs/EXP-01/verify.json')
  fixture.write('research_log/events/existing.json')
  fixture.write('research_specs/EXP-01/spec.v1.md', 'v1')
  const profile = path.join(fixture.temp, 'profile.json')
  fs.writeFileSync(profile, '{}')
  const watcher = fixture.start({ profilePath: profile })
  fixture.write('research_log/README.md', '# unrelated')
  fixture.write('research_specs/EXP-01/notes.txt', 'unrelated')
  fs.writeFileSync(verify, '{"ignored":true}')
  await sleep(180)
  assert.deepEqual(fixture.notices, [])
  watcher.updateFiles(['outputs/EXP-01/verify.json'])
  assert.deepEqual(fixture.notices, [])
  fs.writeFileSync(verify, '{"status":"PASS"}')
  await fixture.nextNotice()
  const temporary = path.join(fixture.temp, 'profile.next')
  fs.writeFileSync(temporary, '{"name":"replacement"}')
  fs.renameSync(temporary, profile)
  await fixture.nextNotice()
  watcher.updateFiles([])
  fs.writeFileSync(verify, '{"ignored":true}')
  await sleep(170)
  assert.deepEqual(fixture.notices, [])
  assert.deepEqual(fixture.errors, [])
})

test('periodic metadata checks find edits with no native watch support', async t => {
  t.mock.method(fs, 'watch', () => {
    throw Object.assign(new Error('Unavailable watcher'), { code: 'ENOSYS' })
  })
  const fixture = makeFixture(t)
  fixture.write('research_log/events/already-here.json', '{}')
  fixture.start({ pollMs: 35 })
  fixture.write('research_log/events/already-here.json', '{"new":true}')
  await fixture.nextNotice('poll')
  const added = fixture.write('research_specs/EXP-001/spec.v1.md', 'newly created')
  await fixture.nextNotice('poll')
  fs.unlinkSync(added)
  await fixture.nextNotice('poll')
  assert.equal(fixture.errors.length, 1)
  assert.match(fixture.errors[0], /using periodic checks/)
})

test('publishes an existing input change during an update of the source list', async t => {
  t.mock.method(fs, 'watch', () => Object.assign(new EventEmitter(), { close() {} }))
  const fixture = makeFixture(t)
  fixture.write('research_log/events/initial.json')
  const watcher = fixture.start()
  fixture.write('research_log/events/new.json')
  fixture.write('outputs/new-source.csv', 'header\n1')
  watcher.updateFiles(['outputs/new-source.csv'])
  await fixture.nextNotice('sources')
  assert.deepEqual(fixture.errors, [])
})

test('close releases all native watches and the deferred refresh', async t => {
  const watchers = []
  t.mock.method(fs, 'watch', (_directory, _options, callback) => {
    const watcher = Object.assign(new EventEmitter(), {
      callback,
      closed: false,
      close() { this.closed = true }
    })
    watchers.push(watcher)
    return watcher
  })
  const fixture = makeFixture(t)
  fixture.write('research_log/events/e-1.json')
  const handle = fixture.start({ debounceMs: 70, pollMs: 30 })
  for (const watcher of watchers) watcher.callback('change', 'e-1.json')
  handle.close()
  handle.close()
  handle.updateFiles(['new.json'])
  fixture.write('research_log/events/e-2.json')
  await sleep(155)
  assert.ok(watchers.length >= 3)
  assert.ok(watchers.every(watcher => watcher.closed))
  assert.deepEqual(fixture.notices, [])
})

test('path validation rejects source traversal and lexical path aliases', t => {
  const fixture = makeFixture(t)
  assert.throws(() => fixture.start({ root: 'relative' }), /local absolute/)
  assert.throws(() => fixture.start({ files: ['../outside.json'] }), /Unsafe/)
  assert.throws(() => fixture.start({ files: ['./same.json'] }), /Unsafe/)
  assert.throws(() => fixture.start({ files: ['.obsidian/secret.json'] }), /Unsafe/)
  assert.throws(() => fixture.start({ files: ['folder\\unsafe.json'] }), /Unsafe/)
  assert.throws(() => fixture.start({ profilePath: 'relative.json' }), /local absolute/)
})

test('does not inspect or watch a junction target', async t => {
  const fixture = makeFixture(t)
  const external = path.join(fixture.temp, 'external')
  fs.mkdirSync(external)
  try {
    fs.symlinkSync(external, path.join(fixture.root, 'research_specs'), process.platform === 'win32' ? 'junction' : 'dir')
  } catch (error) {
    if (!['EPERM', 'EACCES'].includes(error.code)) throw error
    return t.skip('The test filesystem disallows symlinks or junctions')
  }

  const dirs = []
  t.mock.method(fs, 'watch', directory => {
    dirs.push(directory)
    return Object.assign(new EventEmitter(), { close() {} })
  })
  fixture.start({ pollMs: 40 })
  assert.match(fixture.errors.join('\n'), /symbolic link or junction/)
  fs.mkdirSync(path.join(external, 'EXP-01'))
  await sleep(130)
  assert.ok(dirs.includes(fixture.root))
  assert.ok(dirs.every(directory => directory === fixture.root))
  assert.deepEqual(fixture.notices, [])
})
