import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app, store, pair } from './server.mjs'

test('private data requires same-origin live device, single-use pairing and fresh snapshot', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-auth-'))
  const view = join(dir, 'view.json')
  const db = store(':memory:')
  const server = app(db, 'https://board.test', view)
  t.after(() => {
    server.close()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const call = (path, cookie = '', code = '', origin = 'https://board.test') =>
    new Promise((resolve, reject) => {
      import('node:http').then(({ request }) => {
        const req = request(
          {
            host: '127.0.0.1',
            port: server.address().port,
            path,
            method: 'POST',
            headers: { host: 'board.test', origin, cookie, 'content-type': 'application/json' },
          },
          (r) => {
            let text = ''
            r.on('data', (x) => (text += x))
            r.on('end', () =>
              resolve({ status: r.statusCode, headers: r.headers, data: JSON.parse(text) }),
            )
          },
        )
        req.on('error', reject)
        req.end(JSON.stringify({ code }))
      })
    })
  writeFileSync(view, JSON.stringify({ at: Date.now(), events: ['private'] }))
  assert.equal((await call('/view')).status, 401)
  const old = pair(db)
  const code = pair(db)
  assert.equal((await call('/pair', '', old)).status, 401)
  assert.equal((await call('/pair', '', code, 'https://foreign.test')).status, 403)
  const first = await call('/pair', '', code)
  const cookie = first.headers['set-cookie'][0]
  assert.match(cookie, /Secure; HttpOnly; SameSite=Strict; Max-Age=2592000/)
  const session = cookie.split(';')[0]
  assert.equal((await call('/pair', '', code)).status, 401)
  assert.deepEqual((await call('/view', session)).data.events, ['private'])
  assert.equal((await call('/remember', session)).status, 404)
  assert.equal((await call('/view', session, '', 'https://foreign.test')).status, 403)
  writeFileSync(view, JSON.stringify({ at: 0, events: ['stale'] }))
  assert.equal((await call('/view', session)).status, 503)
  assert.equal((await call('/logout', session)).status, 200)
  assert.equal((await call('/view', session)).status, 401)
  const next = await call('/pair', '', pair(db))
  db.exec('UPDATE tokens SET expires=0')
  assert.equal((await call('/view', next.headers['set-cookie'][0].split(';')[0])).status, 401)
})
