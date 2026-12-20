import type { Context } from '@deepseek-ai/cordis'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { home } from './paths.js'
import { Budget } from './reflection.js'

export const name = 'personal-fallback'
export const inject = ['llm']
const temporary = new Set(['TIMEOUT', 'TRANSPORT', 'RATE_LIMIT', 'SERVER', 'STREAM_CLOSED'])

export function apply(ctx: Context) {
  ctx.on('llm/stream', async function* (options, next) {
    if (options.provider !== 'brain-deepseek') {
      for await (const chunk of next()) {
        if (
          options.provider === 'ark-plan' &&
          chunk.type === 'finish' &&
          chunk.reason.kind === 'error' &&
          !options.signal?.aborted &&
          temporary.has(chunk.reason.failure.code)
        )
          process.stderr.write('\nBRAIN_TRANSIENT\n')
        yield chunk
      }
      return
    }
    const db = new DatabaseSync(join(home, 'runtime.sqlite'))
    try {
      const budget = new Budget(db)
      const batch = randomUUID()
      // Reserve the full context and output allowance at peak uncached rates.
      budget.reserve(batch, options.provider + '/' + options.model, 1048576 * 2 + 4096 * 8)

      for await (const chunk of next()) {
        if (chunk.type === 'usage') budget.settle(batch, chunk.usage, 2, 8)
        yield chunk
      }
    } finally {
      db.close()
    }
  })
}
