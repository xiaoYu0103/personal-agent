/** Trusted mission lives in the application, never in the user's Markdown tree. */
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

export const dreamTimeoutMs = 240000
export type Mode = 'daily' | 'deep'
export type DreamTask = {
  id: string
  mode: Mode
  base: string
  guide: string
  guideHash: string
  lastRunAt: string | null
  lastDreamAt: string | null
  files: string[]
  required: string[]
  autoPublish?: boolean
}

export function loadGuide() {
  let fd: number | undefined
  try {
    fd = openSync(
      new URL('../DREAMING.md', import.meta.url),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
    if (!fstatSync(fd).isFile()) throw Error()
    const guide = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(fd)).trim()
    if (!guide || guide.includes('\0')) throw Error()
    return { guide, guideHash: createHash('sha256').update(guide).digest('hex') }
  } catch {
    throw Error('应用根目录的 DREAMING.md 缺失或无效，已停止整理')
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

export function dreamPrompt(task: DreamTask, now = new Date()) {
  if (!task.guide?.trim() || createHash('sha256').update(task.guide).digest('hex') !== task.guideHash)
    throw Error('Dreaming 准则缺失或校验失败，请检查服务版本并重新预览')
  const deep = task.mode === 'deep'
  const goal = deep
    ? '请从更长的时间尺度重新审视你对用户的理解和整个记忆体系，发现值得关注的变化、联系、错误和改善机会，自主完成必要的维护。近期变化仅供参考，按需选读任何时期的资料。'
    : '请回顾近期新增和变化的经历，结合已有记忆，自主判断并完成值得进行的长期记忆维护。为保证增量进度可靠，请看完变更日记中仍存在的事件正文与来源行。'
  return [
    task.guide,
    '## 本次环境',
    '当前时间 ' +
      now.toISOString() +
      '，当地时间 ' +
      now.toLocaleString('zh-CN', { timeZoneName: 'short' }) +
      '。',
    '上次成功整理的输入时间 ' +
      (task.lastDreamAt ?? '暂无') +
      '，上次同类整理的输入时间 ' +
      (task.lastRunAt ?? '暂无') +
      '。',
    '当前目录是已发布版本 ' +
      task.base +
      ' 的临时副本。read 和 bash 可查阅记忆，临时分析可用 $TMPDIR。write、edit 和 bash 可维护 notes/、wiki/、MEMORY.md，notes/imported/ 和 journal/ 只读。',
    '可用时间约 ' +
      dreamTimeoutMs / 1000 +
      ' 秒。候选与请求合计上限 64 KiB，精选页最多 4000 个 UTF-16 码元。新增或改写页面请保留有效的完整 exp_ 事件 ID。',
    task.autoPublish
      ? '通过校验后更改将自动发布。精选页避免临时安排和敏感细节。'
      : '更改由用户审核后发布。',
    '自上次同类整理以来有变化的日志路径（仅作资料，可能含已移除的路径） ' + JSON.stringify(task.files),
    '## 本次任务 · ' + (deep ? '深度回顾' : '日常整理'),
    goal,
    '完成后简述值得用户关注的变化或不确定之处。',
  ].join('\n\n')
}
