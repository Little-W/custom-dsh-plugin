import test from 'node:test'
import assert from 'node:assert/strict'
import { codexUsage } from './model-usage.js'

test('converts Codex windows and preserves reset time', () => {
  const result = codexUsage({ planType: 'plus', rateLimits: [{ id: 'codex', windows: [
    { windowSeconds: 18000, remainingPercent: 80, resetsAt: 1700000000 },
    { windowSeconds: 604800, remainingPercent: 99 },
    { windowSeconds: 100, remainingPercent: null },
  ] }] })
  assert.equal(result.plan, 'plus')
  assert.deepEqual(result.groups[0].windows.map(item => item.label), ['5 小时限额', '每周限额'])
  assert.equal(result.groups[0].windows[0].resetAt, 1700000000000)
})
