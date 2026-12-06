import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readBranchPreview } from '../branch-preview.js'

test('reads branch changes through the Session Forge Remote', async () => {
  const controller = new AbortController()
  const expected = { ok: true, value: { base: 'origin/main', files: [{ path: 'file.txt' }], omitted: 0 } }
  const remote = { forgePanel: { async localDiff(id, scope, signal) {
    assert.equal(id, 'session-1')
    assert.deepEqual(scope, { kind: 'branch' })
    assert.equal(signal, controller.signal)
    return expected
  } } }
  assert.equal(await readBranchPreview(remote, 'session-1', controller.signal), expected)
})

test('reports unavailable Forge and preserves remote failures', async () => {
  assert.equal((await readBranchPreview({}, 'session-1')).error.code, 'forge-unavailable')
  const failure = { ok: false, error: { code: 'permission-denied', message: 'denied' } }
  const remote = { forgePanel: { localDiff: async () => failure } }
  assert.equal(await readBranchPreview(remote, 'session-1'), failure)
})

test('rejects invalid Session IDs and cancellation without retrying', async () => {
  let calls = 0
  const remote = { forgePanel: { async localDiff() { calls++; return { ok: true, value: {} } } } }
  await assert.rejects(readBranchPreview(remote, ' '), TypeError)
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(readBranchPreview(remote, 'session-1', controller.signal), { name: 'AbortError' })
  assert.equal(calls, 0)
})

test('discards a response after cancellation', async () => {
  const controller = new AbortController()
  const remote = { forgePanel: { async localDiff() {
    controller.abort()
    return { ok: true, value: {} }
  } } }
  await assert.rejects(readBranchPreview(remote, 'session-1', controller.signal), { name: 'AbortError' })
})
