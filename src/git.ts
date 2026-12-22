/** Candidate trees use their own Git index and refs. Publishing only fast-forwards a clean branch. */
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

export class Versions {
  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (!existsSync(join(dir, '.git'))) {
      if (readdirSync(dir).length) throw Error('记忆库不是 Git 仓库，拒绝接管已有文件')
      this.git(['init', '-b', 'main'])
      writeFileSync(join(dir, 'MEMORY.md'), '# 核心记忆\n')
      this.git(['add', '--', 'MEMORY.md'])
      this.git(['commit', '-m', '初始化空白记忆库', '--only', '--', 'MEMORY.md'])
    }
    if (realpathSync.native(this.git(['rev-parse', '--show-toplevel'])) !== realpathSync.native(dir))
      throw Error('仓库根目录不匹配')
    this.head()
  }

  private git(args: string[], input?: string, index?: string) {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' } as NodeJS.ProcessEnv
    for (const key of [
      'GIT_DIR',
      'GIT_WORK_TREE',
      'GIT_INDEX_FILE',
      'GIT_COMMON_DIR',
      'GIT_OBJECT_DIRECTORY',
    ])
      delete env[key]
    if (index) env.GIT_INDEX_FILE = index
    return execFileSync(
      'git',
      [
        '-c',
        'user.name=Personal Agent',
        '-c',
        'user.email=brain@localhost',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.autocrlf=false',
        '-c',
        process.platform === 'win32' ? 'core.hooksPath=NUL' : 'core.hooksPath=/dev/null',
        ...args,
      ],
      {
        cwd: this.dir,
        env,
        input,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
        maxBuffer: 16 * 1024 * 1024,
      },
    ).trimEnd()
  }

  head() {
    try {
      return this.git(['rev-parse', '--verify', 'HEAD'])
    } catch {
      throw Error('已有记忆仓库需要先确认并提交初始版本')
    }
  }

  clean() {
    if (this.git(['status', '--porcelain', '--untracked-files=all']))
      throw Error('记忆库有人工改动，请先检查并独立提交')
    return this.git(['symbolic-ref', 'HEAD'])
  }

  draft(id: string, base: string, documents: ReadonlyMap<string, string | null>) {
    const temp = mkdtempSync(join(tmpdir(), 'brain-index-'))
    const index = join(temp, 'index')
    try {
      this.git(['read-tree', base], undefined, index)
      for (const [file, body] of documents) {
        if (body === null) {
          this.git(['update-index', '--force-remove', '--', file], undefined, index)
          continue
        }
        const blob = this.git(['hash-object', '-w', '--stdin'], body)
        this.git(['update-index', '--add', '--cacheinfo', '100644', blob, file], undefined, index)
      }
      const tree = this.git(['write-tree'], undefined, index)
      const commit = this.git(['commit-tree', tree, '-p', base, '-m', '整理记忆 ' + id])
      this.git(['update-ref', 'refs/brain/' + id, commit])
      return commit
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  }

  changedLogs(base: string | undefined, head: string) {
    if (base) this.git(['merge-base', '--is-ancestor', base, head])
    const names = base
      ? this.git(['diff', '--no-renames', '--name-only', '-z', base, head, '--', 'journal/'])
      : this.git(['ls-tree', '-r', '-z', '--name-only', head, '--', 'journal/'])
    return names.split('\0').filter(Boolean)
  }

  diff(base: string, output: string) {
    return this.git(['diff', '--no-ext-diff', '--no-textconv', base, output, '--'])
  }

  publish(branch: string, base: string, output: string) {
    if (this.clean() !== branch || this.head() !== base)
      throw Error('输入版本已改变，请放弃候选并重新整理')
    this.git(['merge', '--ff-only', '--no-overwrite-ignore', '--no-edit', output])
    if (this.head() !== output) throw Error('发布版本不符')
  }

  contains(branch: string, output: string) {
    return this.git(['for-each-ref', '--format=%(refname)', '--contains', output, branch])
      .split('\n')
      .includes(branch)
  }
}
