import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { createReader } from '../shared/core/reader.ts'

function fixture(t: TestContext) {
  const testParent = dirname(import.meta.filename)
  const temp = mkdtempSync(join(testParent, 'reader-fixture-'))
  t.after(() => {
    assert.equal(dirname(temp), testParent)
    assert.match(basename(temp), /^reader-fixture-/)
    rmSync(temp, { recursive: true, force: true })
  })
  const root = join(temp, 'project')
  mkdirSync(join(root, 'research_log'), { recursive: true })
  return { temp, root, log: join(root, 'research_log') }
}

test('reads the original bytes, strips a UTF-8 BOM from text and checks a single input once', t => {
  const { root, log } = fixture(t)
  const raw = Buffer.from('\uFEFF{"title":"测试"}', 'utf8')
  writeFileSync(join(log, 'project.json'), raw)
  const io = createReader(root)
  assert.deepEqual(io.list(''), ['research_log'])
  assert.deepEqual(io.list('research_log'), ['project.json'])
  assert.deepEqual(io.list('absent/folder'), [])
  assert.equal(io.exists('research_log/project.json'), true)
  assert.equal(io.exists('absent/folder.json'), false)
  assert.equal(io.text('research_log/project.json'), '{"title":"测试"}')
  assert.equal(io.sha('research_log/project.json'), createHash('sha256').update(raw).digest('hex'))
  io.bytes('research_log/project.json').fill(0)
  assert.deepEqual(io.bytes('research_log/project.json'), raw)
  assert.equal(io.verify(), 1)
})

test('blocks traversal, absolute paths, UNC, alternate data streams, settings and credentials', t => {
  const { root } = fixture(t)
  const io = createReader(root)
  for (const path of [
    '../outside', 'safe/../outside', 'safe/./x', 'safe//x', 'safe/x/', '/etc/hosts',
    'C:\\external\\settings', '\\\\server\\share\\secret',
    'C:/external/settings', 'safe/notes:secret', 'safe/AUX.md', 'safe/name. ',
    'safe\\notes', '.env', 'config/.obsidian/appearance.json', '.ssh/id_rsa',
    'secrets.json', 'access.key',
  ]) {
    assert.throws(() => io.exists(path), /Unsafe project-relative path/, path)
  }
  assert.throws(() => createReader('//server/share/project'), /Invalid project root/)
})

test('blocks link and junction traversal in file paths and in the selected root', t => {
  const { temp, root } = fixture(t)
  const outside = join(temp, 'outside')
  const insideLink = join(root, 'jump')
  mkdirSync(outside)
  writeFileSync(join(outside, 'data.txt'), 'test')
  try {
    symlinkSync(outside, insideLink, process.platform === 'win32' ? 'junction' : 'dir')
  } catch (error) {
    if (!['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    t.skip('Current filesystem permissions prohibit creating a link fixture')
    return
  }
  const io = createReader(root)
  assert.throws(() => io.list('jump'), /Symbolic links and junctions/)
  assert.throws(() => io.text('jump/data.txt'), /Symbolic links and junctions/)
  assert.throws(() => createReader(insideLink), /Symbolic links and junctions/)
})

test('detects changed bytes, directory entries, new inputs and write locks', t => {
  const { root, log } = fixture(t)
  const source = join(log, 'item.txt')
  writeFileSync(source, 'same size, old')
  const initial = createReader(root)
  initial.bytes('research_log/item.txt')
  writeFileSync(source, 'same size, new')
  assert.throws(() => initial.verify(), /Project file changed/)

  const directorySnapshot = createReader(root)
  directorySnapshot.list('research_log')
  writeFileSync(join(log, 'second.txt'), 'test')
  assert.throws(() => directorySnapshot.verify(), /Project directory changed/)

  const missingDirectory = createReader(root)
  assert.deepEqual(missingDirectory.list('empty'), [])
  mkdirSync(join(root, 'empty'))
  assert.throws(() => missingDirectory.verify(), /Project directory changed/)

  const absentProbe = createReader(root)
  assert.equal(absentProbe.exists('research_log/third.txt'), false)
  writeFileSync(join(log, 'third.txt'), 'test')
  assert.throws(() => absentProbe.verify(), /Project input appeared or disappeared/)

  const unlocked = createReader(root)
  writeFileSync(join(log, '.write.lock'), '')
  assert.throws(() => unlocked.verify(), /Project is locked for writing/)
  assert.throws(() => createReader(root), /Project is locked for writing/)
})

test('rejects oversized inputs before allocating their content', t => {
  const { root, log } = fixture(t)
  const source = join(log, 'oversized.txt')
  writeFileSync(source, '')
  truncateSync(source, 16 * 1024 * 1024 + 1)
  assert.throws(() => createReader(root).bytes('research_log/oversized.txt'), /exceeds byte limit/)
})

test('retains native project paths relative to the root and masks common external values', t => {
  const { root } = fixture(t)
  const io = createReader(root)
  assert.equal(io.clean(join(root, 'notes.csv')), 'notes.csv')
  assert.equal(io.clean(root.replaceAll('\\', '/') + '/notes.csv'), 'notes.csv')
  assert.equal(io.clean('results/tables/results.csv'), 'results/tables/results.csv')
  const privateValues = [
    'person@example.org', 'https://example.org/key', '10.11.12.13',
    'M:\\outside\\person\\filename.csv', '/home/person/filename.csv',
    '\\\\nas\\private\\person', 'abcdef1234567890',
  ]
  const input = privateValues.slice(0, -1).join('\n') + '\nAPI_KEY=' + privateValues.at(-1)
  const safe = io.clean(input)
  for (const value of privateValues) assert.ok(!safe.includes(value), value)
  assert.equal(io.clean('AWS_SECRET_ACCESS_KEY=val12345'), 'AWS_SECRET_ACCESS_KEY=[已遮盖]')
  assert.equal(io.clean('密码：临时口令值'), '密码：[已遮盖]')
  assert.equal(io.clean('查看 "\\\\nas\\shared drive\\private folder"。'), '查看 "[外部路径]"。')
})

