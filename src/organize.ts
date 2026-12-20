/** Offline batch renderer. All untrusted text stays in quoted Markdown paragraphs. */
import { blocks, parseBlock } from './history.js'
import { fresh, hash, render, type Entry, type Library, type Page } from './library.js'

export function monday(date: string) {
  const d = new Date(date + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7))
  return d.toISOString().slice(0, 10)
}
export const journalPath = (date: string) => 'journal/' + date.replaceAll('-', '/') + '.md'
export const weekPath = (date: string) => 'reviews/' + monday(date) + '.md'

function append(p: Page, e: Entry, summary: boolean) {
  if (p.entries.includes(e.id)) return
  p.entries.push(e.id)
  if (e.tag && !p.tags.includes(e.tag)) p.tags.push(e.tag)
  if (!p.dates.includes(e.date)) p.dates.push(e.date)
  if (e.related && !p.related.includes(e.related)) p.related.push(e.related)
  const content = summary
    ? e.text.slice(0, 120).replace(/\s+/g, ' ') + (e.text.length > 120 ? '…' : '')
    : e.text
  p.body +=
    '\n\n## ' +
    e.date +
    ' · ' +
    e.title +
    '\n\n> ' +
    content.split(/\r?\n/).join('\n> ') +
    '\n\n来源 ' +
    e.source +
    ' · ' +
    e.id
}

/** Withdraw from generated views, preserving unrelated paragraphs and immutable Git history. */
export function withdraw(library: Library, id: string) {
  if (library.errors.length) throw Error('请先修复记忆库元数据')
  const edits = new Map<string, string>()
  for (const page of library.pages.values()) {
    if (!page.entries.includes(id)) continue
    const p = structuredClone(page)
    const parts = blocks(p)
    if (!parts.some((x) => parseBlock(x)?.id === id)) {
      if (!p.file.startsWith('reviews/batch_')) throw Error('已手动改写，无法安全撤回')
      p.body = '# 复盘已撤回'
      p.entries = []
    } else {
      p.body = parts
        .map((x) => {
          const e = parseBlock(x)
          return e?.id === id ? e.rest : x
        })
        .join('\n\n')
        .trim()
      p.entries = p.entries.filter((x) => x !== id)
    }
    for (const k of ['entryTags', 'replaces'])
      if (p.metadata[k]) delete (p.metadata[k] as Record<string, string>)[id]
    if (!p.entries.length) {
      p.tags = []
      p.dates = []
      p.related = []
      if (p.body === '# ' + p.title) {
        p.title = '已撤回'
        p.body = '# 已撤回'
      }
    }
    edits.set(p.file, render(p))
  }
  if (!edits.size) throw Error('找不到已发布记录')
  return edits
}

export function organize(library: Library, entries: Entry[]) {
  if (library.errors.length) throw Error('请先修复记忆库元数据')
  const edits = new Map<string, Page>()
  function open(file: string, title: string) {
    const id = fresh(file, title).id
    const previous = library.pages.get(id) ?? [...library.pages.values()].find((p) => p.file === file)
    const p = edits.get(id) ?? structuredClone(previous ?? fresh(file, title))
    if (p.title === '已撤回' && p.entries.length === 0) {
      p.title = title
      p.body = '# ' + title
    }
    edits.set(id, p)
    return p
  }
  for (const e of entries) {
    const journal = open(journalPath(e.date), e.date + ' 日记')
    append(journal, e, false)
    journal.metadata.layer = 'journal'
    if (e.replaces)
      journal.metadata.replaces = {
        ...(journal.metadata.replaces as Record<string, string>),
        [e.id]: e.replaces,
      }
    journal.metadata.entryTags = {
      ...(journal.metadata.entryTags as Record<string, string>),
      [e.id]: e.tag,
    }
    const summary = open(weekPath(e.date), monday(e.date) + ' 周回顾')
    append(summary, e, true)
    summary.metadata.layer = 'week'
    if (!summary.related.includes(journal.id)) summary.related.push(journal.id)
    const folder = (
      { knowledge: 'semantic', episode: 'episodes', goal: 'goals' } as Record<string, string>
    )[e.kind]
    if (folder || e.kind === 'core') {
      const file = e.kind === 'core' ? 'MEMORY.md' : folder + '/' + hash(e.title).slice(0, 16) + '.md'
      const topic = open(file, e.kind === 'core' ? '核心记忆' : e.title)
      append(topic, e, false)
      if (!topic.related.includes(journal.id)) topic.related.push(journal.id)
    }
  }
  return new Map([...edits.values()].map((p) => [p.file, render(p)]))
}
