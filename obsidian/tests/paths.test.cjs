'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const { DEFAULT_FOLDERS, normalizeFolders, resolvePaths, validatePath, inspectInput } = require('../src/paths.cjs')

test('local data selection requires a directory below a local filesystem root', () => {
  const path=require('node:path')
  assert.equal(validatePath(__dirname),true)
  assert.equal(inspectInput(__dirname).isDirectory(),true)
  assert.equal(inspectInput(__filename).isFile(),true)
  assert.equal(inspectInput(path.join(__dirname,'absent-file.invalid')),null)
  for (const name of [path.parse(__dirname).root,'','relative','//remote/test','\\\\remote\\test',
    __dirname+path.sep+'..'+path.sep+'private',__dirname+'\0']) assert.equal(validatePath(name),false)
})

test('the default preset matches the established vault paths', () => {
  assert.deepEqual(resolvePaths(), {
    inboxDir: '01 收件与日志',
    projectsDir: '02 课题项目',
    litDir: '03 文献库',
    methodsDir: '04 方法与数据',
    systemDir: '90 系统与归档',
    homeNote: '00 科研工作台.md',
    inboxNote: '01 收件与日志/快速收集.md',
    dailyDir: '01 收件与日志/日志',
    weeklyDir: '01 收件与日志/周报',
    weeklyIndex: '01 收件与日志/周报/每周回顾.md',
    meetingDir: '01 收件与日志/会议',
    meetingIndex: '01 收件与日志/会议/会议与汇报.md',
    advisorTaskDir: '01 收件与日志/导师任务',
    grantsDir: '02 课题项目/基金与选题',
    expIndex: '02 课题项目/实验索引.md',
    msIndex: '02 课题项目/稿件进度.md',
    litCardsDir: '03 文献库/卡片',
    readingQueue: '03 文献库/阅读队列.md',
    zoteroEntry: '03 文献库/Zotero 文献入口.md',
    methodsSubDir: '04 方法与数据/方法',
    dataSubDir: '04 方法与数据/数据',
    methodIndex: '04 方法与数据/方法手册.md',
    dataIndex: '04 方法与数据/数据目录.md',
    archiveHistory: '90 系统与归档/指南与规范/历史资料复核.md',
    dailyTemplate: '90 系统与归档/模板/日记.md',
    heroBanner: '90 系统与归档/素材/田野观测.svg',
  })
})

test('custom folders derive every directory and index from the corresponding root', () => {
  const folders = {
    inboxDir: 'Research/Inbox',
    projectsDir: ' Research\\Projects ',
    litDir: 'Research/Literature',
    methodsDir: 'Research/Methods',
    systemDir: 'Research/System',
  }
  const paths = resolvePaths(folders)
  assert.deepEqual(normalizeFolders(normalizeFolders(folders)), normalizeFolders(folders))
  for (const key of ['inboxNote', 'dailyDir', 'weeklyDir', 'weeklyIndex', 'meetingDir', 'meetingIndex', 'advisorTaskDir']) {
    assert.ok(paths[key].startsWith('Research/Inbox/'), key)
  }
  for (const key of ['grantsDir', 'expIndex', 'msIndex']) {
    assert.ok(paths[key].startsWith('Research/Projects/'), key)
  }
  for (const key of ['litCardsDir', 'readingQueue', 'zoteroEntry']) {
    assert.ok(paths[key].startsWith('Research/Literature/'), key)
  }
  for (const key of ['methodsSubDir', 'dataSubDir', 'methodIndex', 'dataIndex']) {
    assert.ok(paths[key].startsWith('Research/Methods/'), key)
  }
  assert.equal(paths.archiveHistory, 'Research/System/指南与规范/历史资料复核.md')
  assert.equal(paths.heroBanner, 'Research/System/素材/田野观测.svg')
  assert.equal(paths.dailyTemplate, 'Research/System/模板/日记.md')
})

test('partial settings accept custom assets and blank settings reset to defaults', () => {
  const folders = {
    heroBanner: 'Assets/Sketch+Fall [2026].svg',
    dailyTemplate: 'Templates/Notebook.md',
    inboxDir: '',
  }
  const normalized = normalizeFolders(folders)
  const paths = resolvePaths(folders)
  assert.equal(normalized.inboxDir, DEFAULT_FOLDERS.inboxDir)
  assert.equal(paths.heroBanner, folders.heroBanner)
  assert.equal(paths.dailyTemplate, folders.dailyTemplate)
  assert.deepEqual(normalizeFolders(null), DEFAULT_FOLDERS)
  assert.deepEqual(normalizeFolders({ systemDir: ' ', dailyTemplate: null, unrecognized: 'ignored' }), DEFAULT_FOLDERS)
})

test('invalid path values are rejected in folder roots and in asset overrides', () => {
  const unsafe = [
    '../outside', 'Team/../Research', './Research', '/tmp/Research',
    'C:/Research', 'C:Research', '\\\\server\\share', 'https://example.com/foo',
    '.obsidian/plugins', 'a/.git/config', 'a/secrets/file', 'a/ID_ED25519',
    'a/Cert.PEM', 'CON/children', 'a/LPT¹.md', 'a/CONOUT$', 'a/NUL',
    'a//b', 'a/b/', 'a/b./c', 'a/b /c', 'a/b\u0000c', 'a/b\nc', 'a/b<.md',
  ]
  for (const value of unsafe) {
    assert.throws(() => normalizeFolders({ projectsDir: value }), /课题项目目录/, value)
    assert.throws(() => resolvePaths({ heroBanner: value }), /工作台横幅/, value)
  }
  assert.throws(() => normalizeFolders({ methodsDir: 7 }), /方法与数据目录须为文本路径/)
  assert.throws(() => normalizeFolders([]), /目录配置须为对象/)
})

test('root directory aliases and nested conflicts are detected while common parents are allowed', () => {
  assert.throws(() => normalizeFolders({ projectsDir: 'Team/Research', litDir: 'TEAM/research/Sub' }), /路径重叠/)
  assert.throws(() => normalizeFolders({ inboxDir: 'Shared/Inbox', projectsDir: 'Shared' }), /路径重叠/)
  assert.throws(() => normalizeFolders({ inboxDir: 'Café', projectsDir: 'Cafe\u0301' }), /路径重叠/)
  assert.throws(() => normalizeFolders({ projectsDir: DEFAULT_FOLDERS.litDir }), /路径重叠/)
  assert.throws(() => normalizeFolders({ projectsDir: '00 科研工作台.md/Projects' }), /工作台首页笔记/)
  assert.doesNotThrow(() => normalizeFolders({ projectsDir: 'Shared/Project', litDir: 'Shared/Projects' }))
})
