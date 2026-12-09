import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CordisAgentHost } from '../lib/agent/agents-host.js'
import { conversationCheckpoint } from '../lib/orchestrator/checkpoint.js'

test('live checkpoints process only new events and match complete replay', async () => {
  const journal = [
    { type: 'request/header', data: {} },
    { type: 'request/header', data: {} },
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'task' }] } },
    { type: 'team/member', data: { teamId: 'session', member: { id: 'child', role: 'worker' } } },
    { type: 'team/task', data: { teamId: 'session', task: { id: 'task-1', revision: 1 } } },
    { type: 'team/message/queued', data: { teamId: 'session', message: { id: 'message-1', text: 'hello' } } },
    { type: 'team/message/delivered', data: { teamId: 'session', messageId: 'message-1' } },
    { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [{ content: 'new' }] } },
    { type: 'todo/write', data: { todos: [{ content: 'finish', status: 'in_progress' }] } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'result' }] } } },
    { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] } },
    { type: 'team/task', data: { teamId: 'session', task: { id: 'task-1', revision: 2 } } }
  ].map((event, seq) => ({ ...event, seq }))
  const calls = []
  let length = 2
  const session = { inheritedEventCount: 2, get seq() { return length }, snapshotEvents(start = 0) { calls.push(start); return journal.slice(start, length) } }
  const agent = { session, status: 'running' }
  const host = new CordisAgentHost({ get(name) { return name === 'agents' ? { get: () => agent } : undefined } })
  for (length = 2; length <= journal.length; length++) {
    const view = await host.captureSessionState('session')
    assert.deepEqual(view, conversationCheckpoint('session', journal.slice(2, length), 'running'))
  }
  assert.deepEqual(calls.slice(0, 4), [2, 2, 3, 4])
  assert.ok(host.checkpointCache.get('session').session instanceof WeakRef)
  host.dispose()
  assert.equal(host.checkpointCache.size, 0)
})

test('inactive session checkpoints are reused only while the stored revision is unchanged', async () => {
  let revision = 'one', reads = 0, disposed = 0, stats = 0
  const service = { identity: {}, async stat() { stats++; return { revision } } }
  const query = { async observeSession() { reads++; const cut = revision; return { source: 'prepared', revision: cut, inheritedEventCount: 0,
    events: [{ type: 'user/message', seq: 0, data: { source: { kind: 'user' }, content: [{ type: 'text', text: cut }] } }],
    [Symbol.dispose]() { disposed++ } } } }
  const host = new CordisAgentHost({ get(name) { return name === 'agents' ? { get: () => undefined } : name === 'sessionQuery' ? query : name === 'sessionPersistence' ? { ...service } : undefined } })
  const first = await host.captureSessionState('session')
  first.lastTask = 'changed by caller'
  const second = await host.captureSessionState('session')
  assert.equal(second.lastTask, 'one')
  assert.equal(reads, 1); assert.equal(disposed, 1); assert.equal(stats, 1)
  revision = 'two'
  const third = await host.captureSessionState('session')
  assert.equal(third.lastTask, 'two')
  assert.equal(reads, 2); assert.equal(disposed, 2)
  host.dispose()
})

test('replacing a live session invalidates the incremental state', async () => {
  let session = { seq: 1, inheritedEventCount: 0, snapshotEvents: () => [{ type: 'user/message', seq: 0, data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'first' }] } }] }
  const host = new CordisAgentHost({ get(name) { return name === 'agents' ? { get: () => ({ session, status: 'idle' }) } : undefined } })
  assert.equal((await host.captureSessionState('id')).lastTask, 'first')
  session = { ...session, snapshotEvents: () => [{ type: 'user/message', seq: 0, data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'second' }] } }] }
  assert.equal((await host.captureSessionState('id')).lastTask, 'second')
})

test('large checkpoints and a large number of sessions do not grow the cache without bound', () => {
  const host = new CordisAgentHost({ get() {} })
  host.rememberCheckpoint('large', { view: { text: 'x'.repeat(2 * 1024 * 1024) } })
  assert.equal(host.checkpointCache.size, 0)
  for (let i = 0; i < 180; i++) host.rememberCheckpoint(String(i), { view: { text: 'small' } })
  assert.equal(host.checkpointCache.size, 128)
  assert.ok(host.checkpointCacheBytes <= 8 * 1024 * 1024)
  host.dispose()
  host.rememberCheckpoint('late', { view: { text: 'small' } })
  assert.equal(host.checkpointCache.size, 0)
})

test('stored-to-live transition during revision lookup reads the live session', async () => {
  let active, revision = 'one'
  const service = { identity: {}, async stat() { active = { status: 'running', session: { seq: 1, inheritedEventCount: 0, snapshotEvents: () => [{ type: 'user/message', seq: 0, data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'live' }] } }] } }; return { revision } } }
  const query = { async observeSession() { return { source: 'prepared', revision, inheritedEventCount: 0, events: [], [Symbol.dispose]() {} } } }
  const host = new CordisAgentHost({ get(name) { return name === 'agents' ? { get: () => active } : name === 'sessionQuery' ? query : name === 'sessionPersistence' ? service : undefined } })
  await host.captureSessionState('id')
  assert.equal((await host.captureSessionState('id')).lastTask, 'live')
})

test('a replacement persistence service with the same revision is read again', async () => {
  let service = { identity: {}, async stat() { return { revision: 'same' } } }, reads = 0
  const query = { async observeSession() { reads++; return { source: 'prepared', revision: 'same', inheritedEventCount: 0, events: [], [Symbol.dispose]() {} } } }
  const host = new CordisAgentHost({ get(name) { return name === 'agents' ? { get: () => undefined } : name === 'sessionQuery' ? query : name === 'sessionPersistence' ? service : undefined } })
  await host.captureSessionState('id')
  service = { identity: {}, async stat() { return { revision: 'same' } } }
  await host.captureSessionState('id')
  assert.equal(reads, 2)
})

test('many active changes and inactive captures do not repeatedly scan history', async () => {
  const events = [], starts = []
  const session = { get seq() { return events.length }, inheritedEventCount: 0, snapshotEvents(start) { starts.push(start); return events.slice(start) } }
  const service = { identity: {}, async stat() { return { revision: 'fixed' } } }
  let storedReads = 0
  const query = { async observeSession() { storedReads++; return { source: 'prepared', revision: 'fixed', inheritedEventCount: 0, events: [], [Symbol.dispose]() {} } } }
  const host = new CordisAgentHost({ get(name) { return name === 'agents' ? { get: id => id === 'live' ? { status: 'running', session } : undefined } : name === 'sessionQuery' ? query : name === 'sessionPersistence' ? { ...service } : undefined } })
  for (let i = 0; i < 1000; i++) {
    events.push({ type: 'turn/end', seq: i, data: {} })
    await host.captureSessionState('live')
    await host.captureSessionState('stored')
  }
  assert.equal(storedReads, 1)
  assert.equal(starts.length, 1000)
  assert.ok(starts.every((start, index) => start === index))
})
