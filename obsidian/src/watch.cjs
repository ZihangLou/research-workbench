'use strict'

const fs = require('node:fs')
const path = require('node:path')

const LOG_MARKERS = new Set(['events', 'project.json', '.write.lock', '.research-spec-archive.lock'])
const PROJECT_MARKERS = new Set(['research_log', 'research_specs'])
const EXPERIMENT = /^[A-Za-z0-9][A-Za-z0-9_-]*$/
const VERSIONED_SPEC = /^spec\.v[1-9]\d*\.md$/
// Match the reader's discovery, including faulty JSON names that require a warning.
const LOG_EVENT = /\.json$/i
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i
const PRIVATE_NAME = /^(?:\.env(?:\.|$)|\.ssh$|\.git$|\.obsidian$|\.aws$|\.gnupg$|\.npmrc$|\.pypirc$|\.netrc$|_netrc$|credentials(?:\.|$)|secrets(?:\.|$)|id_(?:rsa|ed25519|ecdsa)(?:\.|$))|(?:\.pem|\.key|\.pfx|\.p12)$/i
const WATCH_LIMIT = 160
const ERROR_REPEAT_MS = 60_000

function localAbsolute(value, label) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /^[\\/]{2}/.test(value) ||
    value.includes('\0') || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(value)) {
    throw new Error(label + ' requires a local absolute path')
  }
  const resolved = path.resolve(value)
  if (process.platform === 'win32' &&
    (!/^[A-Z]:[\\/]/i.test(value) || resolved.slice(2).includes(':'))) {
    throw new Error(label + ' requires a local absolute path')
  }
  return resolved
}

function sourcePaths(root, files) {
  if (!Array.isArray(files)) throw new TypeError('Expected a list of project-relative source paths')
  return [...new Set(files.map(relative => {
    if (typeof relative !== 'string' || relative.split('/').some(part =>
      !part || /[\\:*?"<>|\u0000-\u001F]|[. ]$/.test(part) ||
      WINDOWS_DEVICE.test(part) || PRIVATE_NAME.test(part))) {
      throw new Error('Unsafe project-relative watch path')
    }
    const absolute = path.join(root, ...relative.split('/'))
    const check = path.relative(root, absolute)
    if (!check || path.isAbsolute(check) || check.split(path.sep)[0] === '..')
      throw new Error('Watch path escapes project')
    return absolute
  }))]
}

function identity(info) {
  return [info.dev, info.ino, info.birthtimeNs].join(':')
}

function fingerprint(info) {
  return info ? [identity(info), info.mode, info.size, info.mtimeNs, info.ctimeNs].join(':') : '-'
}

function makeInspector() {
  const cache = new Map()
  function inspect(absolute) {
    const previous = cache.get(absolute)
    if (previous) return previous
    let result = {}
    try {
      const parent = path.dirname(absolute)
      // Resolve one segment at a time so a symlink or junction in an ancestor
      // cannot redirect either a metadata read or a watch to another tree.
      if (parent !== absolute) {
        const ancestor = inspect(parent)
        if (ancestor.error) result = ancestor
        if (!ancestor.info?.isDirectory()) {
          cache.set(absolute, result)
          return result
        }
      }
      const info = fs.lstatSync(absolute, { bigint: true })
      result = info.isSymbolicLink()
        ? { error: 'A symbolic link or junction was refused in a watch path' }
        : { info }
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes(error.code))
        result = { error: 'Could not inspect a workbench source path (' + (error.code || 'I/O') + ')' }
    }
    cache.set(absolute, result)
    return result
  }
  return inspect
}

