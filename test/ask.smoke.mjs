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
              name: 'memory_bash',
              arguments: JSON.stringify({ command: commands[calls.length - 1] }),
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
    'plan.js',
    'paths.js',
    'reader.js',
    'shell-worker.mjs',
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
  assert.equal(
    (await fetch('http://127.0.0.1:' + port + '/snapshot', { method: 'POST' })).status,
    403,
  )
  const cli = (...args) => JSON.parse(run('dist/cli.js', ...args))
  cli('remember', 'draft-private', '--key', 'private', '--review', '--date', '2026-12-21')
  cli('dream')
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
  assert.deepEqual(calls[0].tools, ['memory_bash'])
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
  commands = ['ls journal']
  const empty = await ask()
  assert.deepEqual(empty.sources, [])
  assert.match(empty.answer, /未找到足够/)
} finally {
  if (host && host.exitCode === null) {
    const exit = once(host, 'exit')
    host.kill()
    await exit
  }
  api.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
}
