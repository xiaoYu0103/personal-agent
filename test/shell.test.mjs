import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { snapshot } from '../dist/snapshot.js'
import { runShell } from '../dist/reader.js'

test('shell can read a full day, without reading MEMORY.md, and search across files', () => {
  const entries = Array.from(
    { length: 25 },
    (_, i) => '## 2026-12-21 · 决定 ' + i + '\n> 内容 ' + i + '\n来源 manual · exp_' + i,
  )
  const view = {
    revision: 'sample',
    files: {
      'journal/2026/12/21.md': entries.join('\n'),
      'episodes/test.md': '项目进展\n第二阶段完成',
      'MEMORY.md': '目录',
    },
  }
  const day = runShell(view, 'cat journal/2026/12/21.md')
  assert.equal(day.sources.length, 25)
  assert.match(day.text, /决定 24/)
  const result = runShell(view, "rg '第二阶段' . | head -n 2")
  assert.match(result.text, /第二阶段完成/)
  assert.deepEqual(result.sources, ['episodes/test.md'])
  assert.match(runShell(view, "find journal -name '*.md' | xargs cat | grep -c '^## '").text, /25/)
  assert.match(runShell(view, 'cat episodes/test.md | awk "NR == 2"').text, /第二阶段完成/)
})

test('published snapshot omits uncommitted edits, hidden files, links and runtime data', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'brain-view-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@localhost',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd, encoding: 'utf8' },
    ).trim()
  git('init', '-q', '-b', 'main')
  mkdirSync(join(cwd, 'journal'))
  for (const f of [
    'MEMORY.md',
    'journal/有 空格.md',
    'journal/.private.md',
    'keys.json',
    'journal/file.db',
    'AGENTS.md',
    '笔记.md',
    'README.md',
  ])
    writeFileSync(join(cwd, f), f + ' 已发布')
  git('add', '.')
  const blob = git('hash-object', '-w', 'keys.json')
  git('update-index', '--add', '--cacheinfo', '120000', blob, 'journal/link.md')
  git('commit', '-qm', 'synthetic')
  writeFileSync(join(cwd, 'MEMORY.md'), '未提交')
  const view = snapshot(cwd)
  assert.deepEqual(view.files, {
    '笔记.md': '笔记.md 已发布',
    'MEMORY.md': 'MEMORY.md 已发布',
    'journal/有 空格.md': 'journal/有 空格.md 已发布',
  })
  assert.equal(view.revision, git('rev-parse', 'HEAD'))
  assert.match(runShell(view, "cat 'journal/有 空格.md'").text, /已发布/)
  assert.equal(readFileSync(join(cwd, 'MEMORY.md'), 'utf8'), '未提交')
})

test('isolated shell has no real files, secrets, network commands or write access', () => {
  const view = { revision: 'test', files: { 'MEMORY.md': 'demo' } }
  const result = runShell(
    view,
    'printenv; cat /etc/passwd ../keys.json /proc/self/environ .git/config; which curl ssh node',
  )
  assert.doesNotMatch(result.text, /ARK_API_KEY|SSH_AUTH_SOCK|root:x:|BRAIN_HOME|\/bin\/curl/)
  assert.notEqual(result.exitCode, 0)
  for (const cmd of ['echo change > MEMORY.md', 'rm MEMORY.md', 'sed -i s/demo/bad/ MEMORY.md']) {
    assert.notEqual(runShell(view, cmd).exitCode, 0, cmd)
  }
  assert.equal(runShell(view, 'cat MEMORY.md').text, 'demo')
})

test('navigation, matching headings and clipped records are not evidence', () => {
  const view = {
    revision: 'test',
    files: {
      'MEMORY.md':
        '# 核心记忆\n<!-- brain:begin -->\n- [同名](journal/a.md#exp_2)\n<!-- brain:end -->',
      'journal/a.md': [
        '## 2026-12-21 · 同名',
        '> 第一个决定',
        '来源 a · exp_1',
        '## 2026-12-21 · 同名',
        '> ' + 'x'.repeat(49000),
        '来源 a · exp_2',
      ].join('\n'),
    },
  }
  assert.deepEqual(runShell(view, 'cat MEMORY.md').sources, [])
  assert.deepEqual(runShell(view, 'rg 同名 .').sources, [])
  const clipped = runShell(view, 'cat journal/a.md')
  assert.match(clipped.text, /输出已截断/)
  assert.deepEqual(clipped.sources, ['journal/a.md#exp_1'])
  assert.deepEqual(runShell(view, 'rg -n 第一个决定 .').sources, ['journal/a.md#exp_1'])
  assert.deepEqual(runShell(view, 'tail -1 journal/a.md').sources, ['journal/a.md#exp_2'])
})
