import { loadGuide, type Mode } from './dream-policy.js'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { Versions } from './git.js'
import { Library, hash, page } from './library.js'
import { facts } from './history.js'
import { layer } from './layers.js'
import { writable } from './workspace.js'
import { snapshot } from './snapshot.js'

type Run = { id: string; base: string; branch: string; output: string | null; state: string }
const open = "state IN ('running','draft')"

// Dreaming consumes published revisions, never the capture queue. Only this host
// can turn the model's untrusted edits into a reviewable Git tree.
export class Dreams {
  constructor(
    private db: DatabaseSync,
    private git: Versions,
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS dreams(
      id TEXT PRIMARY KEY,base TEXT NOT NULL,branch TEXT NOT NULL,output TEXT,
      state TEXT NOT NULL,started INTEGER NOT NULL,mode TEXT NOT NULL DEFAULT 'daily');
      CREATE UNIQUE INDEX IF NOT EXISTS active_dream ON dreams((1)) WHERE ${open}`)
    if (
      !db
        .prepare('PRAGMA table_info(dreams)')
        .all()
        .some((c) => c.name === 'mode')
    )
      db.exec("ALTER TABLE dreams ADD COLUMN mode TEXT NOT NULL DEFAULT 'daily'")
    this.recover()
  }

  private recover() {
    const r = this.db.prepare('SELECT * FROM dreams WHERE ' + open).get() as Run | undefined
    if (!r) return
    if (r.output && this.git.contains(r.branch, r.output)) this.state(r.id, 'published')
    else if (
      r.state === 'running' &&
      Number(this.db.prepare('SELECT started FROM dreams WHERE id=?').get(r.id)?.started) <
        Date.now() - 300000
    )
      this.cancel(r.id)
  }
  private state(id: string, state: string) {
    this.db.prepare('UPDATE dreams SET state=? WHERE id=?').run(state, id)
  }
  private get(id: string) {
    const r = this.db.prepare('SELECT * FROM dreams WHERE id=?').get(id) as Run | undefined
    if (!r) throw Error('找不到整理任务')
    return r
  }
  private prepare(deep: boolean) {
    this.recover()
    const active = this.db.prepare('SELECT id,state,base,mode FROM dreams WHERE ' + open).get()
    if (active) return { status: active.state, id: active.id, base: active.base, mode: active.mode }
    const mode: Mode = deep ? 'deep' : 'daily'
    const branch = this.git.clean(),
      base = this.git.head()
    const success = "FROM dreams WHERE branch=? AND state IN ('published','unchanged')"
    const prior = this.db
      .prepare('SELECT base,started ' + success + ' AND mode=? ORDER BY rowid DESC LIMIT 1')
      .get(branch, mode)
    const last = this.db
      .prepare('SELECT started ' + success + ' ORDER BY rowid DESC LIMIT 1')
      .get(branch)
    const lastRunAt = prior ? new Date(Number(prior.started)).toISOString() : null
    const lastDreamAt = last ? new Date(Number(last.started)).toISOString() : null
    const files = this.git
      .changedLogs(prior?.base as string | undefined, base)
      .filter((f) => layer(f) === 'journal')
    const info = { mode, branch, base, lastRunAt, lastDreamAt, files }
    if (!files.length && (!deep || !prior)) return { ...info, status: 'empty' }
    const { guide, guideHash } = loadGuide()
    return {
      ...info,
      status: 'ready',
      guide,
      guideHash,
      preview: hash(JSON.stringify({ ...info, guideHash })),
      notice: '授权后模型可按需读取此版本全部已发布记忆，仅生成候选。',
    }
  }
  preview(deep = false) {
    const result = this.prepare(deep)
    if (!('guide' in result)) return result
    const { guide, ...info } = result
    return info
  }
  start(preview: string, deep = false) {
    const p = this.prepare(deep)
    if (!('preview' in p) || !preview || p.preview !== preview)
      throw Error('无增量、已有任务或预览已改变')
    const view = snapshot(this.git.dir)
    if (view.revision !== p.base) throw Error('版本已改变，请重新预览')
    const required = deep
      ? []
      : p.files.flatMap((f) =>
          view.files[f] ? page(f, view.files[f]).entries.map((id) => f + '#' + id) : [],
        )
    const id = 'dream_' + randomUUID()
    this.db
      .prepare(
        "INSERT INTO dreams(id,base,branch,output,state,started,mode) VALUES (?,?,?,NULL,'running',?,?)",
      )
      .run(id, p.base, p.branch, Date.now(), p.mode)
    return { ...p, id, required }
  }
  cancel(id: string) {
    const r = this.get(id)
    if (r.state === 'running' && r.output && this.git.contains(r.branch, r.output)) {
      this.state(id, 'published')
      return { id, status: 'published' }
    }
    this.db.prepare("UPDATE dreams SET state='failed' WHERE id=? AND state='running'").run(id)
    return { id, status: 'failed' }
  }
  finish(id: string, changes: unknown, autoPublish = false) {
    const r = this.get(id)
    if (r.state !== 'running') throw Error('整理任务已结束')
    try {
      if (this.git.clean() !== r.branch || this.git.head() !== r.base)
        throw Error('输入版本已改变，请重新整理')
      if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw Error('无效变更')
      const { files, revision } = snapshot(this.git.dir)
      const lib = new Library(this.git.dir)
      if (revision !== r.base || lib.errors.length) throw Error('请核对版本及元数据')
      const live = new Set(
        facts(lib, [], false)
          .filter((e) => e.position !== 'superseded')
          .flatMap((e) => e.refs),
      )
      const edits = new Map<string, string | null>()
      for (const [file, body] of Object.entries(changes)) {
        if (!writable(file)) throw Error('越界或受保护的文件')
        if (body === null) {
          if (!Object.hasOwn(files, file) || file === 'MEMORY.md') throw Error('不可删除该文件')
        } else {
          if (file === 'MEMORY.md' && typeof body === 'string' && body.length > 4000)
            throw Error('精选上下文过长')
          if (typeof body !== 'string' || !body.trim() || body.includes('\0')) throw Error('无效正文')
          if (files[file] === body) continue
          const refs = body.match(/exp_[\w-]+/g) ?? []
          if (!refs.length || refs.some((ref) => !live.has(ref))) throw Error('需要有效的日志来源')
          const p = page(file, body)
          if (p.entries.length || p.metadata.layer === 'journal') throw Error('派生记忆不能冒充事件')
        }
        edits.set(file, body)
      }
      const ids = new Set<string>()
      const paths = new Set<string>()
      for (const f of new Set([...Object.keys(files), ...edits.keys()])) {
        const text = edits.has(f) ? edits.get(f) : files[f]
        if (text == null) continue
        const key = f.normalize('NFC').toLowerCase()
        const pid = page(f, text).id
        if (ids.has(pid) || paths.has(key)) throw Error('重复页面或路径')
        ids.add(pid)
        paths.add(key)
      }
      if (this.git.clean() !== r.branch || this.git.head() !== r.base)
        throw Error('版本变化，请重新整理')
      if (!edits.size) {
        this.state(id, 'unchanged')
        return { id, status: 'unchanged' }
      }
      const output = this.git.draft(id, r.base, edits)
      if (autoPublish) {
        // Record the target before moving HEAD. Recovery can distinguish a completed
        // fast-forward from an interrupted attempt without blocking on a draft.
        this.db.prepare('UPDATE dreams SET output=? WHERE id=?').run(output, id)
        this.git.publish(r.branch, r.base, output)
        this.state(id, 'published')
        return { id, status: 'published', output }
      }
      this.db.prepare("UPDATE dreams SET state='draft',output=? WHERE id=?").run(output, id)
      return { id, status: 'draft', output, files: [...edits.keys()] }
    } catch (e) {
      this.cancel(id)
      throw e
    }
  }
  diff(id: string) {
    const r = this.get(id)
    if (!r.output) throw Error('没有候选')
    return this.git.diff(r.base, r.output)
  }
  resolve(id: string, action: string) {
    this.recover()
    const r = this.get(id)
    if (r.state === 'published' && action === 'publish') return { id, status: r.state }
    if (r.state !== 'draft' || !r.output) throw Error('没有待审候选')
    if (action === 'publish') this.git.publish(r.branch, r.base, r.output)
    const status = action === 'publish' ? 'published' : 'discarded'
    this.state(id, status)
    return { id, status }
  }
}
