import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Memory } from '../dist/memory.js'

const deep = { deep: true }
const first = 'journal/2026/12/21.md'
const backfill = 'journal/2025/11/28.md'

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'brain-dream-modes-'))
  const vault = join(home, 'brain')
  let memory = new Memory(home, vault)
  t.after(() => {
    memory?.close()
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  })
  const run = (command, input = '', opts = {}) => memory.run({ command, input, ...opts })
  const record = (key, date = '2026-12-21') => run('remember', '合成事件 ' + key, { key, date })
  const start = (preview, opts = {}) => run('dream-start', '', { ...opts, preview }).id
  const finish = (key, changes = {}) => run('dream-result', '', { key, changes })
  function ready(opts, files, lastRunAt) {
    const p = run('dream', '', opts)
    assert.equal(p.status, 'ready')
    assert.equal(p.mode, opts.deep ? 'deep' : 'daily')
    assert.deepEqual(p.files, files)
    assert.equal(p.lastRunAt, lastRunAt)
    assert.match(p.preview, /\S/)
    return p.preview
  }
  function reopen(beforeOpen) {
    memory.close()
    memory = null
    beforeOpen?.(join(home, 'runtime.sqlite'))
    memory = new Memory(home, vault)
  }
  return { run, record, ready, start, finish, reopen }
}

test('daily and deep require current, mode-specific previews even for identical inputs', (t) => {
  const { run, record, ready, start } = fixture(t)
  assert.equal(run('dream').status, 'empty')
  assert.equal(run('dream', '', deep).status, 'empty')
  record('first')
  const dailyPreview = ready({}, [first], null)
  const deepPreview = ready(deep, [first], null)
  assert.notEqual(deepPreview, dailyPreview)
  assert.throws(() => run('dream-start', '', deep))
  assert.throws(() => start(dailyPreview, deep))
  assert.throws(() => start(deepPreview))

  record('same-day')
  assert.throws(() => start(deepPreview, deep))
  assert.throws(() => start(dailyPreview))
  const currentDeep = ready(deep, [first], null)
  const id = start(ready({}, [first], null))
  const active = run('dream', '', deep)
  assert.equal(active.status, 'running')
  assert.equal(active.id, id)
  assert.throws(() => start(currentDeep, deep))
  run('dream-fail', '', { key: id })
})

test('deep can revisit unchanged history without consuming daily backfills or timestamps', (t) => {
  const { run, record, ready, start, finish, reopen } = fixture(t)
  const dailyAt = '2026-12-22T01:00:00.000Z'
  const deepAt = '2026-12-22T02:00:00.000Z'
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(dailyAt) })
  record('first')
  const dailyId = start(ready({}, [first], null))
  t.mock.timers.tick(1000)
  assert.equal(finish(dailyId).status, 'unchanged')
  assert.equal(run('dream').status, 'empty')

  t.mock.timers.setTime(Date.parse(deepAt))
  const deepId = start(ready(deep, [first], null), deep)
  t.mock.timers.tick(1000)
  assert.equal(finish(deepId).status, 'unchanged')
  reopen()
  assert.equal(run('dream').status, 'empty')
  const revisit = start(ready(deep, [], deepAt), deep)
  run('dream-fail', '', { key: revisit })

  const entry = record('backfill', '2025-11-28')
  const dailyPreview = ready({}, [backfill], dailyAt)
  const publishedAt = new Date().toISOString()
  const id = start(ready(deep, [backfill], deepAt), deep)
  const draft = finish(id, { 'notes/backfill.md': '补记结论 ' + entry.id })
  assert.equal(draft.status, 'draft')
  const active = run('dream')
  assert.equal(active.status, 'draft')
  assert.equal(active.id, id)
  assert.throws(() => start(dailyPreview))
  t.mock.timers.tick(1000)
  assert.equal(run('publish', id).status, 'published')
  reopen()
  ready(deep, [], publishedAt)
  ready({}, [backfill], dailyAt)
})

for (const mode of ['daily', 'deep']) {
  test(`${mode} failure and discard leave the same input eligible for retry`, (t) => {
    const { run, record, ready, start, finish } = fixture(t)
    const opts = mode === 'deep' ? deep : {}
    const entry = record('retry')
    const failed = start(ready(opts, [first], null), opts)
    assert.equal(run('dream-fail', '', { key: failed }).status, 'failed')
    const retry = start(ready(opts, [first], null), opts)
    const draft = finish(retry, { 'notes/retry.md': '候选内容 ' + entry.id })
    assert.equal(draft.status, 'draft')
    assert.equal(run('discard', draft.id).status, 'discarded')
    ready({}, [first], null)
    ready(deep, [first], null)
  })
}

test('upgrading a pre-mode dreams table preserves a reviewable, publishable daily draft', (t) => {
  const { run, record, ready, start, finish, reopen } = fixture(t)
  const entry = record('legacy')
  const id = start(ready({}, [first], null))
  assert.equal(finish(id, { 'notes/legacy.md': '保留草稿 ' + entry.id }).status, 'draft')
  const diff = run('diff', id)
  assert.match(diff, /保留草稿/)

  // Restore the old six-column schema, retaining the actual draft commit and unique index.
  reopen((path) => {
    const db = new DatabaseSync(path)
    try {
      db.exec('ALTER TABLE dreams DROP COLUMN mode')
    } finally {
      db.close()
    }
  })
  const active = run('dream', '', deep)
  assert.equal(active.status, 'draft')
  assert.equal(active.id, id)
  assert.equal(active.mode, 'daily')
  assert.equal(run('diff', id), diff)
  assert.equal(run('publish', id).status, 'published')
  assert.equal(run('dream').status, 'empty')
  ready(deep, [first], null)
})