function collect(root, profilePath, sources, report) {
  const inspect = makeInspector()
  const folders = new Map()
  const stamps = new Map()
  const patterns = new Map()

  function infoAt(absolute) {
    const entry = inspect(absolute)
    if (entry.error) report(entry.error)
    return entry
  }
  function watchDirectory(directory, predicate) {
    const { info, error } = infoAt(directory)
    stamps.set(directory, error || (info?.isDirectory() ? identity(info) : fingerprint(info)))
    if (!info?.isDirectory()) return false
    let group = folders.get(directory)
    if (!group) {
      group = { identity: identity(info), predicates: new Set() }
      folders.set(directory, group)
    }
    group.predicates.add(predicate)
    return true
  }
  function stampSource(absolute) {
    const { info, error } = infoAt(absolute)
    stamps.set(absolute, error || fingerprint(info))
  }
  function namesIn(directory, expression) {
    const before = infoAt(directory).info
    if (!before?.isDirectory()) return []
    try {
      const children = fs.readdirSync(directory).filter(name => expression.test(name))
      const after = makeInspector()(directory).info
      // Discard the listing if the opened directory was replaced during enumeration.
      if (!after?.isDirectory() || identity(before) !== identity(after))
        throw new Error('Directory changed while checking workbench sources')
      return children
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes(error.code))
        report('Could not list an input directory for refresh')
      return []
    }
  }
  function watchSource(absolute, base) {
    stampSource(absolute)
    let child = absolute
    for (let parent = path.dirname(child); parent !== child; parent = path.dirname(child)) {
      const basename = path.basename(child)
      // Watch existing ancestor segments for replacement and directory creation.
      if (!patterns.has(parent)) patterns.set(parent, new Set())
      patterns.get(parent).add(basename)
      if (parent === base) break
      child = parent
    }
  }

  watchDirectory(root, name => PROJECT_MARKERS.has(name))
  const logDirectory = path.join(root, 'research_log')
  if (watchDirectory(logDirectory, name => LOG_MARKERS.has(name))) {
    for (const name of LOG_MARKERS)
      if (name !== 'events') stampSource(path.join(logDirectory, name))
    const eventsDirectory = path.join(logDirectory, 'events')
    if (watchDirectory(eventsDirectory, name => LOG_EVENT.test(name))) {
      for (const name of namesIn(eventsDirectory, LOG_EVENT)) stampSource(path.join(eventsDirectory, name))
    }
  }

  const specsDirectory = path.join(root, 'research_specs')
  if (watchDirectory(specsDirectory, name => EXPERIMENT.test(name))) {
    for (const name of namesIn(specsDirectory, EXPERIMENT)) {
      const experimentDirectory = path.join(specsDirectory, name)
      if (watchDirectory(experimentDirectory, file => VERSIONED_SPEC.test(file))) {
        for (const file of namesIn(experimentDirectory, VERSIONED_SPEC))
          stampSource(path.join(experimentDirectory, file))
      }
    }
  }

  const structural = new Set(stamps.keys())
  for (const source of sources) watchSource(source, root)
  if (profilePath) watchSource(profilePath, path.dirname(profilePath))
  for (const [folder, basenames] of patterns)
    watchDirectory(folder, name => basenames.has(name))

  return { folders, stamps, structural }
}

function changed(previous, current, updatingSources) {
  const oldStamps = previous.stamps
  const newStamps = current.stamps
  for (const [key, value] of oldStamps) {
    if (updatingSources && !newStamps.has(key) && !previous.structural.has(key)) continue
    if (newStamps.get(key) !== value) return true
  }
  if (updatingSources) return [...current.structural].some(key => !oldStamps.has(key))
  return oldStamps.size !== newStamps.size
}

