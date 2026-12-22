import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, linkSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { bash } from '../dist/native.js'
import { collect, scoped, workspace } from '../dist/workspace.js'

const view = {
  revision: 'synthetic',
  files: {
    'journal/a.md': 'first\nsecond\n',
    'MEMORY.md': 'core',
    'notes/imported/a.md': 'protected',
    'wiki/test.md': 'old',
  },
}
function setup(t) {
  const work = workspace(view)
  t.after(() => work.close())
  return {
    ...work,
    run: (cmd, dream = false, timeout = 5000) => bash(work.dir, dream, cmd, '.', timeout),
  }
}
test('native Python, pipes and scratch work without host secrets, network or write access', async (t) => {
  const { dir, root, run } = setup(t)
  writeFileSync(join(dir, 'secret'), 'synthetic-canary')
  const server = createServer((socket) => socket.destroy())
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const result = await run(
    `python3 -c "print(len(open('journal/a.md').readlines()))" > "$TMPDIR"/count && cat "$TMPDIR"/count | awk '{print $1+10}'`,
  )
  assert.equal(result.stdout.text.trim(), '12', result.stderr.text)
  for (const cmd of [
    'cat ../secret',
    'cat ../snapshot.json',
    'cat ../trace',
    'cat /etc/passwd',
    'echo x > wiki/test.md',
    'rm journal/a.md',
    'echo x > MEMORY.md',
    `python3 -c "import socket; socket.create_connection(('127.0.0.1',${server.address().port}),1)"`,
  ]) {
    const r = await run(cmd)
    assert.notEqual(r.exitCode, 0, cmd)
    assert.doesNotMatch(r.stdout.text, /synthetic-canary/)
  }
  assert.doesNotMatch((await run('env')).stdout.text, /BRAIN_|SSH_|ARK_API|DSH_|DEEPSEEK/)
  assert.deepEqual(Object.keys(collect(root, view)), [])
})
test('Dreaming can reorganize derived Markdown only, never the published or control data', async (t) => {
  const { dir, root, run } = setup(t)
  const r = await run(
    'mkdir -p wiki/project && mv wiki/test.md wiki/project/a.md && echo note > notes/n.md && echo chosen > MEMORY.md',
    true,
  )
  assert.equal(r.exitCode, 0, r.stderr.text)
  for (const cmd of [
    'echo x >> journal/a.md',
    'rm journal/a.md',
    'echo x > notes/imported/a.md',
    'echo x > ../trace',
    'cat ../snapshot.json',
  ]) {
    assert.notEqual((await run(cmd, true)).exitCode, 0, cmd)
  }
  assert.deepEqual(
    { ...collect(root, view) },
    {
      'wiki/test.md': null,
      'wiki/project/a.md': 'old',
      'notes/n.md': 'note\n',
      'MEMORY.md': 'chosen\n',
    },
  )
  assert.equal(readFileSync(join(dir, 'trace'), 'utf8').trim(), '')
  assert.equal(view.files['wiki/test.md'], 'old')
})
test('filesystem provider and final diff independently reject links, traversal and non-memory files', (t) => {
  const { dir, root } = setup(t)
  for (const file of [
    '../secret.md',
    '/etc/passwd',
    'journal/a.md',
    'notes/imported/a.md',
    'notes/.git/config',
  ])
    assert.throws(() => scoped(root, file, true))
  const bad = join(root, 'wiki/escape.md')
  symlinkSync(join(dir, 'trace'), bad)
  assert.throws(() => scoped(root, bad))
  assert.throws(() => collect(root, view))
})
test('hard links to protected content are rejected', (t) => {
  const { root } = setup(t)
  linkSync(join(root, 'journal/a.md'), join(root, 'wiki/other.md'))
  assert.throws(() => collect(root, view))
})
test('timeout stops pending children, cleanup removes the workspace', async (t) => {
  const { dir, run, close } = setup(t)
  const r = await run('sleep 10 & wait', false, 150)
  assert(r.timedOut)
  close()
  assert(!existsSync(dir))
})
