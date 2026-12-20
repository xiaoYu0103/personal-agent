import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes, createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
const hash = (s) => createHash('sha256').update(s).digest('hex')
const day = 86400000
const name = '__Host-brain'
const cookie = (key, ttl) =>
  name + '=' + key + '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=' + ttl

export function store(file) {
  const db = new DatabaseSync(file)
  db.exec(
    'PRAGMA busy_timeout=2000; CREATE TABLE IF NOT EXISTS tokens(id INTEGER PRIMARY KEY AUTOINCREMENT, digest TEXT UNIQUE, kind TEXT, expires INTEGER, seen INTEGER)',
  )
  db.prepare('DELETE FROM tokens WHERE expires<=?').run(Date.now())
  return db
}
export function pair(db) {
  const code = randomBytes(8).toString('hex')
  db.exec("DELETE FROM tokens WHERE kind='pair'")
  db.prepare("INSERT INTO tokens(digest,kind,expires) VALUES (?,'pair',?)").run(
    hash(code),
    Date.now() + 600000,
  )
  return code
}
export function app(db, origin, snapshot) {
  const files = new Map(
    ['index.html', 'style.css', 'app.js'].map((f) => [f, readFileSync(new URL(f, import.meta.url))]),
  )
  return createServer({ requestTimeout: 10000, maxHeaderSize: 8192 }, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    )
    const send = (code, data = {}) =>
      res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(data))
    try {
      const path = req.url
      if ('https://' + req.headers.host !== origin) return send(403)
      if (req.method === 'GET' && ['/', '/style.css', '/app.js'].includes(path)) {
        const file = path === '/' ? 'index.html' : path.slice(1)
        return res
          .writeHead(200, {
            'Content-Type':
              { '/': 'text/html', '/style.css': 'text/css', '/app.js': 'application/javascript' }[path] +
              '; charset=utf-8',
          })
          .end(files.get(file))
      }
      if (
        req.method !== 'POST' ||
        req.headers.origin !== origin ||
        req.headers['content-type'] !== 'application/json'
      )
        return send(403)
      if (path === '/pair') {
        let body = ''
        for await (const part of req) {
          body += part
          if (body.length > 256) return send(413)
        }
        const code = JSON.parse(body).code
        if (typeof code !== 'string' || !/^[0-9a-f]{16}$/.test(code)) return send(401)
        if (
          !db
            .prepare("DELETE FROM tokens WHERE digest=? AND kind='pair' AND expires>?")
            .run(hash(code), Date.now()).changes
        )
          return send(401)
        const token = randomBytes(32).toString('hex')
        db.prepare("INSERT INTO tokens(digest,kind,expires,seen) VALUES (?,'session',?,?)").run(
          hash(token),
          Date.now() + 30 * day,
          Date.now(),
        )
        res.setHeader('Set-Cookie', cookie(token, 30 * 86400))
        return send(200)
      }
      const token = req.headers.cookie?.match(/(?:^|;\s*)__Host-brain=([a-f0-9]{64})(?:;|$)/)?.[1]
      const auth =
        token &&
        db
          .prepare(
            "UPDATE tokens SET seen=? WHERE digest=? AND kind='session' AND expires>? RETURNING id,expires",
          )
          .get(Date.now(), hash(token), Date.now())
      if (!auth) return send(401)
      if (path === '/logout') {
        db.prepare('DELETE FROM tokens WHERE id=?').run(auth.id)
        res.setHeader('Set-Cookie', cookie('', 0))
        return send(200)
      }
      if (path !== '/view') return send(404)
      const view = JSON.parse(readFileSync(snapshot, 'utf8'))
      if (!(Math.abs(Date.now() - view.at) < 180000)) return send(503)
      return send(200, { ...view, auth })
    } catch {
      return send(503)
    }
  })
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.umask(0o077)
  const db = store('/var/lib/brain-board/access.sqlite')
  switch (process.argv[2]) {
    case 'pair':
      console.log(pair(db))
      break
    case 'list':
      console.table(
        db
          .prepare(
            "SELECT id,datetime(seen/1000,'unixepoch') AS lastUTC,datetime(expires/1000,'unixepoch') AS expiresUTC FROM tokens WHERE kind='session'",
          )
          .all(),
      )
      break
    case 'revoke':
      console.log(db.prepare('DELETE FROM tokens WHERE id=?').run(Number(process.argv[3])).changes)
      break
    case 'serve':
      app(db, process.env.BRAIN_BOARD_ORIGIN, '/run/brain-export/view.json').listen(18461, '127.0.0.1')
      break
    default:
      throw Error('pair | list | revoke ID | serve')
  }
}
