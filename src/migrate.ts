/** Offline, one-time V1 import. Never replay payloads or call a model. */
import { DatabaseSync } from 'node:sqlite'
import { existsSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import { Versions } from './git.js'
import { page, hash, render } from './library.js'
import { blocks, parseBlock } from './history.js'
import { layer } from './layers.js'

function readTree(dir: string, revision: string, markers?: string[]) {
  const git = (...args: string[]) =>
    execFileSync('git', ['--no-replace-objects', '--git-dir=.git', ...args], {
      cwd: dir,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_TERMINAL_PROMPT: '0' },
    })
  const files = new Map<string, string>()
  for (const line of git('ls-tree', '-rz', revision).split('\0')) {
    const marker =
      /^100(?:644|755) blob ([a-f0-9]+)\t((?:episodes|semantic|goals|reviews)\/\.gitkeep)$/.exec(line)
    if (markers && marker) {
      if (git('cat-file', '-s', marker[1]).trim() !== '0') throw Error('旧目录占位符非空，请人工核对')
      markers.push(marker[2])
    }
    if (!line.endsWith('.md')) continue
    const m = /^100(?:644|755) blob ([a-f0-9]+)\t([^\x00-\x1f\\:]+)$/.exec(line)
    if (!m) throw Error('存在非常规 Markdown 路径，需人工核对')
    const [, oid, file] = m
    if (file.split('/').some((s) => s.startsWith('.')) || /^(AGENTS|README|INDEX)\.md$/i.test(file))
      continue
    if (!layer(file) && file.includes('/') && !/^(episodes|semantic|goals|reviews)\//.test(file))
      throw Error('未识别的目录，需核对：' + file)
    files.set(file, git('cat-file', 'blob', oid))
  }
  return files
}

function inventory(files: Map<string, string>) {
  const events = new Map<string, ReturnType<typeof parseBlock>>()
  const ids = new Set<string>()
  for (const [file, text] of files) {
    const p = page(file, text)
    if (ids.has(p.id)) throw Error('重复页面 ID：' + p.id)
    ids.add(p.id)
    if (layer(file) !== 'journal') continue
    const found = new Set<string>()
    for (const block of blocks(p)) {
      const e = parseBlock(block)
      if (!e) continue
      if (events.has(e.id) || !p.entries.includes(e.id)) throw Error('事件 ID 重复或未登记：' + e.id)
      found.add(e.id)
      events.set(e.id, e)
    }
    if (p.entries.some((id) => !found.has(id))) throw Error('日记条目缺失：' + file)
  }
  return events
}

export function migrate(home: string, vault: string, apply?: string) {
  if (existsSync(join(home, 'host.json'))) throw Error('迁移前请停止宿主')
  if (!existsSync(join(vault, '.git'))) throw Error('需要已有记忆仓库')
  const git = new Versions(vault)
  const branch = git.clean(),
    base = git.head()
  const db = new DatabaseSync(join(home, 'runtime.sqlite'), { readOnly: true })
  try {
    if (db.prepare('SELECT vault FROM config').get()?.vault !== realpathSync(vault))
      throw Error('运行库与记忆库不匹配')
    if (db.prepare("SELECT 1 FROM batches WHERE status IN ('draft','publishing')").get())
      throw Error('请先处理审核候选或未完成发布')
    const rows = db
      .prepare(
        'SELECT i.id,i.batch,b.status,h.id AS held FROM inbox i LEFT JOIN batches b ON b.id=i.batch LEFT JOIN held h ON h.id=i.id ORDER BY i.rowid',
      )
      .all()
    const published = new Set(rows.filter((r) => r.status === 'published').map((r) => String(r.id)))
    const markers: string[] = []
    const files = readTree(vault, base, markers)
    const edits = new Map<string, string | null>()
    const mapping: Record<string, string> = Object.create(null)
    for (const file of markers) {
      edits.set(file, null)
      mapping[file] = 'removed-empty-marker'
    }
    // A moved journal is still a primary source. Never infer this from a title.
    for (const [file, text] of files) {
      if (layer(file)) continue
      const p = page(file, text)
      if (p.metadata.layer !== 'journal') continue
      if (p.dates.length !== 1 || !/^\d{4}-\d\d-\d\d$/.test(p.dates[0])) throw Error('无法确定日记日期')
      const dest = 'journal/' + p.dates[0].replaceAll('-', '/') + '.md'
      if (files.has(dest)) throw Error('日记路径冲突：' + dest)
      files.delete(file)
      files.set(dest, text)
      edits.set(file, null)
      edits.set(dest, text)
      mapping[file] = dest
    }
    const events = inventory(files)
    for (const id of events.keys()) if (!published.has(id)) throw Error('日记与发布记录不符：' + id)
    // Prove withdrawals from published, memberless batches and the journal diff.
    // Missing data without an auditable removal must never be silently accepted.
    const missing = new Set([...published].filter((id) => !events.has(id)))
    const withdrawn: string[] = []
    if (missing.size) {
      for (const row of db
        .prepare(
          "SELECT base,output FROM batches WHERE status='published' AND members='[]' ORDER BY rowid",
        )
        .all()) {
        const before = String(row.base),
          after = String(row.output)
        if (![before, after].every((x) => /^[a-f0-9]{40,64}$/.test(x)) || !git.contains(branch, after))
          continue
        const from = inventory(readTree(vault, before)),
          to = inventory(readTree(vault, after))
        for (const id of missing)
          if (from.has(id) && !to.has(id)) {
            missing.delete(id)
            withdrawn.push(id)
          }
        if (!missing.size) break
      }
    }
    const absent = [...missing]
    for (const [file, raw] of files) {
      if (layer(file) && file !== 'MEMORY.md') continue
      let text = raw
      if (file === 'MEMORY.md') {
        const parts = text.split('<!-- brain:begin -->')
        if (parts.length !== text.split('<!-- brain:end -->').length || parts.length > 2)
          throw Error('目录标记异常')
        if (parts.length === 2) {
          const match = /<!-- brain:begin -->\r?\n## 记忆目录\r?\n([\s\S]*?)<!-- brain:end -->/.exec(
            text,
          )
          if (
            !match ||
            match[1]
              .split(/\r?\n/)
              .some(
                (l) =>
                  l && !/^- \[[^\]]*\]\(.+\.md#(?:note|exp_[a-f0-9-]+)\)(?: （历史，已替代）)?$/.test(l),
              )
          )
            throw Error('目录区含未知内容，请核对')
          text = text.replace(match[0], '').trimEnd() + '\n'
          edits.set(file, text)
          mapping[file] = 'MEMORY.md'
        }
        if (!page(file, text).entries.length) continue
      }
      const p = page(file, text)
      const free: string[] = []
      const copies = new Set<string>()
      for (const block of blocks(p)) {
        const e = parseBlock(block)
        if (!e) {
          free.push(block)
          continue
        }
        if (!p.entries.includes(e.id) || copies.has(e.id)) throw Error('未登记或重复的旧副本：' + file)
        copies.add(e.id)
        const original = events.get(e.id)
        if (!original) throw Error('旧页引用缺失或已撤回的事件，请核对：' + file)
        const expected =
          p.metadata.layer === 'week'
            ? original.text.slice(0, 120).replace(/\s+/g, ' ') + (original.text.length > 120 ? '…' : '')
            : original.text
        if (
          e.text !== expected ||
          e.date !== original.date ||
          e.title !== original.title ||
          e.source !== original.source
        )
          throw Error('旧页与日记内容不一致，保留原件待核对：' + file)
        if (e.rest) free.push(e.rest)
      }
      const body = free.join('\n\n').trim()
      if (file === 'MEMORY.md') {
        if (p.entries.some((id) => !copies.has(id))) throw Error('核心页条目缺失，请核对')
        edits.set(file, render({ ...p, entries: [], body: body || '# 核心记忆' }))
        mapping[file] = 'MEMORY.md'
        continue
      }
      const extra = Object.keys(p.metadata).filter(
        (k) => !['id', 'title', 'dates', 'entries', 'related', 'tags', 'layer'].includes(k),
      )
      const dest = 'notes/imported/' + file
      if (
        !p.entries.length ||
        body !== '# ' + p.title ||
        extra.length ||
        file.startsWith('goals/') ||
        file.startsWith('reviews/batch_')
      ) {
        if (files.has(dest) || edits.has(dest) || !layer(dest)) throw Error('导入目标冲突：' + dest)
        if (p.entries.some((id) => !events.has(id))) throw Error('独有内容引用了不可用事件：' + file)
        // Preserve page identity and user metadata. Imported material is not injected.
        const note = {
          ...p,
          body: body || '# ' + p.title,
          entries: [],
          metadata: { ...p.metadata, importedFrom: file, originalRefs: p.entries },
        }
        edits.set(dest, render(note))
        mapping[file] = dest
      } else mapping[file] = 'journal'
      edits.set(file, null)
    }
    const report = {
      branch,
      base,
      events: events.size,
      pending: rows.filter((r) => !r.batch).length,
      held: rows.filter((r) => r.held && !r.batch).length,
      withdrawn,
      absent,
      mapping,
    }
    const preview = hash(JSON.stringify({ report, rows, edits: [...edits] }))
    if (!apply) return { ...report, preview, status: edits.size ? 'preview' : 'unchanged' }
    if (preview !== apply) throw Error('清单已变化，请重新预览')
    if (absent.length) throw Error('存在已发布但未在日志中的 ID，先核实撤回历史，禁止回放')
    if (!edits.size) return { ...report, preview, status: 'unchanged' }
    const output = git.draft('migration_' + preview, base, edits)
    const after = readTree(vault, output)
    const checked = inventory(after)
    if (JSON.stringify([...checked].sort()) !== JSON.stringify([...events].sort()))
      throw Error('事件核对未通过')
    for (const [file, text] of files)
      if (layer(file) === 'journal' && after.get(file) !== text) throw Error('日记字节核对未通过')
    for (const [file, text] of edits)
      if ((after.get(file) ?? null) !== text) throw Error('迁移映射核对未通过')
    git.publish(branch, base, output)
    return { ...report, status: 'migrated', output }
  } finally {
    db.close()
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { BRAIN_HOME, BRAIN_VAULT } = process.env
  if (
    !BRAIN_HOME ||
    !BRAIN_VAULT ||
    (process.argv.length > 2 && (process.argv[2] !== '--apply' || process.argv.length !== 4))
  )
    throw Error('显式指定 BRAIN_HOME 和 BRAIN_VAULT，默认仅预览，用 --apply 指纹 执行')
  console.log(JSON.stringify(migrate(BRAIN_HOME, BRAIN_VAULT, process.argv[3]), null, 2))
}
