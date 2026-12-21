// One disposable process per command. No host shell, environment inheritance,
// network provider or OS filesystem adapter. The parent passes only Markdown.
import { readFileSync } from 'node:fs'
import type { Snapshot } from './snapshot.js'
import { Bash, InMemoryFs } from 'just-bash/browser'
const { files, command }: Snapshot & { command: string } = JSON.parse(readFileSync(0, 'utf8'))
const fs = new InMemoryFs()
const seen = new Set<string>()
for (const [path, text] of Object.entries(files)) {
  fs.writeFileLazy('/brain/' + path, () => {
    seen.add(path)
    return text
  })
}
const bash = new Bash({ fs, cwd: '/brain', executionLimitProfile: 'hardened' })
const deny = async (): Promise<never> => {
  throw Error('只读记忆库')
}
for (const op of [
  'writeFile',
  'appendFile',
  'rm',
  'mkdir',
  'chmod',
  'symlink',
  'link',
  'mv',
  'cp',
  'createExclusive',
] as const)
  fs[op] = deny
const { stdout, stderr, exitCode } = await bash.exec(command).catch(() => ({
  stdout: '',
  stderr: '命令执行失败，请使用只读命令。',
  exitCode: 1,
}))
const raw = stdout + stderr
const text = raw.length > 48000 ? raw.slice(0, 48000) + '\n[输出已截断，请分段读取]' : raw
// Attribute matching output lines, not every file opened by a recursive search.
// Do not count front matter or the auto-generated navigation as evidence.
const sources = new Set<string>()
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
for (const file of seen) {
  const body = files[file]
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
    .replace(/<!-- brain:begin -->[\s\S]*?<!-- brain:end -->/, '')
  const refs = new Map<string, string>()
  for (const block of body.split(/(?=^## \d{4}-\d\d-\d\d · )/m)) {
    const id = /^来源 \S+ · (exp_[a-f0-9-]+)[ \t]*\r?$/m.exec(block)?.[1]
    const ref = id ? file + '#' + id : file
    for (const line of block.split(/\r?\n/)) {
      if (!line.trim() || /^#+ /.test(line)) continue
      if (!visible.has(line) && !matched.get(file)?.has(line)) continue
      // A repeated line alone cannot identify an individual event.
      refs.set(line, refs.has(line) && refs.get(line) !== ref ? file : ref)
    }
  }
  for (const ref of refs.values()) sources.add(ref)
}
process.stdout.write(JSON.stringify({ text, exitCode, sources: [...sources] }))
