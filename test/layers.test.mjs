import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Memory } from '../dist/memory.js'
import { migrate } from '../dist/migrate.js'
import { snapshot } from '../dist/snapshot.js'
import { runShell } from '../dist/native.js'
import { DatabaseSync } from 'node:sqlite'

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'brain-layers-')),
    vault = join(home, 'brain')
  let m = new Memory(home, vault)
  function close() {
    m?.close()
    m = null
  }
  t.after(() => {
    close()
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  })
  const run = (command, input = '', opts = {}) => m.run({ command, input, ...opts })
  const record = (key, opts = {}) => run('remember', '事件' + key, { key, date: '2026-12-21', ...opts })
  const start = () => run('dream-start', '', { preview: run('dream').preview }).id
  const finish = (key, changes) => run('dream-result', '', { key, changes })
  const git = (...args) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false', ...args],
      { cwd: vault, encoding: 'utf8' },
    ).trim()
  return {
    home,
    vault,
    git,
    run,
    record,
    start,
    finish,
    close,
    reopen: () => {
      close()
      m = new Memory(home, vault)
    },
  }
}

test('published journal drives independent Dreaming, supports no-op, backfill and concurrent capture', (t) => {
  const { run, record, start, finish, reopen } = fixture(t)
  assert.equal(run('dream').status, 'empty')
  record('a')
  record('review', { review: true })
  const draft = run('stage')
  const first = start()
  assert.equal(run('dream').status, 'running')
  assert.throws(() => start())
  const next = record('b')
  assert.equal(next.status, 'published')
  assert.throws(() => finish(first, {}), /版本/)
  assert.equal(finish(start(), {}).status, 'unchanged')
  reopen()
  assert.equal(run('dream').status, 'empty')
  assert.equal(run('status').draft, draft.id)
  record('c', { date: '2025-11-28' })
  assert.deepEqual(run('dream').files, ['journal/2025/11/28.md'])
})

test('Dreaming checks boundaries, citations, approval, stale baseline and crash recovery', (t) => {
  const { home, run, record, start, finish, git, reopen, vault } = fixture(t)
  const a = record('a')
  for (const file of [
    'journal/a.md',
    '../secrets.md',
    'notes/.git/x.md',
    'notes/imported/a.md',
    'notes/../x.md',
    'AGENTS.md',
    'wiki/a.json',
  ]) {
    assert.throws(() => finish(start(), { [file]: a.id }), /越界/)
  }
  assert.throws(() => finish(start(), { 'notes/a.md': '假来源 exp_111' }), /来源/)
  assert.throws(() => finish(start(), { 'MEMORY.md': 'x'.repeat(4000) + a.id }), /过长/)
  const edits = {
    'notes/a.md': '偏好 ' + a.id,
    'wiki/专题/README.md': '经验 ' + a.id,
    'MEMORY.md': '提示 ' + a.id,
  }
  const stale = finish(start(), edits)
  record('b')
  assert.throws(() => run('publish', stale.id), /版本/)
  run('discard', stale.id)
  const p = finish(start(), edits)
  assert.equal(run('dream').id, p.id)
  assert.match(run('diff', p.id), /经验/)
  assert.equal(run('recall', '偏好').hits.length, 0)
  git('merge', '--ff-only', p.output)
  reopen()
  assert.equal(run('dream').status, 'empty')
  assert.equal(run('recall', '偏好').hits.length, 1)
  assert.match(run('context').body, /提示/)
  assert.equal(Object.keys(snapshot(vault).files).length, 4)
  const db = new DatabaseSync(join(home, 'runtime.sqlite'), { readOnly: true })
  assert.equal(db.prepare('SELECT state FROM dreams WHERE id=?').get(p.id).state, 'published')
  db.close()
  const withdrawal = run('withdraw', a.id)
  run('publish', withdrawal.id)
  assert.equal(run('recall', '偏好').hits.length, 0)
  assert.doesNotMatch(run('context').body, /提示/)
  assert.throws(() => finish(start(), edits), /来源/)
})

test('approved replacement retires stale claims, leaves unrelated notes untouched', (t) => {
  const { run, record, start, finish } = fixture(t)
  const a = record('a'),
    b = record('b')
  run('publish', finish(start(), { 'notes/a.md': '旧结论 ' + a.id, 'notes/b.md': '其他 ' + b.id }).id)
  record('c', { replaces: a.id })
  const draft = run('stage')
  assert.match(run('diff', draft.id), /旧结论/)
  run('publish', draft.id)
  assert.equal(run('recall', '旧结论').hits.length, 0)
  assert.equal(run('recall', '其他').hits.length, 1)
  assert.throws(() => finish(start(), { 'wiki/q.md': a.id }), /来源/)
})

