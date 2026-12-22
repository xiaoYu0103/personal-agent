// Native pipelines can transform their input. Only attribute verifiable lines,
// never all files in a directory, or the contents of a new draft.
export function evidence(files: Record<string, string>, text: string, readPath?: string) {
  const seen = new Set(readPath ? [readPath] : Object.keys(files))
  // Attribute matching output lines, not every file opened by a recursive search.
  // Do not count front matter or the auto-generated navigation as evidence.
  const sources = new Set<string>()
  const covered: string[] = []
  const visible = new Set<string>()
  const matched = new Map<string, Set<string>>()
  for (const line of text.split(/\r?\n/)) {
    const match = /^(?:\.\/|\/brain\/)?(.+?\.md)[:-](?:\d+[:-])?(.*)$/.exec(line)
    if (match && seen.has(match[1])) {
      const lines = matched.get(match[1]) ?? new Set()
      lines.add(match[2])
      matched.set(match[1], lines)
    } else {
      visible.add(line)
      visible.add(line.replace(/^\d+[:-]/, ''))
    }
  }
  // Unprefixed lines shared by multiple files are ambiguous (e.g. cat + grep).
  const owners = new Map<string, string | null>()
  if (seen.size > 1)
    for (const file of seen)
      for (const line of files[file].split(/\r?\n/)) {
        if (visible.has(line))
          owners.set(line, owners.has(line) && owners.get(line) !== file ? null : file)
      }
  for (const file of seen) {
    const body = files[file]
      .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
      .replace(/<!-- brain:begin -->[\s\S]*?<!-- brain:end -->/, '')
    const refs = new Map<string, string>()
    for (const block of body.split(/(?=^## \d{4}-\d\d-\d\d · )/m)) {
      const id =
        file.startsWith('journal/') && /^来源 \S+ · (exp_[a-f0-9-]+)[ \t]*\r?$/m.exec(block)?.[1]
      const ref = id ? file + '#' + id : file
      // A source hit is useful for ask, but a source line alone cannot
      // establish that Dreaming received the associated event body.
      const lines = block.split(/\r?\n/)
      const displayed = (line: string) => visible.has(line) || matched.get(file)?.has(line)
      if (
        id &&
        lines.some((l) => l.startsWith('> ')) &&
        lines.filter((l) => l.startsWith('> ') || l.startsWith('来源 ')).every(displayed)
      )
        covered.push(ref)
      for (const line of lines) {
        if (!line.trim() || /^#+ /.test(line)) continue
        if ((!visible.has(line) || owners.get(line) === null) && !matched.get(file)?.has(line)) continue
        // A repeated line alone cannot identify an individual event.
        refs.set(line, refs.has(line) && refs.get(line) !== ref ? file : ref)
      }
    }
    for (const ref of refs.values()) sources.add(ref)
  }
  return { sources: [...sources], covered }
}