function watchProject({
  root,
  profilePath = '',
  files = [],
  onChange,
  onError = () => {},
  debounceMs = 650,
  pollMs = 30_000
}) {
  const projectRoot = localAbsolute(root, 'Project')
  const profile = profilePath ? localAbsolute(profilePath, 'Profile') : ''
  if (profile && !/\.json$/i.test(profile)) throw new Error('Expected a local JSON profile')
  if (typeof onChange !== 'function' || typeof onError !== 'function')
    throw new TypeError('Expected refresh and error callbacks')
  if (!Number.isFinite(debounceMs) || debounceMs < 0 || debounceMs > 2_147_483_647 ||
    !Number.isFinite(pollMs) || pollMs < 1 || pollMs > 2_147_483_647)
    throw new TypeError('Invalid watch interval')

  let sources = sourcePaths(projectRoot, files)
  let known = { stamps: new Map(), structural: new Set() }
  const active = new Map()
  const recentErrors = new Map()
  let closed = false
  let flushTimer
  let pollTimer
  let changedWhileUpdatingSources = false
  const maxBurstMs = Math.max(2000, 3 * debounceMs)
  let firstSignal = 0

  function report(message) {
    if (closed) return
    const now = Date.now()
    const last = recentErrors.get(message)
    if (last !== undefined && now - last < ERROR_REPEAT_MS) return
    for (const [key, time] of recentErrors) {
      if (now - time >= ERROR_REPEAT_MS) recentErrors.delete(key)
    }
    recentErrors.set(message, now)
    try {
      Promise.resolve(onError(new Error(message))).catch(() => {})
    } catch { /* Error reporting must not stop subsequent refreshes. */ }
  }

  function notify(reason) {
    if (closed) return
    try {
      Promise.resolve(onChange(reason)).catch(() => report('Workbench refresh callback failed'))
    } catch {
      report('Workbench refresh callback failed')
    }
  }

  function remove(directory, entry) {
    active.delete(directory)
    entry.watcher.close()
  }

  function scan({ emit = true, existingOnly = false } = {}) {
    if (closed) return false
    const current = collect(projectRoot, profile, sources, report)
    const differs = emit && changed(known, current, existingOnly)
    const { folders, stamps, structural } = current
    known = { stamps, structural }
    if (closed) return false
    const targets = new Map([...folders].slice(0, WATCH_LIMIT))

    for (const [directory, entry] of active) {
      const wanted = targets.get(directory)
      if (!wanted || wanted.identity !== entry.identity) remove(directory, entry)
      else entry.predicates = wanted.predicates
    }
    for (const [directory, wanted] of targets) {
      if (active.has(directory)) continue
      const latest = makeInspector()(directory).info
      if (!latest?.isDirectory() || identity(latest) !== wanted.identity) continue
      try {
        const entry = { ...wanted }
        entry.watcher = fs.watch(directory, { persistent: false }, (_kind, filename) => {
          if (closed || active.get(directory) !== entry) return
          if (filename === null || filename === undefined || filename === '' ||
            [...entry.predicates].some(predicate => predicate(String(filename)))) {
            scheduleFilesystem()
          }
        })
        entry.watcher.on('error', error => {
          if (closed || active.get(directory) !== entry) return
          remove(directory, entry)
          // Windows can issue EPERM when a monitored directory is renamed or removed.
          if (!['ENOENT', 'ENOTDIR', 'EPERM'].includes(error.code))
            report('A directory watch failed (' + (error.code || 'I/O') + ')')
          scheduleFilesystem()
        })
        active.set(directory, entry)
        // If replaced between lstat and fs.watch, drop the raced native watch.
        const after = makeInspector()(directory).info
        if (!after?.isDirectory() || identity(after) !== wanted.identity) remove(directory, entry)
      } catch (error) {
        if (!['ENOENT', 'ENOTDIR'].includes(error.code))
          report('Native directory watching is unavailable (' + (error.code || 'I/O') + '), using periodic checks')
      }
    }
    return differs
  }

  function scheduleFilesystem() {
    if (closed) return
    const now = Date.now()
    if (!flushTimer) firstSignal = now
    else clearTimeout(flushTimer)
    const wait = Math.max(0, Math.min(debounceMs, maxBurstMs - (now - firstSignal)))
    flushTimer = setTimeout(() => {
      flushTimer = undefined
      const shouldRefresh = scan() || changedWhileUpdatingSources
      changedWhileUpdatingSources = false
      if (shouldRefresh) notify('filesystem')
    }, wait)
    flushTimer.unref?.()
  }

  scan({ emit: false })
  pollTimer = setInterval(() => {
    // Let the pending native debounce cover unfinished writes and coalesce notifications.
    if (flushTimer) return
    if (scan()) notify('poll')
  }, pollMs)
  pollTimer.unref?.()

  return {
    updateFiles(nextFiles) {
      if (closed) return
      sources = sourcePaths(projectRoot, nextFiles)
      if (!scan({ existingOnly: true })) return
      if (flushTimer) changedWhileUpdatingSources = true
      else notify('sources')
    },
    close() {
      if (closed) return
      closed = true
      clearTimeout(flushTimer)
      clearInterval(pollTimer)
      for (const [directory, entry] of active) remove(directory, entry)
      known.stamps.clear()
      known.structural.clear()
      recentErrors.clear()
    }
  }
}

module.exports = { watchProject }
