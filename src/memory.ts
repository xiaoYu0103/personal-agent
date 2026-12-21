/** Durable inbox, immutable batch membership and Git publication recovery. */
import { mkdirSync, realpathSync } from 'node:fs'
import { join, relative, isAbsolute } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

import { catalog, readMarkdown, findMarkdown } from './catalog.js'
import { history, retrieve, facts } from './history.js'
import { fresh, render, hash } from './library.js'
import { Budget, type Route } from './reflection.js'
import { Versions } from './git.js'
import { Library, type Entry } from './library.js'
import { monday, journalPath, weekPath, organize, withdraw } from './organize.js'

type Batch = {
  id: string
  base: string
  branch: string
  output: string
  status: string
  members: string[]
  created: string
}
const uuid = (prefix: string) => prefix + '_' + randomUUID()
function day(value: string) {
  if (
    !/^\d{4}-\d\d-\d\d$/.test(value) ||
    new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) !== value
  )
    throw Error('日期应为 YYYY-MM-DD')
  return value
}
function readArgs(request: unknown) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) throw Error('请求格式错误')
  const args = request as Record<string, unknown>
  function field(key: string, max = 128) {
    const value = args[key] ?? ''
    if (
      typeof value !== 'string' ||
      value.length > max ||
      value.includes('\0') ||
      (key !== 'input' && /[\r\n]/.test(value))
    )
      throw Error('参数不合法 ' + key)
    return value.trim()
  }
  const date = field('date')
  const limit = Number(field('limit') || (args.command === 'dream' ? 20 : 5))
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw Error('limit 范围 1–100')
  return {
    command: field('command'),
    input: field('input', 4000),
    key: field('key'),
    preview: field('preview'),

    replaces: field('replaces'),
    review: args.review === true,

    date: date ? day(date) : '',
    from: field('from') ? day(field('from')) : '0001-01-01',
    to: field('to') ? day(field('to')) : '9999-12-31',
    source: field('source') || 'manual',
    kind: field('kind') || 'journal',
    title: field('title') || '记录',
    related: field('related'),
    tag: field('tag'),
    limit,
  }
}
export class Memory {
  private db: DatabaseSync
  private versions: Versions
  private library: Library

