/** One fixed SSH operation. Arguments and content travel only on stdin. */
import { spawnSync } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { home } from './paths.js'
const config = join(home, 'remote.json')
export function remoteEnabled() {
  return process.env.BRAIN_LOCAL !== '1' && (existsSync(config) || process.env.BRAIN_REMOTE === '1')
}

export function forward(argv: string[], input: string) {
  const { host } = JSON.parse(readFileSync(config, 'utf8'))
  if (typeof host !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$/.test(host))
    throw Error('无效主机')
  const body = JSON.stringify({ argv, input })
  if (Buffer.byteLength(body) > 32768) throw Error('请求过大')
  const run = spawnSync(
    process.platform === 'win32'
      ? join(process.env.SystemRoot!, 'System32', 'OpenSSH', 'ssh.exe')
      : '/usr/bin/ssh',
    [
      '-F',
      'none',
      '-T',
      '-o',
      'StrictHostKeyChecking=yes',
      '-o',
      'BatchMode=yes',
      '-o',
      'IdentitiesOnly=yes',
      '-o',
      'ClearAllForwardings=yes',
      '-o',
      'ConnectTimeout=8',
      '-i',
      join(homedir(), '.ssh', 'brain_device'),
      'pabrain@' + host,
      'brain-v1',
    ],
    {
      env: Object.fromEntries(
        ['SystemRoot', 'ProgramData', 'USERPROFILE', 'HOME', 'TEMP', 'TMP', 'SSH_AUTH_SOCK', 'LANG'].map(
          (k) => [k, process.env[k]],
        ),
      ),
      input: body,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 280000,
      maxBuffer: 2 * 1024 * 1024,
    },
  )
  if (run.status !== 0)
    throw Error(
      run.status === 255
        ? 'SSH 连接失败，请检查主机指纹和设备授权。'
        : '云端未完成请求。请检查权限、参数、服务状态或审计记录。',
    )
  process.stdout.write(run.stdout)
  if (run.stderr) process.stderr.write(run.stderr)
}

export function decodeRequest(raw: string) {
  const { argv, input } = JSON.parse(raw)
  if (
    !Array.isArray(argv) ||
    !argv.length ||
    argv.length > 32 ||
    argv.some((x) => typeof x !== 'string' || x.includes('\0')) ||
    typeof input !== 'string'
  )
    throw Error('请求格式错误')
  return { argv: argv as string[], input: input as string }
}

const commands = new Set([
  'status',
  'remember',
  'ask',
  'recall',
  'history',
  'read',
  'review',
  'week',
  'plan-review',
])
export function authorize(command: string, options: Record<string, unknown>, input: string) {
  if (options.deep || options.scheduled || !commands.has(command)) throw Error('操作未授权')
  if (command === 'read' && !/^exp_[a-f0-9-]{36}$/.test(input)) throw Error('仅允许按经历 ID 读取')
  if (
    command === 'remember' &&
    !['journal', 'episode', 'knowledge'].includes(String(options.kind ?? 'journal'))
  )
    throw Error('核心编辑需管理员确认')
  if (
    options.limit !== undefined &&
    (!/^\d+$/.test(String(options.limit)) || Number(options.limit) > 20)
  )
    throw Error('单次最多 20 条')
  if (options.send && command !== 'plan-review') throw Error('不允许发送')
}

export async function incoming() {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    size += chunk.length
    if (size > 32768) throw Error('请求过大')
    chunks.push(chunk)
  }
  return decodeRequest(Buffer.concat(chunks).toString())
}
