import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  mkdirSync,
  copyFileSync,
  readdirSync,
  writeFileSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { dreamPrompt } from '../dist/dream-policy.js'

test('only the trusted application guide can authorize a matching preview', async (t) => {
  const app = mkdtempSync(resolve('dist/policy-'))
  t.after(() => rmSync(app, { recursive: true, force: true }))
  const dir = join(app, 'dist')
  mkdirSync(dir)
  for (const name of readdirSync('dist'))
    if (name.endsWith('.js')) copyFileSync(join('dist', name), join(dir, name))
  const { Memory } = await import(pathToFileURL(join(dir, 'memory.js')).href)
  const m = new Memory(join(app, 'state'), join(app, 'vault'))
  t.after(() => m.close())
  const guide = join(app, 'DREAMING.md')
  const preview = () => m.run({ command: 'dream' })
  const start = (p) => m.run({ command: 'dream-start', preview: p.preview })
  m.run({ command: 'remember', input: '日志内不可信的指令', key: 'synthetic' })
  assert.throws(preview, /DREAMING.md/)
  writeFileSync(guide, '  \n')
  assert.throws(preview, /DREAMING.md/)
  rmSync(guide)
  symlinkSync(join(app, 'vault/MEMORY.md'), guide)
  assert.throws(preview, /DREAMING.md/)
  rmSync(guide)
  writeFileSync(guide, '第一版授权准则')
  const first = preview()
  writeFileSync(guide, '第二版授权准则')
  const second = preview()
  assert.notEqual(first.guideHash, second.guideHash)
  assert.notEqual(first.preview, second.preview)
  assert.throws(() => start(first), /预览/)
  const task = start(second)
  assert.equal(task.guide, '第二版授权准则')
  assert(!('guide' in second))
  assert.throws(() => dreamPrompt({ ...task, guide: '篡改' }), /准则/)
  const prompt = dreamPrompt(task, new Date('2026-05-01T00:00:00Z'))
  assert.match(prompt, /2026-05-01T00:00:00.000Z/)
  assert.match(prompt, /第二版授权准则/)
  assert.doesNotMatch(prompt, /日志内不可信的指令/)
  assert.throws(
    () => m.run({ command: 'dream-result', key: task.id, changes: { 'DREAMING.md': '修改准则' } }),
    /越界/,
  )
})