  private budget: Budget
  private reflecting = false
  constructor(
    home: string,
    vault: string,
    private route?: Route,
  ) {
    mkdirSync(home, { recursive: true, mode: 0o700 })
    const inside = relative(vault, home)
    if (!isAbsolute(inside) && !inside.startsWith('..')) throw Error('运行库不能放入记忆仓库')
    this.versions = new Versions(vault)
    this.db = new DatabaseSync(join(home, 'runtime.sqlite'))
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL')
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS config(vault TEXT PRIMARY KEY);' +
        'CREATE TABLE IF NOT EXISTS plan_requests(id TEXT PRIMARY KEY,preview TEXT NOT NULL);' +
        'CREATE TABLE IF NOT EXISTS held(id TEXT PRIMARY KEY);' +
        'CREATE TABLE IF NOT EXISTS inbox(id TEXT PRIMARY KEY, k TEXT UNIQUE, payload TEXT NOT NULL, recorded TEXT NOT NULL, batch TEXT);' +
        'CREATE TABLE IF NOT EXISTS batches(id TEXT PRIMARY KEY, base TEXT, branch TEXT, output TEXT, status TEXT, members TEXT, created TEXT);' +
        "CREATE UNIQUE INDEX IF NOT EXISTS one_draft ON batches(status) WHERE status='draft'",
    )
    this.db
      .prepare('INSERT INTO config SELECT ? WHERE NOT EXISTS (SELECT 1 FROM config)')
      .run(realpathSync(vault))
    if (this.db.prepare('SELECT vault FROM config').get()?.vault !== realpathSync(vault))
      throw Error('此运行库已绑定其他记忆仓库')
    this.budget = new Budget(this.db)
    this.library = new Library(vault)
    this.recover()
  }

  close() {
    this.db.close()
  }

  private atomic<T>(fn: () => T) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  private getBatch(id: string) {
    const row = this.db.prepare('SELECT * FROM batches WHERE id=?').get(id)
    if (!row) throw Error('批次不存在')
    return { ...row, members: JSON.parse(String(row.members)) } as Batch
  }
  private recover() {
    const rows = this.db.prepare("SELECT * FROM batches WHERE status IN ('draft','publishing')").all()
    for (const row of rows) {
      if (this.versions.contains(String(row.branch), String(row.output))) {
        this.db.prepare("UPDATE batches SET status='published' WHERE id=?").run(row.id)
      } else if (row.status === 'publishing') {
        // No fast-forward occurred. Release only this automatic attempt for retry.
        this.atomic(() => {
          this.db.prepare('UPDATE inbox SET batch=NULL WHERE batch=?').run(row.id)
          this.db.prepare("UPDATE batches SET status='discarded' WHERE id=?").run(row.id)
        })
      }
    }
  }
  private pending(limit = 100, automatic = false) {
    return this.db
      .prepare(
        'SELECT payload FROM inbox WHERE batch IS NULL ' +
          (automatic ? 'AND id NOT IN (SELECT id FROM held) ' : '') +
          'ORDER BY rowid LIMIT ?',
      )
      .all(limit)
      .map((row) => JSON.parse(String(row.payload)) as Entry)
  }

  private remember(args: ReturnType<typeof readArgs>) {
    const { key, input, kind, title, tag, source, related } = args
    if (!key || !input) throw Error('需要正文和稳定的 --key')
    if (!['journal', 'knowledge', 'episode', 'goal', 'core'].includes(kind)) throw Error('未知类型')
    if (['knowledge', 'episode', 'goal'].includes(kind) && title === '记录') throw Error('需要 --title')
    if (!/^[\p{L}\p{N}._:-]+$/u.test(source)) throw Error('来源请使用不含路径的不透明 ID')
    if (related && !this.library.pages.has(related)) throw Error('找不到关联笔记')
    const row = this.db.prepare('SELECT payload FROM inbox WHERE k=?').get(key)
    const previous: Entry | undefined = row ? JSON.parse(String(row.payload)) : undefined
    const date = args.date || previous?.date || new Date().toLocaleDateString('sv-SE')
    const entry: Entry = {
      ...(args.replaces ? { replaces: args.replaces } : {}),
      ...(args.review ? { review: true } : {}),
      id: previous?.id ?? uuid('exp'),
      text: input,
      kind,
      title,
      tag,
      source,
      related,
      date,
    }
    if (previous) {
      if (JSON.stringify(previous) !== JSON.stringify(entry)) throw Error('相同幂等键对应不同内容')
      return { id: previous.id, duplicate: true }
    }
    if (args.replaces) {
      const old = this.db
        .prepare(
          "SELECT payload FROM inbox JOIN batches ON batches.id=inbox.batch WHERE inbox.id=? AND status='published'",
        )
        .get(args.replaces)
      if (
        !old ||
        !facts(this.library, [], false).some(
          (r) => r.refs.includes(args.replaces) && r.position !== 'superseded',
        )
      )
        throw Error('替代目标必须是已发布的有效经历')
      const prior = JSON.parse(String(old.payload)) as Entry
      if (prior.title !== entry.title || prior.tag !== entry.tag || prior.date > entry.date)
        throw Error('替代时须沿用原主题、标签，日期不能更早')
      if (
        this.db
          .prepare(
            "SELECT 1 FROM inbox LEFT JOIN batches ON batches.id=inbox.batch WHERE json_extract(payload,'$.replaces')=? AND (batch IS NULL OR status='draft')",
          )
          .get(args.replaces)
      )
        throw Error('该记录已有替代项')
    }
    const conflict =
      kind === 'knowledge' &&
      !args.replaces &&
      !!this.db
        .prepare(
          "SELECT 1 FROM inbox WHERE json_extract(payload,'$.kind')='knowledge' AND json_extract(payload,'$.title')=? AND json_extract(payload,'$.tag')=? AND json_extract(payload,'$.text')!=?",
        )
        .get(title, tag, input)
    this.db
      .prepare('INSERT INTO inbox VALUES (?,?,?,?,NULL)')
      .run(entry.id, key, JSON.stringify(entry), new Date().toISOString())
    if (conflict || args.review || kind === 'core' || kind === 'goal' || args.replaces) {
      this.db.prepare('INSERT OR IGNORE INTO held VALUES (?)').run(entry.id)
      return {
        id: entry.id,
        duplicate: false,
        reviewRequired: true,
        reason: conflict ? '同主题有不同说法，请确认是补充还是替代' : '请检查变更后发布',
      }
    }
    return { id: entry.id, duplicate: false }
  }

  private dream(limit: number) {
    const current = this.db.prepare("SELECT id FROM batches WHERE status='draft'").get()
    if (current) return this.getBatch(String(current.id))
    const entries = this.pending(limit)
    if (!entries.length) return { status: 'empty' }
    return this.prepareBatch(entries, 'draft')
  }

  private prepareBatch(entries: Entry[], status: 'draft' | 'publishing') {
    const branch = this.versions.clean()
    const base = this.versions.head()
    this.library.sync()
    const changes = organize(this.library, entries)
    if (this.versions.clean() !== branch || this.versions.head() !== base)
      throw Error('整理期间版本改变')
    const id = uuid('batch')
    const output = this.versions.draft(id, base, catalog(this.library, changes))
    const members = entries.map((e) => e.id)
    this.db
      .prepare('INSERT INTO batches VALUES (?,?,?,?,?,?,?)')
      .run(id, base, branch, output, status, JSON.stringify(members), new Date().toISOString())
    for (const ent of members) this.db.prepare('UPDATE inbox SET batch=? WHERE id=?').run(id, ent)
    return this.getBatch(id)
  }

  private finish(id: string, action: string) {
    const b = this.getBatch(id)
    const target = action === 'publish' ? 'published' : 'discarded'
    if (b.status === target) return b
    if (b.status !== 'draft') throw Error('批次已结束')
    if (action === 'publish') {
      this.versions.publish(b.branch, b.base, b.output)
      this.library.sync()
    } else {
      this.db.prepare('INSERT OR IGNORE INTO held SELECT id FROM inbox WHERE batch=?').run(id)
      this.db.prepare('UPDATE inbox SET batch=NULL WHERE batch=?').run(id)
    }
    this.db.prepare('UPDATE batches SET status=? WHERE id=?').run(target, id)
    return this.getBatch(id)
  }

  // Persist intent before moving Git. A crash on either side of the fast-forward
  // is recoverable without occupying the single manual draft slot.
  private publishOrdinary(entry: Entry) {
    const b = this.atomic(() => this.prepareBatch([entry], 'publishing'))
    this.versions.publish(b.branch, b.base, b.output)
    this.db.prepare("UPDATE batches SET status='published' WHERE id=?").run(b.id)
    return b.output
  }

  private save(args: ReturnType<typeof readArgs>) {
    const result = this.atomic(() => this.remember(args))
    const row = this.db
      .prepare(
        'SELECT payload, status, output, held.id AS held FROM inbox LEFT JOIN batches ON batches.id=inbox.batch LEFT JOIN held ON held.id=inbox.id WHERE inbox.id=?',
      )
      .get(result.id)!
    if (row.status === 'published') return { ...result, status: 'published', version: row.output }
    if (row.held || row.status === 'draft') return { ...result, status: 'review', reviewRequired: true }
    try {
      const version = this.publishOrdinary(JSON.parse(String(row.payload)))
      return { ...result, status: 'published', version }
    } catch {
      this.recover()
      const published = this.db
        .prepare(
          "SELECT output FROM batches JOIN inbox ON inbox.batch=batches.id WHERE inbox.id=? AND status='published'",
        )
        .get(result.id)
      if (published) return { ...result, status: 'published', version: published.output }
      return { ...result, status: 'pending', reason: '已保存到收件箱，尚未发布，请检查记忆库状态后重试' }
    }
  }

  tick() {
    this.recover()
    const entries = this.pending(20, true)
    if (!entries.length)
      return this.pending(1).length ||
        this.db.prepare("SELECT 1 FROM batches WHERE status='draft'").get()
        ? 'waiting'
        : 'empty'
    for (const entry of entries) this.publishOrdinary(entry)
    return 'published'
  }

  /** A DSH suggestion can only amend the very candidate and sources previewed. */
  private planCandidate(id: string, action: string, preview: string, note: string) {
    const b = this.getBatch(id)
    if (this.reflecting || b.status !== 'draft' || !b.members.length) throw Error('需要空闲的整理候选')
    if (this.versions.head() !== b.base || this.versions.clean() !== b.branch)
      throw Error('输入版本已改变')
    this.library.sync()
    const entries = this.db
      .prepare('SELECT payload FROM inbox WHERE batch=? ORDER BY rowid')
      .all(id)
      .map((row) => JSON.parse(String(row.payload)) as Entry)
    const past = facts(this.library, [], false)
      .filter((r) => entries.some((e) => e.title !== '记录' && e.title === r.title && e.tag === r.tag))
      .slice(0, 5)
    const records = [
      ...entries.map((e) => ({
        ref: e.id,
        date: e.date,
        title: e.title,
        summary: e.text.slice(0, 600),
        position: 'candidate',
      })),
      ...past.map((r) => ({
        ref: r.id,
        date: r.date,
        title: r.title,
        summary: r.text.slice(0, 300),
        position: r.position,
      })),
    ]
    const digest = hash(JSON.stringify({ output: b.output, records }))
    if (this.db.prepare('SELECT 1 FROM charges WHERE batch=?').get(id))
      throw Error('此批次已使用平台模型')
    if (action === 'plan-dream') return { records, preview: digest }
    if (preview !== digest) throw Error('输入已改变，未使用旧预览')
    if (action === 'reserve-dream') {
      if (!this.db.prepare('INSERT OR IGNORE INTO plan_requests VALUES (?,?)').run(id, preview).changes)
        throw Error('此批次已申请过套餐复盘')
      return { records }
    }
    if (
      !note ||
      this.db.prepare('SELECT preview FROM plan_requests WHERE id=?').get(id)?.preview !== preview
    )
      throw Error('未申请该复盘')
    const cited = note.match(/exp_[a-f0-9-]+/g) || []
    if (!cited.length || cited.some((ref) => !records.some((r) => r.ref === ref)))
      throw Error('复盘没有可核实的引用，保留候选')
    const edits = organize(this.library, entries)
    const path = 'reviews/' + id + '.md'
    const page = fresh(path, '批次复盘（模型建议，待核实）')
    page.entries = records.map((r) => r.ref)
    page.dates = [...new Set(records.map((r) => r.date))]
    page.related = [...new Set(past.map((r) => r.page))]
    page.body += '\n\n> ' + note.split(/\r?\n/).join('\n> ')
    edits.set(path, render(page))
    const output = this.versions.draft(id, b.base, catalog(this.library, edits))
    this.db.prepare('UPDATE batches SET output=? WHERE id=?').run(output, id)
    return this.getBatch(id)
  }
  private async reflect(id: string) {
    if (!this.route) throw Error('模型未启用')
    const b = this.getBatch(id)
    if (!b.members.length) throw Error('撤回批次不能复盘')
    if (this.db.prepare('SELECT 1 FROM plan_requests WHERE id=?').get(id))
      throw Error('此批次已使用套餐')
    if (b.status !== 'draft' || this.reflecting) throw Error('仅允许整理空闲的候选批次')
    this.reflecting = true
    try {
      const entries = this.db
        .prepare('SELECT payload FROM inbox WHERE batch=? ORDER BY rowid')
        .all(id)
        .map((r) => JSON.parse(String(r.payload)) as Entry)
      this.library.sync()
      const refs = [...new Set(entries.map((e) => e.related).filter(Boolean))]
        .slice(0, 3)
        .map((ref) => ({ id: ref, excerpt: this.library.read(ref).body.slice(0, 1200) }))
      if (this.versions.head() !== b.base || this.versions.clean() !== b.branch)
        throw Error('输入版本已改变')
      const answer = await this.budget.reflect(id, this.route, entries, refs)
      const edits = organize(this.library, entries)
      const path = 'reviews/' + id + '.md'
      const review = fresh(path, '批次复盘（模型建议，待核实）')
      review.entries = b.members
      review.dates = [...new Set(entries.map((e) => e.date))]
      review.related = refs.map((r) => r.id)
      review.body =
        '# 批次复盘（模型建议，待核实）\n\n> ' +
        answer.split(/\r?\n/).join('\n> ') +
        '\n\n依据 ' +
        entries.map((e) => e.id).join(' · ') +
        '\n'
      edits.set(path, render(review))
      if (
        this.versions.head() !== b.base ||
        this.versions.clean() !== b.branch ||
        this.getBatch(id).status !== 'draft'
      )
        throw Error('状态变化，未替换候选')
      const output = this.versions.draft(id, b.base, catalog(this.library, edits))
      this.db.prepare('UPDATE batches SET output=? WHERE id=?').run(output, id)
      return { id, output, budget: this.budget.report() }
    } finally {
      this.reflecting = false
    }
  }

  alerts() {
    const alerts: string[] = []
    if (this.budget.report().warning) alerts.push('额外模型预算已达 80%，请核对费用')
    if (this.db.prepare("SELECT id FROM batches WHERE status='draft'").get())
      alerts.push('有待审候选，请查看 diff，基线变化后需放弃并重新生成')
    if (this.db.prepare('SELECT 1 FROM held JOIN inbox USING(id) WHERE batch IS NULL').get())
      alerts.push('有暂存或待确认记录，使用 inbox 查看。普通记录继续自动整理')
    if (this.pending(1, true).length) alerts.push('有普通记录尚未发布，请检查记忆库并重试')
    return alerts
  }
  run(request: unknown): unknown {
    const args = readArgs(request)
    const { command, input, limit, date, tag } = args
    this.recover()
    switch (command) {
      case 'status':
        return {
          retrieval: 'markdown-agent',
          intervalMinutes: Number(process.env.BRAIN_INTERVAL_MINUTES || 60),
          attention: this.alerts(),
          held: this.db
            .prepare(
              'SELECT count(*) AS n FROM inbox WHERE batch IS NULL AND id IN (SELECT id FROM held)',
            )
            .get()?.n,
          pending: this.db.prepare('SELECT count(*) AS n FROM inbox WHERE batch IS NULL').get()?.n,
          draft: this.db.prepare("SELECT id FROM batches WHERE status='draft'").get()?.id ?? null,
          version: this.versions.head(),
          provider: this.route?.provider ?? null,
          model: this.route?.model ?? null,
          mode: this.route ? 'on-demand' : 'offline',
          budget: this.budget.report(),
        }
      case 'remember':
        if (args.related || args.replaces) this.library.sync()
        return this.save(args)
      case 'dream':
        return this.atomic(() => this.dream(limit))
      case 'plan-dream':
      case 'reserve-dream':
      case 'attach-dream':
        return this.planCandidate(args.key, command, args.preview, input)
      case 'inbox':
        return this.db
          .prepare(
            "SELECT inbox.id,json_extract(payload,'$.title') AS title,held.id IS NOT NULL AS held FROM inbox LEFT JOIN held USING(id) WHERE batch IS NULL ORDER BY held DESC,inbox.rowid LIMIT ?",
          )
          .all(limit)
      case 'browse':
        return readMarkdown(this.library.root, input)
      case 'catalog':
      case 'withdraw':
        if (this.reflecting || this.db.prepare("SELECT 1 FROM batches WHERE status='draft'").get())
          throw Error('请先处理已有候选')
        return this.atomic(() => {
          const branch = this.versions.clean(),
            base = this.versions.head(),
            id = uuid('batch')
          this.library.sync()
          const changes = command === 'catalog' ? catalog(this.library) : withdraw(this.library, input)
          if (!changes.size) return { status: 'unchanged' }
          const output = this.versions.draft(
            id,
            base,
            command === 'catalog' ? changes : catalog(this.library, changes),
          )
          this.db
            .prepare("INSERT INTO batches VALUES (?,?,?,?,'draft',?,?)")
            .run(id, base, branch, output, '[]', new Date().toISOString())
          return this.getBatch(id)
        })
      case 'batches':
        return this.db
          .prepare('SELECT * FROM batches ORDER BY rowid DESC LIMIT ?')
          .all(limit)
          .map((row) => ({ ...row, members: JSON.parse(String(row.members)) }))
      case 'diff': {
        const b = this.getBatch(input)
        return this.versions.diff(b.base, b.output)
      }
      case 'reflect':
        return this.reflect(input)
      case 'publish':
      case 'discard':
        if (this.reflecting) throw Error('正在生成复盘')
        return this.atomic(() => this.finish(input, command))
    }
    this.library.sync(command === 'reindex')
    switch (command) {
      case 'find':
        return findMarkdown(this.library, input)
      case 'history':
        if (args.from > args.to) throw Error('日期范围反向')
        return history(this.library, args)
      case 'reindex':
        return { pages: this.library.pages.size, errors: this.library.errors }
      case 'read': {
        if (!input.startsWith('exp_')) return this.library.read(input)
        const row = this.db.prepare('SELECT * FROM inbox WHERE id=?').get(input)
        if (!row) throw Error('来源记录不可用')
        const published = row.batch && this.getBatch(String(row.batch)).status === 'published'
        const original = JSON.parse(String(row.payload)) as Entry
        const live = published
          ? facts(this.library, [], false).find((r) => r.refs.includes(input))
          : undefined
        if (published && !live) throw Error('经历已撤回或原文不可用')
        return {
          ...original,
          text: live?.text ?? original.text,
          title: live?.title ?? original.title,
          edited: !!live && live.text !== original.text,
          position: live?.position ?? 'pending',
          recorded: row.recorded,
          batch: row.batch,
          sourceType: 'summary',
          sessionAvailable: false,
        }
      }
      case 'recall': {
        const pending = this.db
          .prepare(
            "SELECT payload FROM inbox LEFT JOIN batches ON batches.id=inbox.batch WHERE batch IS NULL OR status='draft' ORDER BY inbox.rowid",
          )
          .all()
          .map((row) => JSON.parse(String(row.payload)) as Entry)
        return retrieve(this.library, args, pending)
      }
      case 'review':
      case 'week': {
        const file = command === 'review' ? journalPath(day(input)) : weekPath(day(input))
        const p = [...this.library.pages.values()].find((row) => row.file === file)
        if (!p) throw Error('本期暂无已发布记录')
        if (command === 'review') return p
        const week = facts(this.library, [], false).filter((e) => monday(e.date) === monday(input))
        const topics = new Map<string, typeof week>()
        for (const r of week) {
          const k = r.tag + '\n' + r.title
          topics.set(k, [...(topics.get(k) || []), r])
        }
        const digest = [...topics.values()].map((rows) => ({
          topic: rows[0].title,
          latest: rows.find((r) => r.position !== 'superseded')?.text.slice(0, 240),
          earlier: rows
            .slice(1)
            .map((r) => ({ date: r.date, summary: r.text.slice(0, 100), position: r.position })),
          followUp: rows
            .filter(
              (r) =>
                r.position !== 'superseded' && /待确认|待办|计划|尚未|需要跟进|下一步|预计/.test(r.text),
            )
            .map((r) => r.id),
          sources: rows.flatMap((r) => r.refs),
        }))
        return { ...p, digest }
      }
      default:
        throw Error('未知命令，请查看 brain --help')
    }
  }
}
