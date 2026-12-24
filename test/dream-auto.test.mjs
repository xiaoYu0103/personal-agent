import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Memory } from '../dist/memory.js'

const deep = { deep: true }
const journal = 'journal/2026/12/21.md'

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'brain-dream-auto-'))
  const vault = join(home, 'brain')
  let memory = new Memory(home, vault)
  const close = () => {
    memory?.close()
    memory = null
  }
  t.after(() => {
    close()
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  })
  const run = (command, input = '', opts = {}) => memory.run({ command, input, ...opts })
  const record = (key) => run('remember', '合成事件 ' + key, { key, date: '2026-12-21' })
  const start = (opts = {}) => {
    const preview = run('dream', '', opts)
    assert.equal(preview.status, 'ready')
    return run('dream-start', '', { ...opts, preview: preview.preview })
  }
  const finish = (task, changes, autoPublish = false) =>
    run('dream-result', '', { key: task.id, changes, autoPublish })
  const git = (...args) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@localhost', '-c', 'commit.gpgsign=false', ...args],
      { cwd: vault, encoding: 'utf8' },
    ).trim()
  const reopen = () => {
    close()
    memory = new Memory(home, vault)
  }
  return { home, vault, run, record, start, finish, git, reopen }
}

for (const mode of ['daily', 'deep']) {
  test(`${mode} scheduled authorization publishes a traceable Dreaming result directly`, (t) => {
    const { run, record, start, finish, git } = fixture(t)
    const opts = mode === 'deep' ? deep : {}
    const entry = record(mode)
    const task = start(opts)
    const result = finish(task, { [`notes/${mode}.md`]: `合成整理 ${entry.id}` }, true)

    assert.equal(result.status, 'published')
    assert.match(result.output, /^[0-9a-f]{40}$/)
    assert.equal(git('rev-parse', 'HEAD'), result.output)
    const after = run('dream', '', opts)
    assert.notEqual(after.status, 'draft')
    assert.equal('id' in after, false)
    assert.equal(run('status').draft, null)
    assert.ok(run('diff', task.id).includes(entry.id))
    assert.equal(run('read', entry.id).position, 'event')
    assert.equal(run('recall', `合成整理`).hits.length, 1)
  })
}

test('non-automatic Dreaming remains a reviewable draft', (t) => {
  const { run, record, start, finish, git } = fixture(t)
  const entry = record('manual')
  const task = start()
  const result = finish(task, { 'notes/manual.md': `合成草稿 ${entry.id}` })

  assert.equal(result.status, 'draft')
  assert.match(result.output, /^[0-9a-f]{40}$/)
  assert.equal(run('dream').status, 'draft')
  assert.equal(run('dream').id, task.id)
  assert.notEqual(git('rev-parse', 'HEAD'), result.output)
})

test('automatic Dreaming rejects a stale baseline and out-of-bounds edits', (t) => {
  const { run, record, start, finish } = fixture(t)
  const first = record('stale')
  const stale = start()
  record('later')
  assert.throws(() => finish(stale, { 'notes/stale.md': `不应写入 ${first.id}` }, true), /版本/)

  const boundary = start()
  assert.throws(() => finish(boundary, { 'DREAMING.md': `不应修改准则 ${first.id}` }, true), /越界/)
})

for (const mode of ['daily', 'deep']) {
  test(`${mode} automatic no-op does not create a commit`, (t) => {
    const { run, record, start, finish, git } = fixture(t)
    const opts = mode === 'deep' ? deep : {}
    record('unchanged-' + mode)
    const task = start(opts)
    const before = git('rev-parse', 'HEAD')
    const result = finish(task, {}, true)

    assert.deepEqual(result, { id: task.id, status: 'unchanged' })
    assert.equal(git('rev-parse', 'HEAD'), before)
    assert.throws(() => run('publish', task.id), /没有待审候选/)
  })
}

test('reverting one automatic commit keeps a later journal commit', (t) => {
  const { run, record, start, finish, git, vault, reopen } = fixture(t)
  const first = record('before-revert')
  const task = start()
  const result = finish(task, { 'notes/reverted.md': `合成派生 ${first.id}` }, true)
  const later = record('after-revert')
  const derived = join(vault, 'notes/reverted.md')

  assert.equal(git('rev-parse', 'HEAD'), git('rev-parse', 'main'))
  git('revert', '--no-edit', result.output)
  reopen()

  assert.equal(existsSync(derived), false)
  assert.equal(run('read', later.id).text, '合成事件 after-revert')
  assert.ok(readFileSync(join(vault, journal), 'utf8').includes(later.id))
  assert.equal(run('recall', 'after-revert').hits.length, 1)
  const next = run('dream')
  assert.equal(next.status, 'ready')
  assert.deepEqual(next.files, [journal])
})
