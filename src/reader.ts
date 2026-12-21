import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { endpoint } from './paths.js'
import type { Snapshot } from './snapshot.js'

export const name = 'personal-markdown-reader'
export const inject = ['tools']

async function published(signal: AbortSignal): Promise<Snapshot> {
  const { port, token } = JSON.parse(readFileSync(endpoint, 'utf8'))
  const r = await fetch('http://127.0.0.1:' + port + '/snapshot', {
    method: 'POST',
    redirect: 'error',
    signal,
    headers: { Authorization: 'Bearer ' + token },
  })
  if (!r.ok) throw Error('无法读取已发布的记忆快照')
  return (await r.json()) as Snapshot
}

export function runShell(snapshot: Snapshot, command: string) {
  const worker = fileURLToPath(new URL('./shell-worker.mjs', import.meta.url))
  const result = spawnSync(
    process.execPath,
    ['--max-old-space-size=256', '--permission', '--allow-fs-read=' + worker, worker],
    {
      input: JSON.stringify({ ...snapshot, command }),
      env: { TZ: process.env.TZ },
      timeout: 10000,
      killSignal: 'SIGKILL',
      encoding: 'utf8',
      windowsHide: true,
    },
  )
  if (result.status !== 0) throw Error('隔离 Shell 执行失败或超时')
  return JSON.parse(result.stdout) as { text: string; exitCode: number; sources: string[] }
}

export function apply(ctx: Context) {
  let data: Promise<Snapshot> | undefined
  ctx.tools.register(
    defineTool({
      name: 'memory_bash',
      description:
        '在只读的 /brain 记忆快照执行 Bash，支持 ls、tree、cat、rg、grep、find、head、tail、sed、awk、管道等。每次从 /brain 开始。无网络和宿主机访问。',
      parameters: { command: { type: 'string', required: true, description: 'Bash 命令' } },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute({ command }, exec) {
        const view = await (data ??= published(exec.signal))
        const { text, exitCode, sources } = runShell(view, command)
        process.stderr.write(
          'BRAIN_TRACE ' +
            JSON.stringify({
              command: 'bash',
              input: command,
              revision: view.revision,
              exitCode,
              sources,
            }) +
            '\n',
        )
        return text + '\n[exit ' + exitCode + ']'
      },
    }),
  )
}
