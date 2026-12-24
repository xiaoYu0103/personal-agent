#!/usr/bin/env node
/** Thin local client. Input text can be piped without appearing in shell history. */
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import type { DreamTask } from './dream-policy.js'
import { ask, planReview, dreaming } from './plan.js'
import { endpoint } from './paths.js'

import { authorize, forward, remoteEnabled, incoming } from './remote.js'
import { spawnSync } from 'node:child_process'
const device = process.env.BRAIN_GATEWAY
let operation = 'denied'
function audit(outcome: string) {
  if (device)
    spawnSync('/usr/bin/logger', [
      '-t',
      'brain-gateway',
      '--',
      JSON.stringify({ device, operation, outcome }),
    ])
}
async function main() {
  const remote = device ? await incoming() : undefined
  const argv = remote?.argv ?? process.argv.slice(2)
  const {
    values,
    positionals: [command, ...rest],
  } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      key: { type: 'string' },
      source: { type: 'string' },
      date: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      tag: { type: 'string' },
      limit: { type: 'string' },
      kind: { type: 'string' },
      title: { type: 'string' },
      related: { type: 'string' },
      send: { type: 'string' },
      scheduled: { type: 'boolean' },
      deep: { type: 'boolean' },

      replaces: { type: 'string' },
      review: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  })
  if (device && (!command || values.help)) throw Error()
  if (!command || values.help) {
    console.log(
      [
        'brain remember [text] --key ID [--date YYYY-MM-DD] [--source REF] [--tag TAG]',
        '  [--kind journal|episode|knowledge|goal|core] [--title TITLE] [--related ID] [--replaces exp_ID] [--review]',
        'brain ask "question"',
        'brain recall [query] [--date DAY] [--from DAY] [--to DAY] [--tag TAG] [--limit N]',
        'brain inbox | withdraw exp_ID | dream [--deep] [--send PREVIEW]',
        'brain history [query] [--from DAY] [--to DAY] [--tag TAG] [--limit N]',
        'brain plan-review [query] [--from DAY] [--to DAY] [--tag TAG] [--limit N] [--send PREVIEW]',
        'brain read ID | review YYYY-MM-DD | week YYYY-MM-DD | reindex',
        'brain stage [--limit N] | diff ID | reflect ID | publish ID | discard ID | batches | status',
      ].join('\n'),
    )
    return
  }
  let input = rest.join(' ')
  if (['remember', 'ask'].includes(command) && !input && !process.stdin.isTTY)
    input = (remote?.input ?? readFileSync(0, 'utf8')).trim()
  if (values.deep && command !== 'dream') throw Error('--deep 仅用于 dream')
  if (
    values.scheduled &&
    (device ||
      remoteEnabled() ||
      command !== 'dream' ||
      values.send ||
      (values.deep ? process.env.BRAIN_DEEP_DREAM_AUTO : process.env.BRAIN_DREAM_AUTO) !== '1')
  )
    throw Error('未授权自动整理')
  if (remote) {
    authorize(command, values, input)
    operation = command
    audit('accepted')
    if (command === 'ask' || (command === 'plan-review' && values.send)) {
      const keys = JSON.parse(readFileSync('/var/lib/pabrain/keys.json', 'utf8'))
      process.env.ARK_API_KEY = keys.ark
      process.env.BRAIN_DEEPSEEK_API_KEY = keys.deepseek
    }
  } else if (remoteEnabled()) {
    authorize(command, values, input)
    return forward(argv, rest.length ? '' : input)
  }
  const plan = command === 'plan-review'
  if (plan && (values.date || (!input.trim() && !values.tag && !values.from && !values.to)))
    throw Error('请用主题、--tag 或 --from/--to 限定复盘范围')
  const dream = command === 'dream'
  if (values.send && !plan && !dream) throw Error('--send 仅用于 plan-review 或 dream')
  if (command.startsWith('dream-') || command === 'context') throw Error('内部操作')
  let host: { port: number; token: string }
  try {
    host = JSON.parse(readFileSync(endpoint, 'utf8'))
  } catch {
    throw Error('找不到本地服务，请先启动 personal Profile')
  }
  async function request(payload: object) {
    const response = await fetch('http://127.0.0.1:' + host.port + '/', {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + host.token, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(90000),
    })
    const result = (await response.json()) as { error?: string; records?: unknown }
    const attention = response.headers.get('x-brain-attention')
    if (attention) console.error(decodeURIComponent(attention))
    if (!response.ok) throw Error(result.error || '请求失败')
    return result
  }
  if (command === 'ask') {
    if (Object.keys(values).length) throw Error('ask 仅接受独立问题')
    console.log(
      JSON.stringify(
        await ask(
          input,
          process.env.BRAIN_INJECT_CONTEXT === '1'
            ? ((await request({ command: 'context' })) as { revision: string; body: string })
            : undefined,
        ),
        null,
        2,
      ),
    )
    return
  }
  if (dream && values.scheduled) {
    const p = (await request({ command: 'dream', deep: values.deep })) as {
      preview?: string
      status: string
    }
    if (!p.preview) {
      console.log(JSON.stringify({ status: p.status }))
      return
    }
    values.send = p.preview
  }
  if (dream && values.send) {
    if (!process.env.ARK_API_KEY) throw Error('需要 Agent Plan 专属密钥')
    const task = (await request({
      command: 'dream-start',
      preview: values.send,
      deep: values.deep,
    })) as DreamTask
    try {
      if (task.mode !== (values.deep ? 'deep' : 'daily'))
        throw Error('Dreaming 模式不一致，请检查服务版本并重新预览')
      const autoPublish = values.scheduled === true && process.env.BRAIN_DREAM_PUBLISH === '1'
      const { answer, changes } = await dreaming({ ...task, autoPublish })
      const result = (await request({
        command: 'dream-result',
        key: task.id,
        changes,
        autoPublish,
      })) as { status: string; output?: string }
      if (autoPublish && result.status === 'draft') throw Error('宿主版本未支持自动发布，请核验候选')
      console.log(
        JSON.stringify(
          values.scheduled
            ? { status: result.status, output: result.output }
            : { ...result, mode: task.mode, answer },
          null,
          2,
        ),
      )
    } catch (error) {
      await request({ command: 'dream-fail', key: task.id }).catch(() => {})
      throw error
    }
    return
  }
  const result = await request({ command: plan ? 'history' : command, input, ...values })
  if (device && command === 'status') Object.assign(result, { transport: 'ssh', device })
  if (plan) console.log(JSON.stringify(planReview(result, values.send), null, 2))
  else if (command === 'diff') console.log(result)
  else console.log(JSON.stringify(result, null, 2))
}
main()
  .then(() => audit('ok'))
  .catch((error) => {
    if (device) {
      audit('failed')
      process.exitCode = 1
      return
    }
    console.error(error.message)
    process.exitCode = 1
  })
