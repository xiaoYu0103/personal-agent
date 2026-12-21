/** Local CLI transport. The per-launch capability stays outside the knowledge repository. */
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import { snapshot } from './snapshot.js'
import { vault, endpoint } from './paths.js'

export const name = 'personal-host'
export const inject = ['personalMemory']

export function apply(ctx: Context) {
  const memory = ctx.personalMemory
  ctx.effect(async () => {
    const interval = Number(process.env.BRAIN_INTERVAL_MINUTES || 60)
    if (!Number.isInteger(interval) || interval < 0 || interval > 1440)
      throw Error('整理间隔需为 0–1440 分钟')
    if (existsSync(endpoint)) {
      const previous = JSON.parse(readFileSync(endpoint, 'utf8'))
      try {
        process.kill(previous.pid, 0)
        throw Error('同一运行库已有服务')
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e
      }
    }
    let lastAlert = ''
    const token = randomBytes(32).toString('hex')
    const server = createServer(async (req, res) => {
      if (
        req.method !== 'POST' ||
        (req.url !== '/' && req.url !== '/snapshot') ||
        req.headers.origin ||
        req.headers.authorization !== 'Bearer ' + token
      ) {
        res.writeHead(403).end()
        return
      }
      res.setHeader('Content-Type', 'application/json')
      res.setHeader('Cache-Control', 'no-store')
      try {
        const chunks: Buffer[] = []
        let size = 0
        for await (const part of req) {
          size += part.length
          if (size > 65536) throw Error('请求过大')
          chunks.push(part)
        }
        const result =
          req.url === '/snapshot'
            ? snapshot(vault)
            : await memory.run(JSON.parse(Buffer.concat(chunks).toString()))
        const notices = memory.alerts()
        if (notices.length && notices.join('。') !== lastAlert)
          res.setHeader('x-brain-attention', encodeURIComponent(notices.join('。')))
        notify()
        res.end(JSON.stringify(result))
      } catch (e) {
        res.writeHead(400).end(JSON.stringify({ error: String(e) }))
      }
    })
    await new Promise<void>((ok, fail) => {
      server.once('error', fail)
      server.listen(0, '127.0.0.1', ok)
    })
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Missing local address')
    const info = JSON.stringify({ port: address.port, token, pid: process.pid })
    try {
      writeFileSync(endpoint, info, { mode: 0o600 })
      console.log('Personal Agent ready')
    } catch (error) {
      server.close()
      throw error
    }
    function notify() {
      const alert = memory.alerts().join('。')
      if (alert && alert !== lastAlert) console.warn('Personal Agent · ' + alert)
      lastAlert = alert
    }
    function organizePending() {
      try {
        memory.tick()
        notify()
      } catch (e) {
        console.error('自动整理失败', String(e))
      }
    }
    if (interval) organizePending()
    const timer = interval ? setInterval(organizePending, interval * 60000) : undefined
    return async () => {
      clearInterval(timer)
      await new Promise<void>((ok) => server.close(() => ok()))
      if (existsSync(endpoint) && readFileSync(endpoint, 'utf8') === info) unlinkSync(endpoint)
    }
  })
}
