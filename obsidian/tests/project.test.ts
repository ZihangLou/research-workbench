import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { buildSnapshot } from '../shared/core/project.ts'

type Reader = Parameters<typeof buildSnapshot>[0]

function fakeReader(files: Record<string, string>): Reader {
  const directories = new Set<string>()
  for (const path of Object.keys(files)) {
    const parts = path.split('/')
    for (let i = 1; i < parts.length; i++) {
      directories.add(parts.slice(0, i).join('/'))
    }
  }
  function read(path: string) {
    assert.ok(Object.hasOwn(files, path), 'Unexpected read: ' + path)
    return files[path]
  }
  return {
    root: '/fixture',
    clean: value => value.replaceAll('/fixture/', '[project]/'),
    isDirectory: path => directories.has(path),
    exists: path => Object.hasOwn(files, path) || directories.has(path),
    list: path => {
      const prefix = path ? path + '/' : ''
      const entries = Object.keys(files)
        .filter(file => file.startsWith(prefix))
        .map(file => file.slice(prefix.length).split('/')[0])
      return [...new Set(entries)].sort()
    },
    text: read,
    bytes: path => Buffer.from(read(path), 'utf8'),
    sha: path => createHash('sha256').update(read(path), 'utf8').digest('hex'),
    verify: () => Object.keys(files).length,
  }
}

function event(id: string, fields: Record<string, unknown> = {}) {
  return {
    id,
    timestamp: '2027-01-01T00:00:00Z',
    title: '事件字段',
    summary: '摘要字段',
    type: 'note',
    status: 'reported',
    ...fields,
  }
}

function project(
  events: ReturnType<typeof event>[] = [],
  extra: Record<string, string> = {},
  meta: Record<string, unknown> = {},
) {
  const entries = Object.fromEntries(events.map(item => [
    'research_log/events/' + item.id + '.json',
    JSON.stringify(item),
  ]))
  return fakeReader({
    'research_log/project.json': JSON.stringify({
      schema_version: 1,
      project: '元数据名称',
      ...meta,
    }),
    ...entries,
    ...extra,
  })
}

test('a new project works without a profile and preserves native experiment IDs', () => {
  const data = buildSnapshot(project([
    event('one', { title: 'EXP-741z · 支线', context: { project_id: 'project-id' } }),
    event('two', { title: '任意题名', exp_id: 'TRIAL_205_B' }),
    event('three', { title: '检查 EXP-111 的统计口径' }),
    event('four', { title: 'EXP-12: 按 context 归集', context: { exp_id: 'Trial-007a' } }),
  ]))
  assert.equal(data.project, '元数据名称')
  assert.equal(data.projectId, 'project-id')
  assert.equal(data.stats.grouped, 3)
  assert.equal(data.stats.experiments, 3)
  assert.equal(data.stats.charts, 0)
  assert.equal(data.labels['EXP-741z'], '支线')
  assert.equal(data.rows.find(row => row.id === 'three')?.exp, '')
  assert.deepEqual(Object.keys(data.labels).sort(), ['EXP-741z', 'TRIAL_205_B', 'Trial-007a'])
  assert.deepEqual(data.warnings, [])
})

test('journal timestamps from Python support space separators and minute precision', () => {
  const data=buildSnapshot(project([
    event('a',{timestamp:'2026-01-01 00:00:00+00:00'}),
    event('b',{timestamp:'2026-01-01T08:00+0800'}),
    event('c',{timestamp:'2026-01-01 00:00:00,123456+00'}),
  ]))
  assert.deepEqual(data.rows.map(r=>r.id),['c','b','a'])
  assert.equal(data.rows[1].stamp,data.rows[2].stamp)
  assert.equal(data.rows[0].clock,'08:00')
})

