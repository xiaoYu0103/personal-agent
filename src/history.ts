/** Reconstruct events from their journal paragraphs. Copies in rollups never count as independent evidence. */
import { fresh, type Library, type Entry, type Page } from './library.js'

export type Filters = {
  date: string
  tag: string
  from: string
  to: string
  input: string
  limit: number
}
type Fact = {
  id: string
  title: string
  date: string
  tag: string
  text: string
  page: string
  status: string
  source: string
  refs: string[]
  replaces: string
  position: string
}
const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
export const fingerprint = (e: { title: string; date: string; tag: string; text: string }) =>
  JSON.stringify([e.date, e.tag, e.title, norm(e.text)])
const journal = (p: Page) =>
  p.file.startsWith('journal/') ||
  p.metadata.layer === 'journal' ||
  (p.dates.length === 1 && p.id === fresh('journal/' + p.dates[0].replaceAll('-', '/') + '.md', '').id)
export const blocks = (p: Page) => p.body.split(/(?=^## \d{4}-\d\d-\d\d · )/m)
export function parseBlock(block: string) {
  const head = /^## (\d{4}-\d\d-\d\d) · (.*)\r?\n/.exec(block)
  const origin = /^来源 (\S+) · (exp_[\da-f-]+)[ \t]*\r?$/m.exec(block)
  if (!head || !origin) return
  return {
    date: head[1],
    title: head[2],
    source: origin[1],
    id: origin[2],
    text: block.slice(head[0].length, origin.index).replace(/^> /gm, '').trim(),
    rest: block.slice(origin.index + origin[0].length).trim(),
  }
}
export function facts(lib: Pick<Library, 'pages'>, pending: Entry[], manual: boolean) {
  const rows: Fact[] = []
  for (const p of lib.pages.values()) {
    const primary = journal(p)
    const free: string[] = []
    for (const block of blocks(p)) {
      const e = parseBlock(block)
      if (!e) {
        free.push(block)
        continue
      }
      if (e.rest) free.push(e.rest)
      if (!primary || !p.entries.includes(e.id)) continue
      const tag = (p.metadata.entryTags as Record<string, string> | undefined)?.[e.id] ?? ''
      const replaces = (p.metadata.replaces as Record<string, string> | undefined)?.[e.id] ?? ''
      rows.push({
        ...e,
        page: p.id,
        status: 'published',
        refs: [e.id],
        tag,
        replaces,
        position: 'event',
      })
    }
    if (!manual) continue
    const text = free
      .join('\n')
      .replace(/<!-- brain:begin -->[\s\S]*?<!-- brain:end -->/g, '')
      .replace(/^# .*$/m, '')
      .trim()
    if (!text && p.entries.length) continue
    if (p.file === 'MEMORY.md' && !text.replace(/<!--[\s\S]*?-->|^#+ .*$/gm, '').trim()) continue
    if (p.title === '已撤回' || p.title === '复盘已撤回') continue
    rows.push({
      id: p.id,
      title: p.title,
      text,
      date: p.dates.length === 1 ? p.dates[0] : '',
      tag: p.entries.length ? '' : p.tags.join('\n'),
      page: p.id,
      status: 'note',
      source: p.id,
      refs: [p.id],
      replaces: '',
      position: 'note',
    })
  }
  for (const e of pending)
    if (e.kind !== 'withdraw')
      rows.push({
        ...e,
        refs: [e.id],
        page: '',
        status: 'pending',
        replaces: e.replaces || '',
        position: 'pending',
      })
  const unique = new Map<string, Fact>()
  for (const row of rows) {
    const k = row.status === 'note' ? row.id : fingerprint(row)
    const prior = unique.get(k)
    if (prior) {
      prior.refs.push(row.id)
      continue
    }
    unique.set(k, row)
  }
  const all = [...unique.values()].reverse().sort((a, b) => b.date.localeCompare(a.date))
  const replaced = new Set(
    all
      .filter((x) => x.status === 'published')
      .map((x) => x.replaces)
      .filter(Boolean),
  )
  for (const r of all) if (r.refs.some((id) => replaced.has(id))) r.position = 'superseded'
  return all
}
function select(lib: Library, f: Filters, pending: Entry[], manual: boolean) {
  if (f.from > f.to) throw Error('日期范围反向')
  return facts(lib, pending, manual).filter(
    (e) =>
      (!f.tag || e.tag.split('\n').includes(f.tag)) &&
      (!f.date || e.date === f.date) &&
      (f.from === '0001-01-01' || e.date >= f.from) &&
      (f.to === '9999-12-31' || (!!e.date && e.date <= f.to)),
  )
}
export function history(lib: Library, f: Filters) {
  const rows = select(lib, f, [], false).filter((r) =>
    norm(r.title + ' ' + r.text).includes(norm(f.input)),
  )
  const seen = new Set<string>()
  const hits = rows.slice(0, f.limit).map((r) => {
    const key = r.tag + '\n' + r.title
    const position =
      r.position === 'superseded'
        ? 'superseded'
        : r.title === '记录'
          ? 'event'
          : seen.has(key)
            ? 'earlier'
            : 'latest-in-range'
    seen.add(key)
    return {
      date: r.date,
      title: r.title,
      summary: r.text.slice(0, 400),
      page: r.page,
      source: r.id,
      refs: r.refs,
      position,
    }
  })
  return { total: rows.length, hits, errors: lib.errors }
}

/** Literal offline lookup. Natural language questions go to the DSH reader. */
export function retrieve(lib: Library, f: Filters, pending: Entry[]) {
  const query = norm(f.input)
  const hits = select(lib, f, pending, true)
    .filter(
      (r) =>
        r.position !== 'superseded' && [r.title, r.tag, r.text].some((x) => norm(x).includes(query)),
    )
    .slice(0, f.limit)
    .map((r) => {
      const offset = Math.max(0, norm(r.text).indexOf(query) - 60)
      return {
        id: r.id,
        title: r.title,
        summary: r.text.slice(offset, offset + 240),
        dates: r.date ? [r.date] : [],
        status: r.status,
        position: r.position,
        refs: r.refs,
        page: r.page,
      }
    })
  return { mode: 'literal', hits, errors: lib.errors }
}
