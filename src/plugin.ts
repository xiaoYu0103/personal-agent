/** Personal memory service registered in an external DSH bundle. */
import type { Context } from '@deepseek-ai/cordis'
import { Memory } from './memory.js'
import { home, vault } from './paths.js'

declare module '@deepseek-ai/cordis' {
  interface Context {
    personalMemory: Memory
  }
}

export const name = 'personal-memory'

export const inject = ['llm']

export function apply(ctx: Context) {
  ctx.effect(() => {
    const memory = new Memory(
      home,
      vault,
      process.env.BRAIN_MODEL
        ? {
            llm: ctx.llm,
            provider: process.env.BRAIN_PROVIDER || 'ark',
            model: process.env.BRAIN_MODEL,
            inputRate: Number(process.env.BRAIN_INPUT_CNY),
            outputRate: Number(process.env.BRAIN_OUTPUT_CNY),
          }
        : undefined,
    )
    ctx.provide('personalMemory', memory)
    return () => memory.close()
  })
}