test('timestamps sort by UTC with sub-millisecond precision and span a Beijing year boundary', () => {
  const data = buildSnapshot(project([
    event('d', { timestamp: '2027-01-01T03:00:00.000000001+11:00' }),
    event('a', { timestamp: '2026-12-31T16:00:00.000000002Z' }),
    event('z', { timestamp: '2026-12-31T16:59:59.999999999+09:00' }),
    event('c', { timestamp: '2026-12-31T15:59:59.999999999Z' }),
  ]))
  assert.deepEqual(data.rows.map(row => row.id), ['a', 'd', 'c', 'z'])
  assert.equal(data.rows[0].stamp, '2026-12-31T16:00:00.000000002Z')
  assert.equal(data.rows[1].stamp, '2026-12-31T16:00:00.000000001Z')
  assert.deepEqual(data.rows.map(row => row.date), ['2027.01.01', '2027.01.01', '2026.12.31', '2026.12.31'])
  assert.deepEqual(data.rows.map(row => row.clock), ['00:00', '00:00', '23:59', '15:59'])
})

test('metadata supports an empty log while an empty directory is rejected', () => {
  const data = buildSnapshot(project())
  assert.equal(data.project, '元数据名称')
  assert.equal(data.stats.events, 0)
  assert.equal(data.stats.experiments, 0)
  assert.deepEqual(data.rows, [])
  assert.throws(() => buildSnapshot(fakeReader({})), /No readable/)
})

test('discovered legacy documents keep their scope and checksums', () => {
  const reader = project([], {
    'exp741z_legacy/check_protocol.md': '# 协议标题\n\n正文字段',
    'exp741z_legacy/PLAN.md': '# 计划标题\n\n正文字段',
    'exp741z_legacy/README.md': '# 本地说明',
    'outputs/protocol.md': '# 输出说明',
    'exp741z_legacy/scratch/protocol.md': '# 草稿',
  })
  const data = buildSnapshot(reader)
  assert.equal(data.stats.legacy, 2)
  assert.equal(data.stats.specs, 0)
  assert.equal(data.stats.frozen, 0)
  assert.equal(data.stats.pass, 0)
  assert.equal(data.stats.experiments, 1)
  assert.deepEqual(data.docs.map(doc => [doc.exp, doc.kind, doc.formal]), [
    ['EXP-741z', '阶段计划', false],
    ['EXP-741z', '历史协议', false],
  ])
  const protocol = data.docs.find(doc => doc.kind === '历史协议')
  assert.equal(protocol?.title, '协议标题')
  assert.equal(protocol?.sha, reader.sha('exp741z_legacy/check_protocol.md'))
})

test('an explicit correction chain preserves originals and resolves to the leaf', () => {
  const task = { key: 'prepare', state: 'open' }
  const data = buildSnapshot(project([
    event('original', { exp_id: 'RUN-8', type: 'task', task }),
    event('amendment', {
      exp_id: 'RUN-8', type: 'correction', corrects: 'original',
      timestamp: '2027-01-01T01:00:00Z', task: { ...task, state: 'blocked' },
    }),
    event('correction', {
      exp_id: 'RUN-8', type: 'correction', corrects: 'amendment',
      timestamp: '2027-01-01T02:00:00Z', task: { ...task, state: 'done' },
    }),
  ]))
  assert.deepEqual(data.rows.map(row => [row.id, row.excluded, row.task?.state]), [
    ['correction', false, 'done'],
    ['amendment', true, 'blocked'],
    ['original', true, 'open'],
  ])
  assert.deepEqual(data.links, [
    { from: 'correction', to: 'amendment', formal: true },
    { from: 'amendment', to: 'original', formal: true },
  ])
  assert.deepEqual(data.currentTasks, ['correction'])
  assert.equal(data.stats.corrections, 2)
})

test('a dangling correction or a correction cycle cannot yield a snapshot', () => {
  for (const fields of [{ corrects: 'missing' }, {}]) {
    assert.throws(() => buildSnapshot(project([
      event('one', { type: 'correction', ...fields }),
    ])), /Missing correction target/)
  }
  assert.throws(() => buildSnapshot(project([
    event('one', { type: 'correction', corrects: 'two' }),
    event('two', { type: 'correction', corrects: 'one' }),
  ])), /Circular correction/)
})

