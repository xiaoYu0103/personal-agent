/** Exercises the actual installed DSH launcher and CLI against a throwaway local library. */
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'

const bin = process.env.DSH_BIN
if (!bin) throw Error('Set DSH_BIN to the installed @deepseek-ai/dsh/lib/bin.js')
const dir = mkdtempSync(join(tmpdir(), 'dsh-personal-smoke-'))
const env = {
  ...process.env,
  BRAIN_HOME: dir,
  BRAIN_VAULT: join(dir, 'notes'),
  BRAIN_MODEL: '',
  BRAIN_INTERVAL_MINUTES: '0',
  DSH_HOME: join(dir, 'dsh'),
  DSH_TELEMETRY_DISABLED: '1',
}
const endpoint = join(dir, 'host.json')
function exec(...args) {
  return execFileSync(process.execPath, args, { encoding: 'utf8', env, timeout: 130000 })
}
const cli = (...args) => JSON.parse(exec('dist/cli.js', ...args))
async function withHost(fn) {
  const proc = spawn(process.execPath, [bin, '--profile', 'personal'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let logs = ''
  for (const stream of [proc.stdout, proc.stderr])
    stream.on('data', (chunk) => {
      logs += chunk
    })
  const exited = once(proc, 'exit')
  try {
    for (let i = 0; i < 150 && proc.exitCode === null; i++) {
      if (logs.includes('Personal Agent ready') && existsSync(endpoint)) {
        const { port } = JSON.parse(readFileSync(endpoint, 'utf8'))
        const r = await fetch('http://127.0.0.1:' + port, { method: 'POST', body: '{}' })
        assert.equal(r.status, 403)
        await fn()
        return
      }
      await delay(100)
    }
    throw Error(logs.slice(-1500))
  } finally {
    if (proc.exitCode === null) proc.kill()
    await exited
  }
}
try {
  console.log(exec(bin, '--version').trim())
  exec(bin, 'plugin', '--profile', 'personal', 'add', resolve('.'))
  assert.match(exec(bin, '--profile', 'personal', '--dump-config'), /personal-host/)
  let batch
  await withHost(() => {
    const a = cli(
      'remember',
      '用 Markdown 保存决定',
      '--key',
      'demo',
      '--review',
      '--source',
      'codex:abc',
      '--date',
      '2026-12-18',
    )
    assert.equal(cli('recall', '决定').hits[0].id, a.id)
    batch = cli('dream')
    assert.ok(exec('dist/cli.js', 'diff', batch.id).includes('Markdown'))
    const packet = cli('plan-dream', batch.id)
    assert.equal(packet.records.length, 1)
    if (process.env.TEST_AGENT_PLAN === '1') {
      const amended = cli('plan-dream', batch.id, '--send', packet.preview)
      assert.notEqual(amended.output, batch.output)
      assert.match(exec('dist/cli.js', 'diff', batch.id), /模型建议/)
    }
  })
  await withHost(() => {
    assert.equal(cli('status').draft, batch.id)
    assert.equal(cli('publish', batch.id).status, 'published')
    assert.match(cli('review', '2026-12-18').body, /Markdown/)
    assert.equal(cli('dream').status, 'empty')
    assert.equal(cli('status').budget.costCNY, 0)
    const immediate = cli(
      'remember',
      '第二周保留 Markdown',
      '--source',
      'dsh:demo',
      '--key',
      'second',
      '--date',
      '2026-12-28',
    )
    assert.equal(immediate.status, 'published')
    assert.equal(cli('status').version, immediate.version)
  })
  env.BRAIN_INTERVAL_MINUTES = '60'
  await withHost(() => {
    assert.equal(cli('status').pending, 0)
    const h = cli('history', 'Markdown', '--from', '2026-12-18')
    assert.equal(h.total, 2)
    const preview = cli('plan-review', 'Markdown')
    assert.equal(preview.records.length, 2)
    assert.equal(preview.records[0].ref, h.hits[0].source)
    if (process.env.TEST_AGENT_PLAN === '1') {
      const ask = cli('ask', '当初我们选哪种文档格式记录决策？')
      assert.match(ask.answer, /Markdown/i)
      assert.ok(ask.sources.some((s) => s.includes('#exp_')))
      console.log('Agent Plan read trace', ask.trace)
      const review = cli('plan-review', 'Markdown', '--send', preview.preview)
      assert.equal(review.sources.length, 2)
      assert.ok(review.answer.includes('Markdown'))
      console.log('DSH Agent Plan OK: synthetic two-week review')
    }
    assert.equal(cli('read', h.hits[0].source).source, 'dsh:demo')
    assert.equal(cli('read', h.hits[1].source).source, 'codex:abc')
  })
  console.log('DSH OK: linked bundle, local auth, CLI write, query, draft, restart, publish, review')
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
}
