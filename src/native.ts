import { spawn } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { join, relative, resolve, dirname } from 'node:path'
import { evidence } from './evidence.js'
import { workspace } from './workspace.js'
import type { Snapshot } from './snapshot.js'

const linux = '/usr/bin/bwrap',
  mac = '/usr/bin/sandbox-exec'
export function runner() {
  if (process.platform === 'darwin' && existsSync(mac)) return mac
  if (process.platform === 'linux' && existsSync(linux)) return linux
  throw Error('缺少受支持的系统隔离器，拒绝直接执行 Bash')
}
function profile(dir: string, dream: boolean) {
  const root = join(dir, 'memory'),
    temp = join(dir, 'scratch')
  const rg = [
    '/opt/homebrew/bin/rg',
    '/usr/local/bin/rg',
    '/Applications/ChatGPT.app/Contents/Resources/rg',
  ].find((p) => existsSync(p))
  const clt = '/Library/Developer/CommandLineTools'
  const path = '/bin:/usr/bin'
  const common = {
    HOME: temp,
    TMPDIR: temp,
    LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8',
    PYTHONDONTWRITEBYTECODE: '1',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
  }
  if (runner() === mac) {
    const params = {
      ROOT: root,
      TMP: temp,
      NOTE: join(root, 'notes'),
      IMPORTED: join(root, 'notes/imported'),
      WIKI: join(root, 'wiki'),
      CORE: join(root, 'MEMORY.md'),
      RG: rg ? realpathSync(rg) : '/usr/bin/rg',
    }
    const ancestors: string[] = []
    for (let p = dir; p !== '/'; p = dirname(p)) ancestors.push(p)
    const meta = ancestors
      .map((p, i) => {
        Object.assign(params, { ['P' + i]: p })
        return '(literal (param "P' + i + '"))'
      })
      .join(' ')
    const policy = `(version 1)(deny default)
 (allow process-exec process-fork sysctl-read)
 (allow signal (target self))
 (allow file-read-metadata ${meta} (literal "/Library") (literal "/Library/Developer") (literal "/usr") (literal "/System") (literal "/dev"))
 (allow file-read* (literal "/") (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random")
 (subpath "/usr/bin") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/bin")
 (subpath "/System/Library") (subpath "/Library/Developer/CommandLineTools")
 (literal (param "RG")) (subpath (param "ROOT")) (subpath (param "TMP")))
 (allow file-write* (literal "/dev/null") (subpath (param "TMP")))
 ${
   dream
     ? `(allow file-write* (subpath (param "NOTE")) (subpath (param "WIKI")) (literal (param "CORE")))
 (deny file-write* (subpath (param "IMPORTED")))`
     : ''
 }
 (deny file-write-create (vnode-type SYMLINK))
 (deny file-link)`
    return {
      args: [...Object.entries(params).flatMap(([k, v]) => ['-D', k + '=' + v]), '-p', policy],
      env: {
        ...common,
        PATH: path.replace('/usr/bin', clt + '/usr/bin:/usr/bin') + (rg ? ':' + dirname(params.RG) : ''),
      },
    }
  }
  // Private PID, IPC and network namespaces. No host /proc, home, runtime,
  // source repository, credentials, agent sockets, or writable system mounts.
  const args = [
    '--unshare-all',
    '--die-with-parent',
    '--new-session',
    '--cap-drop',
    'ALL',
    '--dev',
    '/dev',
    '--tmpfs',
    '/tmp',
  ]
  for (const p of ['/bin', '/lib', '/lib64', '/usr/bin', '/usr/lib', '/usr/lib64', '/usr/share'])
    if (existsSync(p)) args.push('--ro-bind', p, p)
  // Ubuntu's awk is an alternatives link. Mount only the resolved executable.
  args.push('--ro-bind', realpathSync('/usr/bin/awk'), '/tools/awk')
  args.push('--tmpfs', dir, '--ro-bind', root, root, '--bind', temp, temp, '--remount-ro', dir)
  if (dream) {
    for (const name of ['notes', 'wiki', 'MEMORY.md']) {
      const path = join(root, name)
      if (existsSync(path)) args.push('--bind', path, path)
    }
    const imported = join(root, 'notes/imported')
    args.push('--ro-bind', imported, imported)
  }
  return { args, env: { ...common, PATH: '/tools:' + path, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' } }
}

export async function bash(
  dir: string,
  dream: boolean,
  command: string,
  workdir = '.',
  timeout = 10000,
  signal?: AbortSignal,
) {
  const root = join(dir, 'memory'),
    cwd = resolve(root, workdir)
  if (relative(root, cwd).startsWith('..') || realpathSync(cwd) !== cwd) throw Error('工作目录越界')
  const { args, env } = profile(dir, dream)
  if (process.platform === 'linux') args.push('--chdir', cwd, '--')
  const cap = 48000
  const timeoutMs = Math.min(30000, Math.max(1, timeout))
  const startup =
    'ulimit -c 0 -t 10 -f 16384 -n 128 || exit 125; umask 077; exec /bin/bash --noprofile --norc -c "$1"'
  // Separate process group lets cancellation terminate descendants still holding pipes.
  const proc = spawn(
    runner(),
    [...args, '/bin/bash', '--noprofile', '--norc', '-c', startup, 'brain', command],
    { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  let timedOut = false
  const stop = () => {
    if (proc.pid)
      try {
        process.kill(-proc.pid, 'SIGKILL')
      } catch {}
  }
  const timer = setTimeout(() => {
    timedOut = true
    stop()
  }, timeoutMs)
  signal?.addEventListener('abort', stop, { once: true })
  if (signal?.aborted) stop()
  const capture = (s: NodeJS.ReadableStream) => {
    const result = { text: '', truncated: false }
    s.setEncoding('utf8')
    s.on('data', (chunk: string) => {
      const room = cap - result.text.length
      result.text += chunk.slice(0, room)
      if (chunk.length > room) result.truncated = true
    })
    return result
  }
  const stdout = capture(proc.stdout),
    stderr = capture(proc.stderr)
  try {
    const exitCode = await new Promise<number>((ok, fail) => {
      proc.on('error', fail)
      proc.once('exit', stop)
      proc.on('close', (code) => ok(code ?? 125))
    })
    return {
      stdout,
      stderr,
      exitCode,
      signal: proc.signalCode,
      aborted: signal?.aborted ?? false,
      timedOut,
      timeoutMs,
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', stop)
    stop()
  }
}

export async function runShell(view: Snapshot, command: string) {
  const work = workspace(view)
  try {
    const { stdout, stderr, exitCode } = await bash(work.dir, false, command)
    const text =
      stdout.text + stderr.text + (stdout.truncated || stderr.truncated ? '\n[输出已截断]' : '')
    return { text, exitCode, ...evidence(view.files, text) }
  } finally {
    work.close()
  }
}
