/** DSH sees only a read-only memory interface. Tool responses are untrusted data. */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { readFileSync } from 'node:fs'
import { endpoint } from './paths.js'
export const name = 'personal-markdown-reader'
export const inject = ['tools']
export function apply(ctx: Context) {
  const { port, token } = JSON.parse(readFileSync(endpoint, 'utf8'))
  let count = 0
  for (const [command, description] of [
    [
      'browse',
      '读取 MEMORY.md 目录，或按目录或搜索结果中的准确相对路径（含 #exp_...）阅读单条 Markdown 原文。',
    ],
    ['find', '在 Markdown 正文、日期和标题查找一个字面词，返回匹配标题及阅读地址。无结果时改用短词。'],
  ] as const) {
    ctx.tools.register(
      defineTool({
        name: command === 'browse' ? 'memory_read' : 'memory_search',
        description,
        parameters: {
          input: {
            type: 'string',
            required: true,
            description: command === 'browse' ? 'MEMORY.md 或完整阅读地址' : '一个搜索词',
          },
        },
        output: {
          schema: { type: 'string' },
          render: (_args, value) => [{ type: 'text', text: value }],
        },
        async execute({ input }, exec) {
          if (++count > 14) throw Error('已达本次阅读上限，请基于已有材料作答')
          const response = await fetch('http://127.0.0.1:' + port + '/', {
            method: 'POST',
            redirect: 'error',
            signal: exec.signal,
            headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: JSON.stringify({ command, input }),
          })
          if (!response.ok) return '无法读取，请检查目录并更正地址'
          const text = (await response.json()) as string
          process.stderr.write('BRAIN_TRACE ' + JSON.stringify({ command, input }) + '\n')
          return text
        },
      }),
    )
  }
}
