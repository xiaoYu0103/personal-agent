import { execFileSync } from 'node:child_process'

export type Snapshot = { revision: string; files: Record<string, string> }

// Only the published tree. Never follow working-tree links, include uncommitted
// edits, or expose refs/brain, runtime files, git metadata or caller-supplied paths.
export function snapshot(vault: string): Snapshot {
  const git = (args: string[], input?: string) =>
    execFileSync('git', ['--no-replace-objects', '--git-dir=.git', ...args], {
      cwd: vault,
      input,
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_TERMINAL_PROMPT: '0' },
    })
  const revision = git(['rev-parse', '--verify', 'HEAD']).toString().trim()
  const entries = git(['ls-tree', '-rz', revision])
    .toString()
    .split('\0')
    .flatMap((line) => {
      const m = /^100(?:644|755) blob ([a-f0-9]+)\t([^\x00-\x1f\\:]+\.md)$/.exec(line)
      if (!m) return []
      const [, oid, file] = m
      if (file.split('/').some((p) => p.startsWith('.'))) return []
      if (/^(README|INDEX|AGENTS)\.md$/i.test(file)) return []
      if (file.includes('/') && !/^(journal|episodes|semantic|reviews|goals)\//.test(file))
        return []
      return [{ oid, file }]
    })
  const files: Record<string, string> = {}
  const data = git(['cat-file', '--batch'], entries.map((e) => e.oid + '\n').join(''))
  let offset = 0
  for (const { oid, file } of entries) {
    const end = data.indexOf(10, offset)
    const [hash, type, size] = data.toString('ascii', offset, end).split(' ')
    if (hash !== oid || type !== 'blob' || !/^\d+$/.test(size)) throw Error('记忆版本读取失败')
    offset = end + 1 + Number(size)
    files[file] = data.toString('utf8', end + 1, offset)
    offset++
  }
  return { revision, files }
}