test('correction forks and their successors remain visible without becoming effective', () => {
  const task = { key: 'collect', state: 'open' }
  const data = buildSnapshot(project([
    event('original', { type: 'task', task, exp_id: 'RUN-8' }),
    event('left', { type: 'correction', corrects: 'original', task, exp_id: 'RUN-8' }),
    event('right', { type: 'correction', corrects: 'original', task, exp_id: 'RUN-8' }),
    event('leaf', { type: 'correction', corrects: 'left', task, exp_id: 'RUN-8' }),
  ]))
  assert.equal(data.rows.length, 4)
  assert.ok(data.rows.every(row => row.excluded))
  assert.equal(data.stats.corrections, 3)
  assert.deepEqual(data.currentTasks, [])
  assert.match(data.warnings.join('\n'), /original/)
})

test('task keys recur across different experiments and each keeps its latest state', () => {
  const first = { key: 'collect', state: 'open' }
  const data = buildSnapshot(project([
    event('north-open', { exp_id: 'RUN-A', type: 'task', task: first }),
    event('south-open', { exp_id: 'RUN-B', type: 'task', task: first }),
    event('north-blocked', {
      exp_id: 'RUN-A', type: 'task', task: { ...first, state: 'blocked' },
      timestamp: '2027-01-01T01:00:00Z',
    }),
  ]))
  assert.deepEqual(data.currentTasks, ['north-blocked', 'south-open'])
  assert.equal(data.rows.find(row => row.id === 'north-blocked')?.task?.state, 'blocked')
  assert.equal(data.stats.tasks, 2)
})

test('a correction without a task prevents fallback to an earlier state', () => {
  const first = { key: 'collect', state: 'open' }
  const data = buildSnapshot(project([
    event('older', { exp_id: 'RUN-A', type: 'task', task: first }),
    event('original', {
      exp_id: 'RUN-A', type: 'task', task: { ...first, state: 'blocked' },
      timestamp: '2027-01-01T01:00:00Z',
    }),
    event('correction', {
      exp_id: 'RUN-A', type: 'correction', corrects: 'original',
      timestamp: '2027-01-01T02:00:00Z',
    }),
  ]))
  assert.deepEqual(data.currentTasks, [])
  assert.match(data.warnings.join('\n'), /correction/)
})

test('a forked task correction prevents fallback to an earlier state', () => {
  const first = { key: 'collect', state: 'open' }
  const data = buildSnapshot(project([
    event('older', { exp_id: 'RUN-A', type: 'task', task: first }),
    event('original', {
      exp_id: 'RUN-A', type: 'task', task: { ...first, state: 'blocked' },
      timestamp: '2027-01-01T01:00:00Z',
    }),
    event('left', {
      exp_id: 'RUN-A', type: 'correction', corrects: 'original',
      timestamp: '2027-01-01T02:00:00Z',
    }),
    event('right', {
      exp_id: 'RUN-A', type: 'correction', corrects: 'original',
      task: { ...first, state: 'done' }, timestamp: '2027-01-01T03:00:00Z',
    }),
    event('other', { exp_id: 'RUN-B', type: 'task', task: first }),
  ]))
  assert.deepEqual(data.currentTasks, ['other'])
  assert.match(data.warnings.join('\n'), /original/)
})

test('a prose reference does not replace the earlier event or its task', () => {
  const data = buildSnapshot(project([
    event('old-record', { exp_id: 'RUN-A', task: { key: 'collect', state: 'blocked' } }),
    event('report', {
      exp_id: 'RUN-A', type: 'result', summary: '新结果取代「old-record」中的描述。',
      timestamp: '2027-01-01T01:00:00Z',
    }),
  ]))
  assert.deepEqual(data.links, [{ from: 'report', to: 'old-record', formal: false }])
  assert.ok(data.rows.every(row => !row.excluded))
  assert.deepEqual(data.currentTasks, ['old-record'])
  assert.equal(data.stats.corrections, 0)
  assert.equal(data.stats.mentions, 1)
})

