/** Maintain a small navigational section without replacing hand-written notes. */
import { readFileSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { blocks, facts, parseBlock } from './history.js'
import { page, type Library } from './library.js'

const begin = '<!-- brain:begin -->',
  end = '<!-- brain:end -->'
const section = /<!-- brain:begin -->[\s\S]*?<!-- brain:end -->/
const core = 'MEMORY.md'

export function catalog(lib: Library, changes = new Map<string, string>()) {
  if (lib.errors.length) throw Error('请先修复记忆库元数据')
  const pages = new Map(lib.pages)
  for (const [file, text] of changes) {
    const p = page(file, text)
    pages.set(p.id, p)
  }
  const rows = facts({ pages }, [], true)
  const links: string[] = []
  for (const r of rows) {
    const p = pages.get(r.page)!

    const label = (r.date + ' ' + r.title + ' ' + r.tag).replace(/[\[\]\r\n]/g, ' ').trim()
    const target = p.file + (r.status === 'note' ? '#note' : '#' + r.id)
    links.push(
      '- [' + label + '](' + target + ')' + (r.position === 'superseded' ? ' （历史，已替代）' : ''),
    )
    if (links.length >= 120) break
  }
  const block = [begin, '## 记忆目录', ...links, end].join('\n')
  const existing =
    changes.get(core) ??
    (Array.from(lib.pages.values()).some((p) => p.file === core)
      ? readFileSync(join(lib.root, core), 'utf8')
      : '# 核心记忆\n')
  if (
    existing.split(begin).length !== existing.split(end).length ||
    existing.split(begin).length > 2 ||
    (existing.includes(begin) && !section.test(existing))
  )
    throw Error('MEMORY.md 目录标记异常，请检查')
  const text = existing.includes(begin)
    ? existing.replace(section, () => block)
    : existing.trimEnd() + '\n\n' + block + '\n'
  if (existing !== text) changes.set(core, text)
  return changes
}

/** Only regular Markdown files inside the vault. Never accept filesystem paths from the model. */
export function readMarkdown(root: string, target: string) {
  const [file, id, ...extra] = target.split('#')
  const parts = file.split('/')
  if (
    extra.length ||
    !file.endsWith('.md') ||
    ['README.MD', 'INDEX.MD'].includes(file.toUpperCase()) ||
    (file.toUpperCase() === core.toUpperCase() && file !== core) ||
    parts.some((s) => !s || s.startsWith('.') || /[\\:\0]/.test(s) || /[ .]$/.test(s)) ||
    (parts.length > 1 && !['journal', 'episodes', 'semantic', 'goals', 'reviews'].includes(parts[0]))
  )
    throw Error('只允许读取记忆 Markdown')
  let path = root
  for (const s of parts) {
    path = join(path, s)
    if (lstatSync(path).isSymbolicLink()) throw Error('不允许链接')
  }
  if (!lstatSync(path).isFile()) throw Error('找不到记忆')
  const p = page(file, readFileSync(path, 'utf8'))
  if (file === core && !id) return p.body.match(section)?.[0] ?? '暂无目录，请用 memory_search 查找'
  if (id === 'note') {
    const note = facts({ pages: new Map([[p.id, p]]) }, [], true).find((row) => row.status === 'note')
    if (!note?.text) throw Error('没有手写段落')
    return (note.title + '\n' + note.text).slice(0, 6000)
  }
  if (p.entries.length) {
    if (!id) throw Error('请使用包含记录 ID 的完整地址')
    const e = blocks(p)
      .map(parseBlock)
      .find((e) => e?.id === id)
    if (!e || !p.entries.includes(id)) throw Error('来源不可用')
    return e.date + ' ' + e.title + '\n' + e.text + '\n来源 ' + e.id
  }
  if (id) throw Error('来源不可用')
  return p.body.slice(0, 6000)
}

export function findMarkdown(lib: Library, term: string) {
  const needle = term.trim().toLowerCase()
  if (!needle) throw Error('请提供搜索文本')
  return (
    facts(lib, [], true)
      .filter((r) => [r.text, r.title, r.tag, r.date].some((s) => s.toLowerCase().includes(needle)))
      .slice(0, 18)
      .map((r) =>
        [
          r.date,
          r.title,
          r.position,
          lib.pages.get(r.page)!.file + (r.status === 'note' ? '#note' : '#' + r.id),
        ].join(' '),
      )
      .join('\n') || '无匹配'
  )
}
