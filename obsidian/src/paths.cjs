'use strict'

const path=require('node:path')
const fs=require('node:fs')

function validatePath(value) {
 return typeof value==='string'&&path.isAbsolute(value)&&path.dirname(path.resolve(value))!==path.resolve(value)&&
  !(/^[\\/]{2}|(?:^|[\\/])\.\.(?:[\\/]|$)|[\x00-\x1f]/.test(value))&&
  (process.platform!=='win32'||(/^[a-z]:[\\/]/i.test(value)&&!value.slice(2).includes(':')))
}

// Check only the explicitly selected location. The snapshot reader independently
// verifies every file it opens and checks for changes while reading.
function inspectInput(value){
 const resolved=path.resolve(value)
 let current=path.parse(resolved).root
 let info
 for(const part of resolved.slice(current.length).split(path.sep).filter(Boolean)){
  current=path.join(current,part)
  info=fs.lstatSync(current,{throwIfNoEntry:false})
  if(!info)return null
  if(info.isSymbolicLink())throw Error('请使用真实目录，路径不能经过符号链接或目录联接')
 }
 return info
}

const DEFAULT_FOLDERS = Object.freeze({
  inboxDir: '01 收件与日志',
  projectsDir: '02 课题项目',
  litDir: '03 文献库',
  methodsDir: '04 方法与数据',
  systemDir: '90 系统与归档',
  heroBanner: '',
  dailyTemplate: '',
})

const ROOT_FIELDS = ['inboxDir', 'projectsDir', 'litDir', 'methodsDir', 'systemDir']
const HOME_NOTE = '00 科研工作台.md'
const PATH_LABELS = {
  inboxDir: '收件与日志目录',
  projectsDir: '课题项目目录',
  litDir: '文献库目录',
  methodsDir: '方法与数据目录',
  systemDir: '系统与归档目录',
  heroBanner: '工作台横幅',
  dailyTemplate: '日记模板',
}

const RESERVED_DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i
const PRIVATE_PART = /^(?:__MACOSX$|node_modules$|credentials(?:\.|$)|secrets(?:\.|$)|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.|$))|\.(?:key|pem|pfx|p12)$/i

function normalizeRelative(value, field) {
  const label = PATH_LABELS[field]
  if (typeof value !== 'string') throw new Error(label + '须为文本路径')
  const relative = value.trim().replaceAll('\\', '/')
  if (relative === '') return DEFAULT_FOLDERS[field]

  const parts = relative.split('/')
  const valid = parts.every(part => part !== '' &&
    !part.startsWith('.') &&
    !/[. ]$/.test(part) &&
    !/[:*?"<>|\u0000-\u001f\u007f]/.test(part) &&
    !RESERVED_DEVICE.test(part) &&
    !PRIVATE_PART.test(part))
  if (!valid) {
    throw new Error(label + '须使用库内相对路径，且不能包含空路径段、隐藏目录或系统保留名称')
  }
  return relative
}

function comparePath(value) {
  return value.normalize('NFC').toLowerCase()
}

function overlaps(first, second) {
  return first === second || first.startsWith(second + '/') || second.startsWith(first + '/')
}

function normalizeFolders(raw = {}) {
  if (raw === null) raw = {}
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('目录配置须为对象')
  const folders = { ...DEFAULT_FOLDERS }
  for (const field of Object.keys(folders)) {
    if (Object.hasOwn(raw, field) && raw[field] != null) {
      folders[field] = normalizeRelative(raw[field], field)
    }
  }

  const seen = new Map([[comparePath(HOME_NOTE), '工作台首页笔记']])
  for (const field of ROOT_FIELDS) {
    const key = comparePath(folders[field])
    for (const [other, label] of seen) {
      if (overlaps(key, other)) throw new Error(PATH_LABELS[field] + '与' + label + '的路径重叠')
    }
    seen.set(key, PATH_LABELS[field])
  }
  return folders
}

function resolvePaths(raw) {
  const folders = normalizeFolders(raw)
  const { inboxDir, projectsDir, litDir, methodsDir, systemDir } = folders
  const weeklyDir = inboxDir + '/周报'
  const meetingDir = inboxDir + '/会议'
  return {
    ...folders,
    homeNote: HOME_NOTE,
    inboxNote: inboxDir + '/快速收集.md',
    dailyDir: inboxDir + '/日志',
    weeklyDir,
    weeklyIndex: weeklyDir + '/每周回顾.md',
    meetingDir,
    meetingIndex: meetingDir + '/会议与汇报.md',
    advisorTaskDir: inboxDir + '/导师任务',
    grantsDir: projectsDir + '/基金与选题',
    expIndex: projectsDir + '/实验索引.md',
    msIndex: projectsDir + '/稿件进度.md',
    litCardsDir: litDir + '/卡片',
    readingQueue: litDir + '/阅读队列.md',
    zoteroEntry: litDir + '/Zotero 文献入口.md',
    methodsSubDir: methodsDir + '/方法',
    dataSubDir: methodsDir + '/数据',
    methodIndex: methodsDir + '/方法手册.md',
    dataIndex: methodsDir + '/数据目录.md',
    archiveHistory: systemDir + '/指南与规范/历史资料复核.md',
    dailyTemplate: folders.dailyTemplate || systemDir + '/模板/日记.md',
    heroBanner: folders.heroBanner || systemDir + '/素材/田野观测.svg',
  }
}

module.exports = { DEFAULT_FOLDERS, normalizeFolders, resolvePaths, validatePath, inspectInput }
