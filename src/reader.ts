/** Use the pinned Harness's own tool schemas, rendering, edits and stale guards.
 * Restrict their local providers before registration. Never enable unrestricted
 * profile tools alongside these scoped instances. */
import type { Context } from '@deepseek-ai/cordis'
import { appendFileSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { createRequire } from 'node:module'
import { bash } from './native.js'
import { scoped } from './workspace.js'
import { evidence } from './evidence.js'
import type { Snapshot } from './snapshot.js'

export const name = 'personal-markdown-reader'
export const inject = ['tools', 'systemPrompt', 'fs']
type Execution = { host?: unknown; signal: AbortSignal }
type Args = {
  file_path: string
  command: string
  workdir?: string
  timeoutMs?: number
  signal?: AbortSignal
}
type NativeTool = {
  name: string
  execute: (
    args: Args,
    exec: Execution,
  ) => Promise<{
    lines?: { text: string }[]
    stdout?: { text: string }
    exitCode?: number
  }>
}
type Target = { targetKey: string }
type Backend = {
  resolve: (path: string) => Promise<Target>
  processPath: (t: Target) => string
  stat: Function
  readText: Function
  streamText: Function
  writeText: Function
  editText: Function
}
export function apply(ctx: Context) {
  const dir = process.env.BRAIN_WORKSPACE!
  const root = join(dir, 'memory')
  const dream = process.env.BRAIN_DREAM_REVISION !== undefined
  const { files, revision } = JSON.parse(readFileSync(join(dir, 'snapshot.json'), 'utf8')) as Snapshot
  if (dream && revision !== process.env.BRAIN_DREAM_REVISION) throw Error('整理基线变化')
  const native = createRequire(process.argv[1])
  const backend = (ctx as unknown as { fs: Backend }).fs
  const policy = { mode: 'workspace-write', workspaceRoot: root }
  const fs = {
    async resolve(path: string) {
      const file = scoped(root, path)
      const target = await backend.resolve(file)
      if (target.targetKey !== file) throw Error('文件路径不匹配')
      return target
    },
    processPath: (t: Target) => backend.processPath(t),
    stat: backend.stat.bind(backend),
    readText: backend.readText.bind(backend),
    streamText: backend.streamText.bind(backend),
    ...Object.fromEntries(
      ['writeText', 'editText'].map((method) => [
        method,
        (t: Target, data: unknown, intent: unknown, signal: AbortSignal) => {
          if (!dream) throw Error('问答只读')
          scoped(root, t.targetKey, true)
          return backend[method as 'writeText' | 'editText'](t, data, intent, signal, policy)
        },
      ]),
    ),
  }
  const shell = {
    resolve: (request: Args) => ({ ...request, workdir: request.workdir ?? root }),
    execute: (spec: Args) => ({
      result: () => bash(dir, dream, spec.command, spec.workdir, spec.timeoutMs, spec.signal),
    }),
  }
  let tail = Promise.resolve()
  const tools = {
    register(tool: NativeTool) {
      if (!['read', 'bash', ...(dream ? ['write', 'edit'] : [])].includes(tool.name))
        throw Error('工具配置越界')
      const registry = (ctx as unknown as { tools: { register: (tool: NativeTool) => unknown } }).tools
      return registry.register({
        ...tool,
        execute(args, exec) {
          const next = tail.then(async () => {
            if (exec.host !== undefined || exec.signal.aborted) throw Error('拒绝外部执行或取消的请求')
            const result = await tool.execute(args, exec)
            const file = tool.name === 'read' ? relative(root, scoped(root, args.file_path)) : undefined
            const text = result.lines?.map((x) => x.text).join('\n') ?? result.stdout?.text ?? ''
            const { sources, covered } = evidence(files, text, file)
            appendFileSync(
              join(dir, 'trace'),
              JSON.stringify({
                command: tool.name,
                input: args.command ?? args.file_path,
                revision,
                exitCode: result.exitCode ?? 0,
                sources,
                ...(dream ? { covered } : {}),
              }) + '\n',
            )
            return result
          })
          tail = next.then(
            () => {},
            () => {},
          )
          return next
        },
      })
    },
  }
  const scope = {
    tools,
    fs,
    shell,
    shellEnv: { collect: () => ({}) },
    workingDirectory: { ensure: async () => root },
    systemPrompt: (ctx as unknown as { systemPrompt: unknown }).systemPrompt,
    inject: () => {},
    emit: ctx.emit.bind(ctx),
    waterfall: ctx.waterfall.bind(ctx),
  }
  native('@deepseek-ai/dsh-tool-bash').apply(scope, { enableRunInBackground: false })
  native('@deepseek-ai/dsh-tool-fs').apply(scope, {
    read: true,
    readImage: false,
    write: dream,
    edit: dream,
    applyPatch: false,
    readLimit: 2000,
    readMaxLineLength: 8192,
    readMaxBytes: 48000,
    readStreamMinSize: 65536,
  })
}
