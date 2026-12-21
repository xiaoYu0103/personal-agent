import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  renameSync,
  unlinkSync,
} from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { Memory } from '../dist/memory.js'

function fixture(t, route) {
  const home = mkdtempSync(join(tmpdir(), 'personal-brain-'))
  const vault = join(home, 'brain')
  let m = new Memory(home, vault, route)
  t.after(() => {
    m.close()
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  })
  const run = (command, input = '', opts = {}) => m.run({ command, input, ...opts })
  const record = (key, opts = {}) =>
    run('remember', '选用 Markdown 管理记忆', { key, source: 'codex:1', date: '2026-12-18', ...opts })
  const git = (...args) => execFileSync('git', args, { cwd: vault, encoding: 'utf8' }).trim()
  return {
    home,
    vault,
    run,
    record,
    git,
    tick: () => m.tick(),
    restart(fn = () => {}) {
      m.close()
      fn()
      m = new Memory(home, vault, route)
    },
  }
}

test('pending recall, idempotency, frozen batches, linked summaries, version chain', (t) => {
  const { run, record, restart, git } = fixture(t)
  const opts = { review: true, kind: 'knowledge', title: '资料库', tag: '设计' }
  const a = record('id1', opts)
  assert.equal(record('id1', opts).duplicate, true)
  assert.throws(() => record('id1'), /幂等/)
  assert.equal(run('recall', '记忆').hits[0].id, a.id)
  const first = run('dream')
  assert.match(run('diff', first.id), /Markdown/)
  assert.equal(git('rev-parse', 'HEAD'), first.base)
  assert.equal(git('status', '--porcelain'), '')
  record('id2', { review: true, date: '2026-12-22' })
  restart()
  assert.equal(run('dream').id, first.id)
  assert.equal(run('status').pending, 1)
  run('publish', first.id)
  assert.equal(run('publish', first.id).status, 'published')
  assert.equal(run('read', a.id).source, 'codex:1')
  assert.deepEqual(run('review', '2026-12-18').entries, [a.id])
  assert.equal(run('week', '2026-12-19').entries.length, 1)
  const query = { date: '2026-12-18', tag: '设计' }
  for (const term of ['记忆', 'Markdown', '管理记忆'])
    assert.equal(run('recall', term, query).hits.length, 1)
  const id = run('review', '2026-12-18').id
  assert.equal(run('read', id).backlinks.length, 2)
  const second = run('dream')
  assert.equal(second.base, first.output)
  run('publish', second.id)
  assert.equal(run('dream').status, 'empty')
  assert.equal(run('batches')[1].members.length, 1)
  assert.equal(run('week', '2026-12-22').entries.length, 1)
  assert.equal(git('rev-list', '--count', 'HEAD'), '3')
})

test('staged human edits survive a rejected publication, discard requeues only the batch', (t) => {
  const { record, run, git, vault } = fixture(t)
  record('1', { review: true })
  record('2', { review: true })
  const batch = run('dream', '', { limit: '1' })
  assert.equal(run('status').pending, 1)
  writeFileSync(join(vault, 'MEMORY.md'), '# 人工修改\n')
  git('add', 'MEMORY.md')
  assert.throws(() => run('publish', batch.id), /人工/)
  assert.match(git('diff', '--cached'), /人工修改/)
  run('discard', batch.id)
  assert.equal(run('status').pending, 2)
  assert.throws(() => run('publish', batch.id), /已结束/)
})

test('recovers Git publication after interruption, rebuilds index, handles manual changes', (t) => {
  const { record, run, git, vault, restart, home } = fixture(t)
  record('1', { review: true })
  const b = run('dream')
  git('merge', '--ff-only', b.output)
  restart()
  assert.equal(run('batches')[0].status, 'published')
  assert.equal(run('dream').status, 'empty')
  const p = run('review', '2026-12-18')
  const path = join(vault, p.file)
  const moved = join(vault, 'moved.md')
  renameSync(path, moved)
  writeFileSync(moved, readFileSync(moved, 'utf8') + '\n人工补充\n')
  assert.equal(run('recall', '人工').hits[0].id, p.id)
  writeFileSync(path, readFileSync(moved))
  assert.ok(run('reindex').errors[0].includes('重复'))
  unlinkSync(moved)
  unlinkSync(path)
  assert.equal(run('recall', '人工').hits.length, 0)
})

