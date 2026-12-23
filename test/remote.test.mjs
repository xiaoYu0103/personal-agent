import test from 'node:test'
import assert from 'node:assert/strict'
import { authorize, decodeRequest } from '../dist/remote.js'

test('device allows scoped reads, writes and questions only', () => {
  for (const op of ['status', 'remember', 'recall', 'history', 'review', 'week', 'ask', 'plan-review'])
    authorize(op, {}, '')
  authorize('read', {}, 'exp_00000000-0000-4000-8000-000000000001')
  for (const op of [
    'publish',
    'discard',
    'withdraw',
    'reindex',
    'reflect',
    'dream',
    'catalog',
    'stage',
    'dream-start',
    'dream-result',
    'dream-fail',
    'context',
    'plan-dream',
    'reserve-dream',
    'attach-dream',
    'inbox',
    'batches',
    'diff',
    'browse',
    'find',
    'status;id',
    '__proto__',
  ])
    assert.throws(() => authorize(op, {}, ''))
  for (const kind of ['core', 'goal']) assert.throws(() => authorize('remember', { kind }, 'x'))
  assert.throws(() => authorize('read', {}, '../../keys.json'))
  assert.throws(() => authorize('status', { deep: true }, ''))
  assert.throws(() => authorize('history', { limit: '21' }, ''))
  assert.throws(() => authorize('remember', { send: 'key' }, ''))
})
test('SSH input preserves text without interpreting it as options or shell commands', () => {
  const body = { argv: ['remember', '--key', 'demo'], input: '--help\n$(id); "双引号"' }
  assert.deepEqual(decodeRequest(JSON.stringify(body)), body)
  for (const argv of [[], [{}], ['x\0'], Array(33).fill('x'), 'ask'])
    assert.throws(() => decodeRequest(JSON.stringify({ argv, input: '' })))
  assert.throws(() => decodeRequest('{"argv":["ask"],"input":null}'))
})
