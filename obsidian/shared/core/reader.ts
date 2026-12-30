import { createHash } from 'node:crypto'
import {
  closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync,
  type BigIntStats,
} from 'node:fs'
import { isAbsolute, join, parse, resolve, sep } from 'node:path'

const MAX_FILE_BYTES = 16 * 1024 * 1024
const MAX_TOTAL_BYTES = 128 * 1024 * 1024
const WRITE_LOCKS = ['research_log/.write.lock', 'research_log/.research-spec-archive.lock']
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i
const PRIVATE_NAME = /^(?:\.env(?:\.|$)|\.ssh$|\.git$|\.obsidian$|\.aws$|\.gnupg$|\.npmrc$|\.pypirc$|\.netrc$|_netrc$|credentials(?:\.|$)|secrets(?:\.|$)|id_(?:rsa|ed25519|ecdsa)(?:\.|$))|(?:\.pem|\.key|\.pfx|\.p12)$/i

function parts(rel: string): string[] {
  if (rel === '') return []
  const segments = rel.split('/')
  for (const part of segments) {
    if (!part || part === '.' || part === '..' || /[\\:*?"<>|\u0000-\u001F]|[. ]$/.test(part)
        || WINDOWS_DEVICE.test(part) || PRIVATE_NAME.test(part)) {
      throw new Error('Unsafe project-relative path')
    }
  }
  return segments
}

function stat(path: string): BigIntStats | undefined {
  let result: BigIntStats
  try {
    result = lstatSync(path, { bigint: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new Error('Cannot inspect project input')
  }
  if (result.isSymbolicLink()) throw new Error('Symbolic links and junctions are prohibited')
  return result
}

function fingerprint(s: BigIntStats): string {
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join('/')
}

function digest(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function makeCleaner(root: string) {
  const rootPattern = new RegExp(
    '(^|[^\\w/\\\\])' + root.split(/[\\/]/).map(escapeRegex).join('[\\\\/]') + '(?:[\\\\/]|(?=$|[\\s"\']))',
    process.platform === 'win32' ? 'gi' : 'g',
  )
  return (value: string): string => {
    return value
      .replace(/\b(?:https?|ftp|sftp|ssh|file|s3|obsidian):\/\/[^\s<>"'|）】。，；、]+/gi, '[URL]')
      .replace(rootPattern, '$1')
      .replace(/(["'])(?:[a-z]:[\\/]|[\\/]{2}|\/)[^"'|\r\n]+\1/gi, '$1[外部路径]$1')
      .replace(/(?:\\\\|\/\/)[^\s<>"'|,;，；、）】。]+/g, '[外部路径]')
      .replace(/\b[A-Z]:[\\/](?:"[^"]*"|[^\s<>"'|,;，；、）】。]+(?: [^\s/\\<>"'|,;，；、）】。]+)*)(?=$|[\s"',;，；、）】。])/gi, '[外部路径]')
      .replace(/(^|[\s("'=：:])\/(?:[^/\s<>"'|,;，；、）】。]+\/)+[^\s<>"'|,;，；、）】。]*/g, '$1[外部路径]')
      .replace(/\b[A-Z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[A-Z0-9.-]+\b/gi, '[账户]')
      .replace(/((?:\b(?:[a-z0-9]+_)*(?:api[_ -]?key|access[_ -]?key(?:_id)?|client[_ -]?secret|token|password|passwd|authorization|secret|user[_ -]?name|account)\b|账户|密码|令牌)\s*["']?\s*[:=：]\s*)(?:bearer\s+)?(?:"[^"]*"|'[^']*'|[^\s<>"'|,;，；、）】。]+)/gi, '$1[已遮盖]')
      .replace(/\b(?:bearer\s+[a-z0-9._~+/=-]{8,}|(?:sk-|ghp_|github_pat_|xox[baprs]-)[a-z0-9_-]{12,}|AKIA[A-Z0-9]{16})\b/gi, '[凭据]')
      .replace(/(^|[^\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g, '$1[地址]')
  }
}

type FileRecord = { bytes: Buffer; checksum: string; stamp: string }

export function createReader(inputRoot: string) {
  if (!inputRoot || /^[\\/]{2}/.test(inputRoot)
      || (process.platform === 'win32' && /^[a-z]:(?![\\/])/i.test(inputRoot))) {
    throw new Error('Invalid project root')
  }
  const root = resolve(inputRoot)
  if (!isAbsolute(root) || /^[\\/]{2}/.test(root)) throw new Error('Invalid project root')

  const anchor = parse(root).root
  const rootParts = root.slice(anchor.length).split(sep).filter(Boolean)
  const files = new Map<string, FileRecord>()
  const directories = new Map<string, { entries: string[]; present: boolean }>()
  const probes = new Map<string, boolean>()
  const clean = makeCleaner(root)
  let total = 0

  function inspect(rel: string) {
    const relativeParts = parts(rel)
    let path = anchor
    let current = stat(path)
    for (const part of [...rootParts, ...relativeParts]) {
      if (!current?.isDirectory()) return { path, info: undefined }
      path = join(path, part)
      current = stat(path)
    }
    return { path, info: current }
  }

  function listFresh(rel: string) {
    const { path, info } = inspect(rel)
    if (!info) return { entries: [], present: false }
    if (!info.isDirectory()) throw new Error('Expected a project directory')
    try {
      const entries = readdirSync(path).sort()
      const after = inspect(rel).info
      if (!after?.isDirectory() || fingerprint(after) !== fingerprint(info)) throw new Error()
      return { entries, present: true }
    } catch {
      throw new Error('Cannot read project directory safely')
    }
  }

  function readFresh(rel: string, remaining: number): FileRecord {
    const { path, info } = inspect(rel)
    if (!info?.isFile()) throw new Error('Expected a regular project file')
    if (info.size > MAX_FILE_BYTES || info.size > remaining) throw new Error('Project input exceeds byte limit')
    const initial = fingerprint(info)
    let fd: number | undefined
    try {
      const noFollow = process.platform !== 'win32' ? constants.O_NOFOLLOW : 0
      fd = openSync(path, constants.O_RDONLY | noFollow)
      if (fingerprint(fstatSync(fd, { bigint: true })) !== initial) throw new Error()
      const bytes = Buffer.alloc(Number(info.size))
      let offset = 0
      while (offset < bytes.length) {
        const count = readSync(fd, bytes, offset, bytes.length - offset, offset)
        if (count === 0) throw new Error()
        offset += count
      }
      const after = inspect(rel).info
      if (!after?.isFile() || fingerprint(after) !== initial
          || fingerprint(fstatSync(fd, { bigint: true })) !== initial) throw new Error()
      return { bytes, checksum: digest(bytes), stamp: initial }
    } catch {
      throw new Error('Cannot read a stable project file')
    } finally {
      if (fd !== undefined) closeSync(fd)
    }
  }

  function checkLocks() {
    for (const rel of WRITE_LOCKS) {
      if (inspect(rel).info) throw new Error('Project is locked for writing')
    }
  }

  function record(rel: string) {
    const cached = files.get(rel)
    if (cached) return cached
    const result = readFresh(rel, MAX_TOTAL_BYTES - total)
    total += result.bytes.length
    files.set(rel, result)
    return result
  }

  if (!inspect('').info?.isDirectory()) throw new Error('Project root is unavailable')
  checkLocks()

  return {
    root,
    clean,
    isDirectory(rel: string) {
      return !!inspect(rel).info?.isDirectory()
    },
    list(rel: string): string[] {
      if (!directories.has(rel)) directories.set(rel, listFresh(rel))
      return [...directories.get(rel)!.entries]
    },
    exists(rel: string): boolean {
      if (!probes.has(rel)) probes.set(rel, Boolean(inspect(rel).info))
      return probes.get(rel)!
    },
    bytes(rel: string): Buffer {
      return Buffer.from(record(rel).bytes)
    },
    text(rel: string): string {
      return record(rel).bytes.toString('utf8').replace(/^\uFEFF/, '')
    },
    sha(rel: string): string {
      return record(rel).checksum
    },
    verify(): number {
      const parts = this.verification()
      let result = parts.next()
      while (!result.done) result = parts.next()
      return result.value
    },
    *verification(): Generator<void, number> {
      if (!inspect('').info?.isDirectory()) throw new Error('Project root is unavailable')
      checkLocks()
      for (const [rel, before] of directories) {
        yield
        const after = listFresh(rel)
        if (before.present !== after.present || before.entries.length !== after.entries.length
            || before.entries.some((entry, i) => entry !== after.entries[i])) {
          throw new Error('Project directory changed during generation')
        }
      }
      for (const [rel, before] of probes) {
        yield
        if (Boolean(inspect(rel).info) !== before) throw new Error('Project input appeared or disappeared')
      }
      for (const [rel, before] of files) {
        yield
        const after = readFresh(rel, MAX_FILE_BYTES)
        if (after.checksum !== before.checksum || after.stamp !== before.stamp) {
          throw new Error('Project file changed during generation')
        }
      }
      checkLocks()
      return files.size
    },
  }
}
