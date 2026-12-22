import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { layer } from './layers.js'
import type { Snapshot } from './snapshot.js'

export function writable(file: string) {
  return ['notes', 'wiki', 'context'].includes(layer(file) ?? '') && !file.startsWith('notes/imported/')
}

// Never give the agent the vault, Git metadata, persisted journals from older
// revisions, or a writable handle to the snapshot used for comparison.
export function workspace(view: Snapshot) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'brain-'))
  const root = join(dir, 'memory')
  const close = () => rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  try {
    for (const path of ['memory/journal', 'memory/wiki', 'memory/notes/imported', 'scratch'])
      mkdirSync(join(dir, path), { recursive: true, mode: 0o700 })
    for (const [path, text] of Object.entries(view.files)) {
      if (!layer(path)) throw Error('非法快照路径')
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), text, { flag: 'wx', mode: 0o600 })
    }
    writeFileSync(join(dir, 'snapshot.json'), JSON.stringify(view), { mode: 0o600 })
    writeFileSync(join(dir, 'trace'), '', { mode: 0o600 })
    return { dir, root, close }
  } catch (e) {
    close()
    throw e
  }
}

export function scoped(root: string, path: string, write = false) {
  const target = resolve(root, path)
  const file = relative(root, target)
  if (!layer(file) || (write && !writable(file))) throw Error('文件超出记忆权限')
  let current = root
  for (const part of file.split(sep)) {
    current = join(current, part)
    const info = lstatSync(current, { throwIfNoEntry: false })
    if (!info) break
    if (
      info.isSymbolicLink() ||
      (current === target ? !info.isFile() || info.nlink !== 1 : !info.isDirectory())
    )
      throw Error('拒绝链接或特殊文件')
  }
  return target
}

export function collect(root: string, view: Snapshot) {
  const changes: Record<string, string | null> = Object.create(null)
  const seen = new Set<string>()
  let size = 0,
    count = 0
  function walk(dir: string) {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      if (++count > 20000) throw Error('候选文件数量超限')
      const path = join(dir, item.name),
        file = relative(root, path)
      if (item.isDirectory()) {
        if (!layer(file + '/entry.md')) throw Error('候选目录越界')
        walk(path)
        continue
      }
      if (!item.isFile()) throw Error('拒绝链接或特殊文件')
      const fd = openSync(
        scoped(root, path),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      )
      try {
        const stat = fstatSync(fd)
        if (!stat.isFile() || stat.nlink !== 1 || (size += stat.size) > 64 * 1024 * 1024)
          throw Error('候选文件异常')
        const body = new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(readFileSync(fd))
        seen.add(file)
        if (view.files[file] !== body) changes[file] = body
      } finally {
        closeSync(fd)
      }
    }
  }
  walk(root)
  for (const file of Object.keys(view.files)) if (!seen.has(file)) changes[file] = null
  for (const file of Object.keys(changes))
    if (!writable(file) || (file === 'MEMORY.md' && changes[file] === null))
      throw Error('受保护的记忆发生变化')
  return changes
}