test('offline migration checks fingerprint, preserves all distinct IDs, hand edits and held state', (t) => {
  const { run, record, git, close, reopen, home, vault } = fixture(t)
  const a = record('a'),
    b = record('b', { input: '事件a' })
  record('held', { review: true })
  close()
  const journal = join(vault, 'journal/2026/12/21.md')
  const original = readFileSync(journal, 'utf8')
  mkdirSync(join(vault, 'episodes'))
  writeFileSync(join(vault, 'episodes/.gitkeep'), '')
  const topic = join(vault, 'episodes/one.md')
  writeFileSync(
    topic,
    original.replace('layer: journal', 'layer: episode').replace(/id: doc_\w+/, 'id: topic') +
      '\n人工备注\n',
  )
  writeFileSync(
    join(vault, 'MEMORY.md'),
    '# 手写\n保留\n<!-- brain:begin -->\n## 记忆目录\n- [x](journal/demo.md#exp_1)\n<!-- brain:end -->\n',
  )
  git('add', '.')
  git('commit', '-m', 'old')
  const p = migrate(home, vault)
  assert.equal(p.events, 2)
  assert.equal(p.held, 1)
  assert.equal(git('rev-parse', 'HEAD'), p.base)
  assert.throws(() => migrate(home, vault, 'bad'), /清单/)
  assert.equal(migrate(home, vault, p.preview).status, 'migrated')
  assert.equal(migrate(home, vault).status, 'unchanged')
  assert.equal(readFileSync(journal, 'utf8'), original)
  assert(!existsSync(topic))
  assert(!existsSync(join(vault, 'episodes')))
  reopen()
  assert.equal(run('status').held, 1)
  assert.equal(run('read', a.id).text, run('read', b.id).text)
  assert.equal(run('recall', '人工备注').hits.length, 1)
  assert.equal(run('context').body, '# 手写\n保留\n')
  assert.equal(record('a').duplicate, true)
})

test('migration refuses outstanding drafts and never replays a withdrawn item', (t) => {
  const { run, record, close, reopen, home, vault } = fixture(t)
  const a = record('a')
  const draft = run('withdraw', a.id)
  close()
  assert.throws(() => migrate(home, vault), /候选/)
  reopen()
  run('publish', draft.id)
  close()
  assert.deepEqual(migrate(home, vault).withdrawn, [a.id])
  assert.deepEqual(migrate(home, vault).absent, [])
  assert(!JSON.stringify(snapshot(vault)).includes(a.id))
})

test('a repeated line in a metadata scan is not evidence for a second page', async () => {
  const files = { 'wiki/a.md': '# 标题\n共同内容\n独有内容\n', 'notes/b.md': '# 标题\n共同内容' }
  const out = await runShell({ files, revision: 'test' }, 'cat wiki/a.md; head -1 notes/b.md')
  assert.deepEqual(out.sources, ['wiki/a.md'])
})

test('unexplained missing journal blocks migration even with a matching preview', (t) => {
  const { record, git, close, home, vault } = fixture(t)
  const a = record('missing')
  close()
  git('rm', 'journal/2026/12/21.md')
  git('commit', '-m', 'unexplained removal')
  const preview = migrate(home, vault)
  assert.deepEqual(preview.absent, [a.id])
  assert.throws(() => migrate(home, vault, preview.preview), /禁止回放/)
  assert.equal(git('rev-parse', 'HEAD'), preview.base)
})

test('migration checks the old navigation and keeps handwritten core text without replaying core copies', (t) => {
  const { record, git, close, home, vault } = fixture(t)
  const item = record('core')
  close()
  const journal = readFileSync(join(vault, 'journal/2026/12/21.md'), 'utf8')
  const core = join(vault, 'MEMORY.md')
  const old =
    journal.replace('layer: journal', 'layer: core').replace(/id: doc_\w+/, 'id: core') +
    '\n手写核心提示\n'
  writeFileSync(
    core,
    old + '<!-- brain:begin -->\n## 记忆目录\n- [私人链接](other)\n<!-- brain:end -->\n',
  )
  git('add', '.')
  git('commit', '-m', 'manual link')
  assert.throws(() => migrate(home, vault), /目录区/)
  writeFileSync(core, old)
  git('add', '.')
  git('commit', '-m', 'reviewed')
  const preview = migrate(home, vault)
  migrate(home, vault, preview.preview)
  const result = readFileSync(core, 'utf8')
  assert.match(result, /手写核心提示/)
  assert.doesNotMatch(result, /事件core/)
  assert.match(snapshot(vault).files['journal/2026/12/21.md'], new RegExp(item.id))
  assert.equal(migrate(home, vault).status, 'unchanged')
})

test('interrupted automatic publish recovers according to the actual branch tip', (t) => {
  const { run, start, record, finish, home, git, close, reopen } = fixture(t)
  const entry = record('interrupt')
  for (const advanced of [false, true]) {
    const draft = finish(start(), { 'wiki/recovery.md': '可恢复 ' + entry.id })
    close()
    const db = new DatabaseSync(join(home, 'runtime.sqlite'))
    db.prepare("UPDATE dreams SET state='running',started=0 WHERE id=?").run(draft.id)
    db.close()
    if (advanced) git('merge', '--ff-only', draft.output)
    reopen()
    assert.equal(run('dream').status, advanced ? 'empty' : 'ready')
    assert.equal(run('recall', '可恢复').hits.length, advanced ? 1 : 0)
  }
})