test('reject malformed commands, bad days and unsafe references', (t) => {
  const { run, record } = fixture(t)
  assert.throws(() => record('a', { date: '2026-02-30' }))
  assert.throws(() => record('a', { source: 'C:\\secret' }))
  assert.throws(() => run('dream', '', { limit: '101' }))
  assert.throws(() => run('diff', '--all'))
  assert.throws(() => run('exec'))
})
test('DSH model suggestions are optional, charged once, isolated and reviewable', async (t) => {
  let calls = 0
  const { record, run, git } = fixture(t, {
    provider: 'mock',
    model: 'local',
    inputRate: 2,
    outputRate: 4,
    llm: {
      async *stream(request) {
        calls++
        assert.ok(!request.tools)
        yield { type: 'text-delta', text: '只能作为建议' }
        yield { type: 'usage', usage: { inputTokens: 80, cacheReadTokens: 20, outputTokens: 30 } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  })
  record('a', { review: true })
  const b = run('dream')
  assert.equal(calls, 0)
  const result = await run('reflect', b.id)
  assert.equal(result.budget.costCNY, 0.00032)
  assert.equal(git('rev-parse', 'HEAD'), b.base)
  assert.match(run('diff', b.id), /只能作为建议/)
  await assert.rejects(run('reflect', b.id), /预算/)
  assert.equal(calls, 1)
  run('publish', b.id)
  assert.equal(run('recall', '建议').hits.length, 1)
})

test('oversized reservation rejects before calling the provider', async (t) => {
  const { run, record } = fixture(t, {
    llm: {},
    provider: 'mock',
    model: 'm',
    inputRate: 1000000,
    outputRate: 1000000,
  })
  record('b', { review: true })
  await assert.rejects(run('reflect', run('dream').id), /预算/)
  assert.equal(run('status').budget.costCNY, 0)
})

test('append into existing topics preserves custom metadata and dates, never overwrites unrelated commits', (t) => {
  const { run, record, git, vault } = fixture(t)
  const opt = { review: true, kind: 'episode', title: '项目A' }
  record('a', opt)
  run('publish', run('dream').id)
  const topic = join(vault, 'episodes', readdirSync(join(vault, 'episodes'))[0])
  writeFileSync(topic, readFileSync(topic, 'utf8').replace('---\n', '---\nowner: human\n'))
  git('add', '--', 'episodes')
  git('-c', 'user.name=Tester', '-c', 'user.email=t@localhost', 'commit', '-m', 'edit')
  record('b', { ...opt, date: '2026-12-19' })
  const draft = run('dream')
  git(
    '-c',
    'user.name=Tester',
    '-c',
    'user.email=t@localhost',
    'commit',
    '--allow-empty',
    '-m',
    'new baseline',
  )
  assert.throws(() => run('publish', draft.id), /版本/)
  run('discard', draft.id)
  run('publish', run('dream').id)
  const body = readFileSync(topic, 'utf8')
  assert.match(body, /owner: human/)
  assert.match(body, /2026-12-18/)
  assert.match(body, /2026-12-19/)
  assert.equal(run('week', '2026-12-18').entries.length, 2)
})
test('offline catch-up survives restart and preserves decisions across weeks', (t) => {
  const { record, run, restart, tick, vault } = fixture(t)
  const manual = join(vault, 'manual.txt')
  writeFileSync(manual, 'local')
  const old = record('old', { title: '存储', tag: '架构' })
  record('other', { title: '日常' })
  unlinkSync(manual)
  restart()
  assert.equal(tick(), 'published')
  const next = run('remember', '改用 SQLite 作为索引', {
    key: 'next',
    date: '2027-01-01',
    source: 'dsh:2',
    title: '存储',
    tag: '架构',
  })
  assert.equal(next.status, 'published')
  assert.equal(tick(), 'empty')
  const view = run('history', '', { tag: '架构' })
  assert.deepEqual(
    view.hits.map((x) => [x.position, x.source]),
    [
      ['latest-in-range', next.id],
      ['earlier', old.id],
    ],
  )
  assert.equal(run('history', '存储', { to: '2026-12-31' }).hits[0].source, old.id)
  assert.equal(run('history', '', { from: '2027-01-01' }).total, 1)
  assert.throws(() => run('history', '', { from: '2027-01-01', to: '2026-12-31' }))
  record('important', { kind: 'core' })
  assert.equal(tick(), 'waiting')
  const draft = run('dream').id
  restart()
  assert.equal(tick(), 'waiting')
  assert.equal(run('status').draft, draft)
  run('discard', draft)
  assert.equal(tick(), 'waiting')
  assert.equal(run('status').held, 1)
  assert.equal(record('ordinary').status, 'published')
  assert.equal(tick(), 'waiting')
  assert.equal(run('dream').members.length, 1)
})

test('Ark uses fixed endpoint, records usage and keeps unapproved output in the draft', async (t) => {
  const previous = process.env.ARK_API_KEY
  process.env.ARK_API_KEY = 'test-only'
  t.after(() => {
    if (previous === undefined) delete process.env.ARK_API_KEY
    else process.env.ARK_API_KEY = previous
  })
  const { record, run, tick } = fixture(t, {
    provider: 'ark',
    model: 'example',
    inputRate: 1,
    outputRate: 2,
  })
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    calls++
    assert.equal(url, 'https://ark.cn-beijing.volces.com/api/v3/chat/completions')
    assert.equal(opts.redirect, 'error')
    assert.equal(opts.headers.Authorization, 'Bearer test-only')
    assert.equal(JSON.parse(opts.body).model, 'example')
    if (calls === 2) return new Response('private diagnostic', { status: 401 })
    return Response.json({
      choices: [{ message: { content: '待核实的总结' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 50, completion_tokens: 15 },
    })
  })
  record('first', { review: true })
  const b = run('dream')
  assert.equal(tick(), 'waiting')
  assert.equal(calls, 0)
  const r = await run('reflect', b.id)
  assert.equal(r.budget.costCNY, 0.00008)
  assert.equal(run('recall', '待核实的总结').hits.length, 0)
  run('publish', b.id)
  assert.deepEqual(run('read', run('recall', '待核实的总结').hits[0].id).entries, b.members)
  record('second', { review: true })
  const second = run('dream')
  await assert.rejects(run('reflect', second.id), /HTTP 401$/)
  assert.equal(run('status').budget.uncertain, 1)
  assert.equal(run('status').draft, second.id)
  assert.match(run('diff', second.id), /Markdown/)
  await assert.rejects(run('reflect', second.id), /预算/)
  assert.equal(calls, 2)
})

test('recall scopes date and tag to a single event, collapses duplicates, preserves both origins', (t) => {
  const { run, tick } = fixture(t)
  const add = (key, tag, date, text, title) =>
    run('remember', text, { key, source: key, tag, date, title, kind: 'episode' })
  const d = '2026-12-14'
  const a = add('codex', '工作', d, '采用蓝莓方案', '索引方案')
  const b = add('dsh', '工作', d, '采用蓝莓方案', '索引方案')
  add('manual', '生活', d, '计划去海边散步', '休闲')
  tick()
  add('next', '工作', '2026-12-15', '改用苹果方案', '索引方案')
  tick()
  assert.equal(run('recall', '蓝莓', { tag: '生活' }).hits.length, 0)
  assert.equal(run('recall', '苹果', { date: d }).hits.length, 0)
  assert.equal(run('history', '蓝莓').total, 1)
  assert.deepEqual(run('recall', '蓝莓').hits[0].refs, [a.id, b.id])
  assert.equal(run('week', d).digest.find((x) => x.topic === '休闲').followUp.length, 1)
})

test('review holds do not stall ordinary entries and replacements keep dated evidence', (t) => {
  const { run, tick } = fixture(t)
  const opts = { tag: '工作', title: '数据库', kind: 'knowledge' }
  const old = run('remember', '使用 MySQL', { ...opts, key: 'old' })
  tick()
  const change = run('remember', '改用 SQLite', { ...opts, key: 'next', replaces: old.id })
  assert.ok(change.reviewRequired)
  assert.equal(run('remember', '普通事件', { key: 'ordinary' }).status, 'published')
  assert.equal(tick(), 'waiting')
  assert.equal(run('status').held, 1)
  assert.equal(run('recall', 'MySQL').hits[0].id, old.id)
  run('publish', run('dream').id)
  assert.equal(run('recall', 'MySQL').hits.length, 0)
  assert.equal(run('history', 'MySQL').hits[0].position, 'superseded')
  assert.equal(run('recall', '数据库').hits[0].id, change.id)
  assert.equal(run('remember', '使用 Oracle', { ...opts, key: 'conflict' }).reviewRequired, true)
  assert.equal(tick(), 'waiting')
})

test('withdrawal requires publication and removes generated views, stale previews cannot send', async (t) => {
  const { planReview } = await import('../dist/plan.js')
  const { run, record, tick, restart } = fixture(t)
  const id = record('a', { title: '项目', kind: 'episode' }).id
  tick()
  const p = planReview(run('history'))
  run('remember', '另一条记录', { key: 'next', date: '2026-12-18' })
  tick()
  assert.throws(() => planReview(run('history'), p.preview), /预览/)
  const draft = run('withdraw', id)
  assert.match(run('diff', draft.id), /Markdown/)
  assert.equal(run('history', 'Markdown').total, 1)
  run('publish', draft.id)
  restart()
  assert.equal(run('recall', 'Markdown').hits.length, 0)
  assert.throws(() => run('read', id), /撤回/)
  assert.doesNotMatch(run('week', '2026-12-18').body, /Markdown/)
  assert.match(run('review', '2026-12-18').body, /另一条/)
})

test('draft suggestions cannot introduce foreign references or send twice', (t) => {
  const { run, record } = fixture(t)
  const entry = record('candidate', { review: true })
  const key = run('dream').id
  const { preview } = run('plan-dream', '', { key })
  assert.throws(() => run('reserve-dream', '', { key, preview: 'invalid' }), /改变/)
  run('reserve-dream', '', { key, preview })
  assert.throws(() => run('reserve-dream', '', { key, preview }), /申请/)
  assert.throws(() => run('attach-dream', 'exp_1111', { key, preview }), /引用/)
  run('attach-dream', '来自 ' + entry.id, { key, preview })
  assert.match(run('diff', key), /待核实/)
  assert.equal(run('status').draft, key)
})

test('legacy browse sees a Markdown directory, then only the selected section, with no arbitrary file access', (t) => {
  const { run, tick, vault, record } = fixture(t)
  const e = record('private', { title: '格式选择', kind: 'knowledge' })
  run('remember', '同日无关内容', { key: 'other', date: '2026-12-18', title: '另一主题' })
  tick()
  const nav = run('browse', 'MEMORY.md')
  assert.match(nav, /格式选择/)
  assert.doesNotMatch(nav, /选用 Markdown/)
  const target = 'journal/2026/12/18.md#' + e.id
  assert.ok(nav.includes(target))
  assert.match(run('find', 'Markdown'), /格式选择/)
  assert.throws(() => run('browse', 'journal/2026/12/18.md'), /记录 ID/)
  assert.throws(() => run('browse', 'MEMORY.md#note'), /手写/)
  assert.match(run('browse', target), /选用 Markdown/)
  assert.doesNotMatch(run('browse', target), /同日无关内容/)
  for (const unsafe of [
    '../secret.md',
    '.git/config',
    'journal/../../secret.md',
    'journal\\hidden.md',
    'C:/secret.md',
    'README.md',
    'journal/a.md:stream',
  ])
    assert.throws(() => run('browse', unsafe))
  assert.equal(run('catalog').status, 'unchanged')
  const b = run('withdraw', e.id)
  run('publish', b.id)
  assert.doesNotMatch(run('browse', 'MEMORY.md'), /格式选择/)
  assert.throws(() => run('browse', target))
})

test('hand-written core notes stay intact and are accessible on demand, separate from the catalog', (t) => {
  const { run, git, vault } = fixture(t)
  const path = join(vault, 'MEMORY.md')
  writeFileSync(path, '# 核心记忆\n\n周末喜欢徒步。\n')
  git('add', 'MEMORY.md')
  git('-c', 'user.name=Tester', '-c', 'user.email=t@localhost', 'commit', '-m', 'manual')
  run('publish', run('catalog').id)
  assert.match(run('browse', 'MEMORY.md'), /MEMORY.md#note/)
  assert.doesNotMatch(run('browse', 'MEMORY.md'), /徒步/)
  assert.match(run('browse', 'MEMORY.md#note'), /徒步/)
  assert.doesNotMatch(run('browse', 'MEMORY.md#note'), /brain:begin/)
  assert.equal(run('catalog').status, 'unchanged')
})

test('manual journal corrections are authoritative when opening an event and its history', (t) => {
  const { run, record, vault, tick } = fixture(t)
  const e = record('correct', { kind: 'episode', title: '选型' })
  tick()
  const file = join(vault, run('review', '2026-12-18').file)
  writeFileSync(file, readFileSync(file, 'utf8').replace('Markdown', '纯文本'))
  assert.equal(run('read', e.id).edited, true)
  assert.match(run('read', e.id).text, /纯文本/)
  assert.equal(run('recall', 'Markdown').hits.length, 0)
  assert.equal(run('history', '纯文本').total, 1)
  unlinkSync(file)
  assert.equal(run('recall', 'Markdown').hits.length, 0)
  assert.throws(() => run('read', e.id), /不可用/)
})

test('budget warning appears at 80 percent and leaves records searchable', (t) => {
  const { home, run, record } = fixture(t)
  const db = new DatabaseSync(join(home, 'runtime.sqlite'))
  db.prepare('INSERT INTO charges VALUES (?,?,?,?,?,?)').run(
    'demo',
    run('status').budget.month,
    'mock',
    0,
    0,
    120000000,
  )
  db.close()
  assert.ok(run('status').attention.some((x) => x.includes('80%')))
  record('still-free')
  assert.equal(run('recall', 'Markdown').hits.length, 1)
})

test('ordinary entries publish independently of a review, while a stale draft requires rebuilding', (t) => {
  const { record, run, git, restart } = fixture(t)
  const held = record('held', { review: true })
  const draft = run('dream')
  const item = record('next', { kind: 'episode', title: '已完成', input: '立即可见' })
  assert.equal(item.status, 'published')
  assert.equal(item.version, git('rev-parse', 'HEAD'))
  assert.deepEqual(run('review', '2026-12-18').entries, [item.id])
  assert.equal(run('history', '立即可见').total, 1)
  assert.equal(run('status').draft, draft.id)
  assert.equal(run('status').pending, 0)
  assert.throws(() => run('publish', draft.id), /版本/)
  assert.equal(record('held', { review: true }).status, 'review')
  run('discard', draft.id)
  restart()
  assert.equal(record('held', { review: true }).status, 'review')
  const rebuilt = run('dream')
  assert.deepEqual(rebuilt.members, [held.id])
  run('publish', rebuilt.id)
  assert.equal(record('held', { review: true }).status, 'published')
  assert.deepEqual(run('review', '2026-12-18').entries, [item.id, held.id])
  assert.equal(git('rev-list', '--count', 'HEAD'), '3')
})

test('dirty worktree keeps the event pending until a same-key retry, without staging human edits', (t) => {
  const { record, run, git, vault, restart } = fixture(t)
  const path = join(vault, 'MEMORY.md')
  const before = readFileSync(path, 'utf8')
  writeFileSync(path, '# 本机手写内容\n')
  git('add', 'MEMORY.md')
  const pending = record('delayed')
  assert.equal(pending.status, 'pending')
  assert.equal(run('status').pending, 1)
  assert.equal(run('recall', 'Markdown').hits[0].id, pending.id)
  assert.match(git('diff', '--cached'), /本机手写内容/)
  assert.equal(git('rev-list', '--count', 'HEAD'), '1')
  writeFileSync(path, before)
  git('add', 'MEMORY.md')
  restart()
  const done = record('delayed')
  assert.equal(done.id, pending.id)
  assert.equal(done.duplicate, true)
  assert.equal(done.status, 'published')
  assert.equal(record('delayed').version, done.version)
  assert.equal(git('rev-list', '--count', 'HEAD'), '2')
})

for (const phase of ['before', 'after'])
  test('recovers an interrupted ordinary publication ' + phase + ' Git fast-forward', (t) => {
    const { home, vault, run, record, restart, tick, git } = fixture(t)
    restart(() => {
      const result = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
      import {Memory} from './dist/memory.js'
      import {Versions} from './dist/git.js'
      const publish=Versions.prototype.publish
      Versions.prototype.publish=function(...args){
        if(process.argv[3]==='after')publish.apply(this,args)
        process.exit(77)
      }
      const m=new Memory(process.argv[1],process.argv[2])
      m.run({command:'remember',input:'选用 Markdown 管理记忆',key:'crash',source:'codex:1',date:'2026-12-18'})
    `,
          home,
          vault,
          phase,
        ],
        { encoding: 'utf8', timeout: 10000 },
      )
      assert.equal(result.status, 77, result.stderr)
    })
    assert.equal(run('status').pending, phase === 'before' ? 1 : 0)
    tick()
    const done = record('crash')
    assert.equal(done.duplicate, true)
    assert.equal(done.status, 'published')
    assert.deepEqual(run('review', '2026-12-18').entries, [done.id])
    assert.equal(git('rev-list', '--count', 'HEAD'), '2')
    assert.equal(run('status').draft, null)
  })
