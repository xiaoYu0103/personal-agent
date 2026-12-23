import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'

const dir = mkdtempSync(resolve('dist', 'probe-'))
const calls = []
let status = 429
const server = createServer(async (req, res) => {
  let body = ''
  for await (const part of req) body += part
  const { model, max_tokens, max_completion_tokens } = JSON.parse(body)
  calls.push([model, req.headers.authorization, max_tokens ?? max_completion_tokens])
  if (model !== 'deepseek-flash' && status) {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        error: { message: status === 429 ? 'rate limit' : 'invalid key', type: 'error' },
      }),
    )
    return
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  for (const item of [
    { choices: [{ index: 0, delta: { role: 'assistant', content: 'ok' }, finish_reason: null }] },
    {
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
    },
  ])
    res.write(
      'data: ' +
        JSON.stringify({
          id: 'chatcmpl-test',
          object: 'chat.completion.chunk',
          model,
          created: 1,
          ...item,
        }) +
        '\n\n',
    )
  res.end('data: [DONE]\n\n')
})
try {
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  for (const f of [
    'dream-policy',
    'plan',
    'workspace',
    'native',
    'layers',
    'evidence',
    'fallback',
    'paths',
    'reflection',
    'ark',
  ])
    cpSync('dist/' + f + '.js', join(dir, 'dist', f + '.js'))
  for (const f of ['agent-plan.patch.yml', 'watch.patch.yml', 'fallback.patch.yml']) {
    const patch = readFileSync(f, 'utf8').replace(
      /baseURL: .+/g,
      'baseURL: http://127.0.0.1:' + server.address().port + '/v1',
    )
    assert(!patch.includes('https:'))
    writeFileSync(join(dir, f), patch)
  }
  const env = {
    ...process.env,
    ARK_API_KEY: 'fake-ark',
    BRAIN_DEEPSEEK_API_KEY: 'fake-backup',
    BRAIN_HOME: dir,
  }
  const run = () =>
    promisify(execFile)(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        "import {planReview} from './dist/plan.js';const r={total:1,hits:[{title:'demo'}]}; console.log(planReview(r,planReview(r).preview).answer)",
      ],
      { cwd: dir, env, timeout: 45000 },
    )
  const result = await run()
  assert.match(result.stdout, /ok/)
  assert.deepEqual(
    calls.map((c) => c[1]),
    ['Bearer fake-ark', 'Bearer fake-backup'],
  )
  assert.equal(calls[1][2], 4096)
  const db = new DatabaseSync(join(dir, 'runtime.sqlite'))
  const cost = db.prepare('select micro from charges').get()?.micro
  db.close()
  assert.equal(cost, 36)
  status = 401
  await assert.rejects(run)
  assert.equal(calls.length, 3)
  status = 0
  assert.match((await run()).stdout, /ok/)
  assert.equal(calls.length, 4)
  status = 429
  const ledger = new DatabaseSync(join(dir, 'runtime.sqlite'))
  ledger.exec('UPDATE charges SET micro=150000000')
  ledger.close()
  await assert.rejects(run)
  assert.equal(calls.length, 5)
  delete env.BRAIN_DEEPSEEK_API_KEY
  await assert.rejects(run)
  assert.equal(calls.length, 6)
  console.log('DSH fallback OK')
} finally {
  server.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
}
