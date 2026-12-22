/** Offline batch renderer. All untrusted text stays in quoted Markdown paragraphs. */
import { blocks, parseBlock } from './history.js'
import { fresh, render, type Entry, type Library, type Page } from './library.js'

export function monday(date: string) {
  const d = new Date(date + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7))
  return d.toISOString().slice(0, 10)
}
export const journalPath = (date: string) => 'journal/' + date.replaceAll('-', '/') + '.md'

function append(p: Page, e: Entry) {
  if (p.entries.includes(e.id)) return
  p.entries.push(e.id)
  if (e.tag && !p.tags.includes(e.tag)) p.tags.push(e.tag)
  if (!p.dates.includes(e.date)) p.dates.push(e.date)
  if (e.related && !p.related.includes(e.related)) p.related.push(e.related)
  p.body +=
    '\n\n## ' +
    e.date +
    ' · ' +
    e.title +
    '\n\n> ' +
    e.text.split(/\r?\n/).join('\n> ') +
    '\n\n来源 ' +
    e.source +
    ' · ' +
    e.id
}

// Retire a dependent page as a whole, keeping its previous revision in Git.
// A curator can restore unaffected material after reviewing the diff.
function invalidate(library: Library, edits: Map<string, string | null>, ids: string[]) {
  if (!ids.length) return
  for (const p of library.pages.values()) {
    if (p.file.startsWith('journal/')) continue
    const text = render(p)
    if (ids.some((id) => text.includes(id)))
      edits.set(p.file, p.file === 'MEMORY.md' ? '# 核心记忆\n' : null)
  }
}

export function withdraw(library: Library, id: string) {
  if (library.errors.length) throw Error('请先修复记忆库元数据')
  const edits = new Map<string, string | null>()
  for (const page of library.pages.values()) {
    if (!page.file.startsWith('journal/') || !page.entries.includes(id)) continue
    const p = structuredClone(page)
    const parts = blocks(p)
    if (!parts.some((x) => parseBlock(x)?.id === id)) {
      throw Error('已手动改写，无法安全撤回')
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
  invalidate(library, edits, [id])
  return edits
}

export function journalEdits(library: Library, entries: Entry[]) {
  if (library.errors.length) throw Error('请先修复记忆库元数据')
  const edits = new Map<string, Page>()
  function open(file: string, title: string) {
    const id = fresh(file, title).id
    const previous = library.pages.get(id) ?? [...library.pages.values()].find((p) => p.file === file)
    if (previous && previous.file !== file) throw Error('日记与已有页面 ID 冲突')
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
    append(journal, e)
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
  }
  const out = new Map<string, string | null>([...edits.values()].map((p) => [p.file, render(p)]))
  invalidate(
    library,
    out,
    entries.flatMap((e) => (e.replaces ? [e.replaces] : [])),
  )
  return out
}