test('conflicting native identifiers stop the build', () => {
  assert.throws(() => buildSnapshot(
    project([event('one', { context: { project_id: 'id-b' } })], {}, { project_id: 'id-a' }),
  ), /Multiple project IDs/)
  assert.throws(() => buildSnapshot(
    project([], {}, { project_id: 'id-a' }), { projectId: 'id-b' },
  ), /mismatched profile/)
  assert.throws(() => buildSnapshot(
    project([event('one', { exp_id: 'RUN-A', context: { exp_id: 'RUN-B' } })]),
  ), /Conflicting experiment IDs/)
})

test('the exported field allowlist strips raw metadata and applies explicit text redactions', () => {
  const data = buildSnapshot(project([
    event('one', {
      title: 'SENSITIVE_TOKEN 的摘要',
      secret: 'UNKNOWN_TOP',
      context: { limits: 'SENSITIVE_TOKEN 的范围', secret: 'UNKNOWN_CONTEXT' },
      task: { key: 'collect', state: 'open', secret: 'UNKNOWN_TASK' },
      evidence: [{
        locator: '/fixture/evidence.json',
        detail: 'SENSITIVE_TOKEN',
        sha256: 'a'.repeat(64),
        secret: 'UNKNOWN_EVIDENCE',
      }],
    }),
  ]), { redactions: ['SENSITIVE_TOKEN'] })
  assert.doesNotMatch(JSON.stringify(data), /SENSITIVE_TOKEN|UNKNOWN_|\/fixture\//)
  assert.equal(data.rows[0].context.limits, '[已隐藏] 的范围')
  assert.equal(data.rows[0].evidence[0].locator, '[project]/evidence.json')
  assert.equal(data.rows[0].evidence[0].sha256, 'a'.repeat(64))
  assert.equal(data.stats.evidence, 1)
})

test('malformed records fail instead of silently giving a partial log', () => {
  const path = 'research_log/events/other.json'
  assert.throws(() => buildSnapshot(project([event('one')], { [path]: '{' })), SyntaxError)
  assert.throws(() => buildSnapshot(project([], { [path]: JSON.stringify(event('one')) })), /event ID/)
  assert.throws(() => buildSnapshot(project([], {}, { schema_version: 999 })), /Unsupported research_log schema/)
  for (const fields of [
    { type: 'invented' },
    { status: 'invented' },
    { title: '' },
    { evidence: {} },
    { task: { key: 'collect' } },
  ]) {
    assert.throws(() => buildSnapshot(project([event('one', fields)])), /Invalid event fields/)
  }
  for (const timestamp of ['2027-01-01T00:00:00', '2027-02-29T00:00:00Z', '2027-01-01T24:00:00Z']) {
    assert.throws(() => buildSnapshot(project([event('one', { timestamp })])), /Invalid event time/)
  }
  assert.throws(() => buildSnapshot(project([event('one', { evidence: [{ detail: 'missing' }] })])), /Missing evidence locator/)
})

test('the same native suffix can be hyphenated or not, but separate IDs must not be merged',()=>{
  const files={'exp712z_legacy/protocol.md':'# Historical'}
  const item=event('a',{title:'EXP712z · title'})
  const clean=buildSnapshot(project([item],files))
  assert.equal(clean.stats.experiments,1)
  assert.equal(clean.docs[0].exp,'EXP712z')
  const mixed=buildSnapshot(project([item,event('b',{title:'EXP-712z · other'})],files))
  assert.equal(mixed.stats.experiments,2)
  assert.equal(mixed.docs.length,0)
  assert.match(mixed.warnings.join(),/多个原生编号/)
})
test('unique identity works for a specification-only archive',()=>{
  const data=buildSnapshot(fakeReader({'research_specs/P-77/spec.v8.md':[
   '---','schema_version: 4','tier: Standard','project_id: spec-only','exp_id: P-77',
   'revision: 8','spec_status: candidate','research_mode: exploratory','---','# Spec'
  ].join('\n')}))
  assert.equal(data.projectId,'spec-only')
  assert.equal(data.stats.specs,1)
  assert.equal(data.stats.events,0)
  assert.equal(data.stats.pass,0)
})


