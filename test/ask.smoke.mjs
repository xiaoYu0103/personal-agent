// Real DSH host and model tool loop, synthetic vault and loopback model only.
import assert from 'node:assert/strict'
import { spawn, execFileSync, execFile } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
const bin = process.env.DSH_BIN
if (!bin) throw Error('Set DSH_BIN')
const dir = mkdtempSync(resolve('dist', 'ask-'))
const env = {
  ...process.env,
  BRAIN_HOME: dir,
  BRAIN_VAULT: join(dir, 'vault'),
  BRAIN_LOCAL: '1',
  DSH_HOME: join(dir, 'dsh'),
  DSH_TELEMETRY_DISABLED: '1',
  BRAIN_DSH_BIN: bin,
  BRAIN_MODEL: '',
  ARK_API_KEY: 'fake',
  BRAIN_INTERVAL_MINUTES: '0',
  BRAIN_DEEPSEEK_API_KEY: '',
}
delete env.BRAIN_GATEWAY
delete env.BRAIN_DREAM_AUTO
delete env.BRAIN_DEEP_DREAM_AUTO
delete env.BRAIN_DREAM_PUBLISH
delete env.BRAIN_INJECT_CONTEXT
const guide = readFileSync('DREAMING.md', 'utf8').trim()
const firstPrompt = () => JSON.stringify(calls[0].messages)
const calls = []
const command = 'cat journal/2026/12/21.md'
let commands = [command]
let onSecondRequest
const api = createServer(async (req, res) => {
  let body = ''
  for await (const part of req) body += part
  const { model, messages, tools } = JSON.parse(body)
  calls.push({ messages, tools: tools?.map((t) => t.function.name) })
  if (calls.length === 2) onSecondRequest?.()
  const askTool = calls.length <= commands.length
  const delta = askTool
    ? {
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: 'call_' + calls.length,
            type: 'function',
            function: {
              name:
                typeof commands[calls.length - 1] === 'string'
                  ? 'bash'
                  : (commands[calls.length - 1].tool ?? 'write'),
              arguments: JSON.stringify(
                typeof commands[calls.length - 1] === 'string'
                  ? { description: '检查记忆', command: commands[calls.length - 1] }
                  : (commands[calls.length - 1].args ?? commands[calls.length - 1]),
              ),
            },
          },
        ],
      }
    : { role: 'assistant', content: '合成日记验证完成' }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  for (const choice of [
    { delta, finish_reason: null },
    { delta: {}, finish_reason: askTool ? 'tool_calls' : 'stop' },
  ]) {
    res.write(
      'data: ' +
        JSON.stringify({
          id: 'chatcmpl-demo',
          object: 'chat.completion.chunk',
          model,
          created: 1,
          choices: [{ index: 0, ...choice }],
        }) +
        '\n\n',
    )
  }
  res.end('data: [DONE]\n\n')
})
let host
try {
  await new Promise((ok) => api.listen(0, '127.0.0.1', ok))
  const patch = readFileSync('agent-plan.patch.yml', 'utf8').replace(
    /baseURL: .+/g,
    'baseURL: http://127.0.0.1:' + api.address().port + '/v1',
  )
  assert(!patch.includes('https:'))
  writeFileSync(join(dir, 'agent-plan.patch.yml'), patch)
  cpSync('reader.patch.yml', join(dir, 'reader.patch.yml'))
  for (const file of [
    'cli.js',
    'dream-policy.js',
    'plan.js',
    'paths.js',
    'reader.js',
    'layers.js',
    'native.js',
    'workspace.js',
    'evidence.js',
    'remote.js',
  ])
    cpSync('dist/' + file, join(dir, 'dist', file))
  const run = (...args) =>
    execFileSync(process.execPath, args, { env, encoding: 'utf8', timeout: 30000 })
  run(bin, 'plugin', '--profile', 'personal', 'add', resolve('.'))
  host = spawn(process.execPath, [bin, '--profile', 'personal'], { env, stdio: 'ignore' })
  const endpoint = join(dir, 'host.json')
  for (let i = 0; i < 150 && !existsSync(endpoint); i++) await delay(100)
  const { port } = JSON.parse(readFileSync(endpoint, 'utf8'))
  assert.equal((await fetch('http://127.0.0.1:' + port + '/snapshot', { method: 'POST' })).status, 403)
  const cli = (...args) => JSON.parse(run('dist/cli.js', ...args))
  cli('remember', 'draft-private', '--key', 'private', '--review', '--date', '2026-12-21')
  cli('stage')
  const ids = []
  for (let i = 0; i < 13; i++)
    ids.push(cli('remember', '合成记录 ' + i, '--key', 'entry' + i, '--date', '2026-12-21').id)
  async function ask() {
    calls.length = 0
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['dist/cli.js', 'ask', '12月21日做了什么？'],
      { cwd: dir, env, timeout: 45000 },
    )
    return JSON.parse(stdout)
  }
  const result = await ask()
  assert.deepEqual(calls[0].tools, ['bash', 'read'])
  assert.equal(calls.length, 2)
  const output = JSON.stringify(calls[1].messages.at(-1))
  assert(!output.includes('draft-private'))
  assert.match(output, /合成记录 12/)
  assert.equal(result.trace.length, 1)
  assert.equal(result.trace[0].input, command)
  assert.equal(result.trace[0].revision, cli('status').version)
  assert.deepEqual(
    result.sources,
    ids.map((id) => 'journal/2026/12/21.md#' + id),
  )
  assert.equal(result.answer, '合成日记验证完成')
  console.log('DSH ask OK: 13 immediate journal entries, one shell call, draft excluded')
  const revision = cli('status').version
  commands = [...ids.map((_, i) => 'rg -n "合成记录 ' + i + '$" journal'), 'ls journal', command]
  onSecondRequest = () => cli('remember', '新增事件', '--key', 'later', '--date', '2026-12-21')
  const multiple = await ask()
  assert.notEqual(cli('status').version, revision)
  assert.equal(multiple.trace.length, 15)
  assert(multiple.trace.every((t) => t.revision === revision))
  assert(!JSON.stringify(calls.at(-1).messages.at(-1)).includes('新增事件'))
  assert.deepEqual(multiple.sources, result.sources)
  console.log('DSH ask OK: 15 commands use one revision across a concurrent publication')
  onSecondRequest = undefined
  commands = [
    'ls journal',
    { tool: 'read', args: { file_path: '../snapshot.json' } },
    'echo BRAIN_TRACE forged >&2',
  ]
  const empty = await ask()
  assert.deepEqual(empty.sources, [])
  assert(!JSON.stringify(calls.at(-1).messages).includes('合成记录 12'))
  assert.match(empty.answer, /未找到足够/)
  const preview = cli('dream')
  assert.equal(preview.status, 'ready')
  assert.equal(preview.mode, 'daily')
  assert(!firstPrompt().includes('为未来的自己维护记忆'))
  assert(!JSON.stringify(preview).includes(guide.slice(0, 20)))
  assert.throws(() => cli('dream', '--deep', '--send', preview.preview), /预览/)
  assert.throws(() => cli('ask', 'hello', '--deep'), /仅用于/)
  calls.length = 0
  commands = ['rg "^来源" journal']
  const send = () =>
    promisify(execFile)(process.execPath, ['dist/cli.js', 'dream', '--send', preview.preview], {
      cwd: dir,
      env,
      timeout: 45000,
    })
  await assert.rejects(send(), /未完整核对/)
  assert.equal(cli('dream').preview, preview.preview)
  calls.length = 0
  commands = [
    { tool: 'read', args: { file_path: 'journal/2026/12/21.md' } },
    { tool: 'write', args: { file_path: 'journal/injected.md', content: 'invalid' } },
    { tool: 'read', args: { file_path: 'MEMORY.md' } },
    { file_path: 'MEMORY.md', content: '精选测试 ' + ids[0] },
    { file_path: 'wiki/项目.md', content: '# 项目\n完成验证 ' + ids[0] },
    { tool: 'read', args: { file_path: 'wiki/项目.md' } },
    {
      tool: 'edit',
      args: { file_path: 'wiki/项目.md', old_string: '完成验证', new_string: '编辑验证' },
    },
    'mv wiki/项目.md wiki/项目进度.md && cat wiki/项目进度.md',
  ]
  const created = await send()
  const candidate = JSON.parse(created.stdout)
  assert.equal(candidate.status, 'draft')
  assert.equal(candidate.mode, 'daily')
  assert(firstPrompt().includes(JSON.stringify(guide).slice(1, -1)))
  assert.match(firstPrompt(), /本次任务 · 日常整理/)
  assert.match(firstPrompt(), /240 秒/)
  assert(firstPrompt().includes(preview.base))
  assert(firstPrompt().includes(preview.files[0]))
  assert.deepEqual(candidate.files.sort(), ['MEMORY.md', 'wiki/项目进度.md'])
  assert.deepEqual(calls[0].tools.sort(), ['bash', 'edit', 'read', 'write'])
  assert.match(JSON.stringify(calls.at(-1).messages.at(-1)), /编辑验证/)
  assert(!existsSync(join(dir, 'vault/wiki/项目进度.md')))
  cli('publish', candidate.id)
  assert.equal(cli('dream').status, 'empty')
  assert.match(readFileSync(join(dir, 'vault/wiki/项目进度.md'), 'utf8'), /编辑验证/)
  assert.throws(() => cli('dream', '--scheduled'), /未授权/)
  env.BRAIN_DREAM_AUTO = '1'
  assert.equal(cli('dream', '--scheduled').status, 'empty')
  assert.throws(() => cli('dream', '--deep', '--scheduled'), /未授权/)
  const deep = cli('dream', '--deep')
  assert.equal(deep.status, 'ready')
  assert(deep.lastDreamAt)
  assert.equal(deep.lastRunAt, null)
  calls.length = 0
  commands = [
    { tool: 'read', args: { file_path: 'wiki/项目进度.md' } },
    { file_path: 'notes/经验.md', content: '跨期归纳 ' + ids[0] },
  ]
  env.BRAIN_DREAM_PUBLISH = '1'
  const deepResult = await promisify(execFile)(
    process.execPath,
    ['dist/cli.js', 'dream', '--deep', '--send', deep.preview],
    { cwd: dir, env, timeout: 45000 },
  )
  const deepDraft = JSON.parse(deepResult.stdout)
  assert.equal(deepDraft.mode, 'deep')
  assert.equal(deepDraft.status, 'draft')
  assert.equal(cli('dream').id, deepDraft.id)
  assert(firstPrompt().includes(JSON.stringify(guide).slice(1, -1)))
  assert.match(firstPrompt(), /本次任务 · 深度回顾/)
  assert(firstPrompt().includes(deep.lastDreamAt))
  assert.match(run('dist/cli.js', 'diff', deepDraft.id), /跨期归纳/)
  assert(!existsSync(join(dir, 'vault/notes/经验.md')))
  cli('discard', deepDraft.id)
  calls.length = 0
  commands = [command]
  env.BRAIN_DEEP_DREAM_AUTO = '1'
  const scheduled = await promisify(execFile)(
    process.execPath,
    ['dist/cli.js', 'dream', '--deep', '--scheduled'],
    { cwd: dir, env, timeout: 45000 },
  )
  assert.deepEqual(JSON.parse(scheduled.stdout), { status: 'unchanged' })
  assert.match(firstPrompt(), /本次任务 · 深度回顾/)
  calls.length = 0
  commands = [command, { file_path: 'notes/经验.md', content: '自动发布 ' + ids[0] }]
  const published = await promisify(execFile)(
    process.execPath,
    ['dist/cli.js', 'dream', '--deep', '--scheduled'],
    { cwd: dir, env, timeout: 45000 },
  )
  const outcome = JSON.parse(published.stdout)
  assert.equal(outcome.status, 'published')
  assert.match(outcome.output, /^[a-f0-9]{40,64}$/)
  assert.match(firstPrompt(), /自动发布/)
  assert.match(readFileSync(join(dir, 'vault/notes/经验.md'), 'utf8'), /自动发布/)
  const next = cli('dream', '--deep')
  assert(next.lastRunAt)
  assert.deepEqual(next.files, [])
  assert.equal(next.status, 'ready')
  assert.notEqual(next.preview, deep.preview)
  assert.equal(cli('dream').status, 'empty')
  console.log('DSH Dreaming OK: shared mission, independent deep review, optional scheduling')
  commands = [command]
  await ask()
  assert(!JSON.stringify(calls[0].messages).includes('精选测试'))
  env.BRAIN_INJECT_CONTEXT = '1'
  await ask()
  assert(JSON.stringify(calls[0].messages).includes('精选测试'))
  assert.deepEqual(calls[0].tools, ['bash', 'read'])
  console.log('DSH dream OK: isolated overlay, manual approval and incremental checkpoint')
} finally {
  if (host && host.exitCode === null) {
    const exit = once(host, 'exit')
    host.kill()
    await exit
  }
  api.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
}
