'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const experimentId = 'TEST_7b'
const legacyId = 'EXP-712z'
const projectId = 'test-fixture'

function writeEvent(root, id, fields = {}) {
  const file = path.join(root, 'research_log/events', id + '.json')
  fs.writeFileSync(file, JSON.stringify({
    id,
    type: 'note',
    status: 'reported',
    timestamp: '2030-01-03T09:35:00+08:00',
    title: id,
    summary: 'Log event fixture.',
    context: { exp_id: experimentId },
    ...fields,
  }), 'utf8')
  return file
}

function specText(revision, status, heading = 'Spec fixture') {
  return [
    '---',
    'schema_version: 3',
    'project_id: ' + projectId,
    'exp_id: ' + experimentId,
    'revision: ' + revision,
    'spec_status: ' + status,
    'research_mode: confirmatory',
    '---',
    '# ' + heading,
    '',
  ].join('\n')
}

function makeSnapshotFixture(t) {
  const root = fs.mkdtempSync(path.join(__dirname, 'snapshot-fixture-'))
  t.after(() => {
    assert.equal(path.dirname(root), __dirname)
    assert.match(path.basename(root), /^snapshot-fixture-/)
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  })

  const events = path.join(root, 'research_log/events')
  const specs = path.join(root, 'research_specs', experimentId)
  const legacy = path.join(root, 'exp712z_legacy')
  for (const directory of [events, specs, legacy]) fs.mkdirSync(directory, { recursive: true })
  fs.writeFileSync(path.join(root, 'research_log/project.json'), JSON.stringify({
    schema_version: 1,
    project: projectId,
    project_id: projectId,
  }), 'utf8')
  fs.writeFileSync(path.join(legacy, 'protocol.md'), '# Legacy Markdown fixture\n', 'utf8')
  fs.writeFileSync(path.join(specs, 'spec.v3.md'), specText(3, 'draft'), 'utf8')
  fs.writeFileSync(path.join(specs, 'spec.v4.md'), specText(4, 'candidate'), 'utf8')

  const timestamp = '2030-01-02T09:35:00+08:00'
  writeEvent(root, 'original', { context: { exp_id: legacyId }, timestamp })
  writeEvent(root, 'correction', { type: 'correction', corrects: 'original', context: { exp_id: legacyId }, timestamp })
  writeEvent(root, 'grouped', { timestamp })
  writeEvent(root, 'ungrouped', { context: {}, timestamp })
  return root
}

module.exports = { experimentId, makeSnapshotFixture, specText, writeEvent }
