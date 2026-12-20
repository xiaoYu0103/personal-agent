/** Markdown remains authoritative. Refresh parsed pages without a second persistent index. */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { parse, stringify } from 'yaml'

export const hash = (value: string) => createHash('sha256').update(value).digest('hex')
export type Entry = {
  replaces?: string
  review?: boolean
  id: string
  text: string
  kind: string
  date: string
  source: string
  title: string
  tag: string
  related: string
}
export type Page = {
  metadata: Record<string, unknown>
  id: string
  title: string
  body: string
  file: string
  tags: string[]
  entries: string[]
  related: string[]
  dates: string[]
  digest: string
}
const lines = (v: unknown): string[] => {
  if (v === undefined) return []
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) throw Error('元数据列表格式错误')
  return [...new Set(v)]
}
export function page(file: string, text: string): Page {
  const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)
  if (!front && /^---\r?\n/.test(text)) throw Error('未关闭的元数据')
  const meta = front ? parse(front[1], { maxAliasCount: 0 }) : {}
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw Error('无效元数据')
  const body = text.slice(front?.[0].length ?? 0).trim()
  const id = meta.id ?? 'doc_' + hash(file).slice(0, 20)
  const title = meta.title ?? /^# (.+)$/m.exec(body)?.[1] ?? file
  if (
    typeof id !== 'string' ||
    !/^[A-Za-z0-9_-]{1,80}$/.test(id) ||
    id.startsWith('exp_') ||
    typeof title !== 'string'
  )
    throw Error('无效 ID 或标题')
  return {
    metadata: meta,
    id,
    title,
    file,
    body,
    tags: lines(meta.tags),
    related: lines(meta.related),
    entries: lines(meta.entries),
    dates: lines(meta.dates),
    digest: hash(text),
  }
}

export function render(p: Page) {
  const { id, title, tags, entries, related, dates } = p
  return (
    '---\n' +
    stringify({ ...p.metadata, id, title, tags, entries, related, dates }) +
    '---\n\n' +
    p.body.trim() +
    '\n'
  )
}

export function fresh(file: string, title: string): Page {
  return page(file, '# ' + title + '\n')
}

export class Library {
  readonly pages = new Map<string, Page>()
  readonly errors: string[] = []
  private readonly byFile = new Map<string, Page>()
  constructor(readonly root: string) {
    this.sync()
  }
  sync(rebuild = false) {
    if (rebuild) this.byFile.clear()
    const next = new Map<string, Page>()
    const ids = new Map<string, Page>()
    this.errors.length = 0
    const walk = (prefix: string) => {
      for (const item of readdirSync(join(this.root, prefix), { withFileTypes: true })) {
        if (item.name.startsWith('.') || item.isSymbolicLink()) continue
        const file = prefix + item.name
        if (item.isDirectory()) {
          if (prefix || ['journal', 'episodes', 'semantic', 'goals', 'reviews'].includes(item.name))
            walk(file + '/')
          continue
        }
        if (!item.isFile() || !file.endsWith('.md') || ['README.md', 'INDEX.md'].includes(file)) continue
        const text = readFileSync(join(this.root, file), 'utf8')
        const old = this.byFile.get(file)
        let p
        try {
          p = old?.digest === hash(text) ? old : page(file, text)
        } catch {
          this.errors.push('元数据错误 ' + file)
          continue
        }
        if (ids.has(p.id)) {
          this.errors.push('重复 ID ' + p.id + ' ' + file)
          continue
        }
        ids.set(p.id, p)
        next.set(file, p)
      }
    }
    walk('')
    this.byFile.clear()
    this.pages.clear()
    for (const [file, p] of next) {
      this.byFile.set(file, p)
      this.pages.set(p.id, p)
    }
  }

  read(id: string) {
    const p = this.pages.get(id)
    if (!p) throw Error('未找到笔记')
    return {
      ...p,
      backlinks: [...this.pages.values()].filter((x) => x.related.includes(id)).map((x) => x.id),
    }
  }
}
