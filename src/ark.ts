/** One online inference call. Never follow redirects, retry or fall back to another account. */
export async function* ark(
  model: string,
  system: string,
  text: string,
  maxTokens: number,
  signal: AbortSignal,
) {
  const key = process.env.ARK_API_KEY?.trim()
  if (!key) throw Error('缺少 ARK_API_KEY')
  const response = await fetch('https://ark.cn-beijing.volces.com/api/v3/chat/completions', {
    method: 'POST',
    redirect: 'error',
    signal,
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      stream: false,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: text },
      ],
    }),
  })
  if (!response.ok) throw Error('方舟请求失败 HTTP ' + response.status)
  const data = (await response.json()) as {
    usage?: { prompt_tokens: number; completion_tokens: number }
    choices?: { finish_reason: string; message?: { content: string } }[]
  }
  const choice = data.choices?.[0]
  if (data.usage)
    yield {
      type: 'usage',
      usage: {
        inputTokens: data.usage.prompt_tokens,
        outputTokens: data.usage.completion_tokens,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    } as const
  if (typeof choice?.message?.content === 'string')
    yield { type: 'text-delta', text: choice.message.content } as const
  yield { type: 'finish', reason: { kind: choice?.finish_reason } } as const
}
