import test from 'node:test'
import assert from 'node:assert/strict'
import { createCopilotAutoRouter } from './copilot-auto.js'

const response = (model = 'selected-model') => Response.json({ selected_model: { id: model }, session_token: 'session-token', expires_at: 2000000000 })
const request = { sessionId: 'session-1', messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }, { type: 'image' }] }] }

test('selects a model, forwards the user request and shares the route within a session', async () => {
  let calls = 0, captured
  const route = createCopilotAutoRouter({ credential: async () => ({ token: 'oauth-token' }), now: () => 1000, fetcher: async (url, init) => { calls++; captured = { url: String(url), ...init }; return response() } })
  const [first, second] = await Promise.all([route(request), route(request)])
  assert.equal(calls, 1)
  assert.equal(first.model, 'selected-model')
  assert.equal(second.token, 'session-token')
  assert.equal(captured.url, 'https://api.githubcopilot.com/auto')
  assert.deepEqual(JSON.parse(captured.body), { prompt: 'hello', has_image: true })
  await route({ ...request, sessionId: 'session-2' })
  assert.equal(calls, 2)
})

test('refreshes the route after expiry and after account changes', async () => {
  let calls = 0, time = 0, token = 'first'
  const route = createCopilotAutoRouter({ credential: async () => ({ token }), now: () => time, fetcher: async () => { calls++; return response() } })
  await route(request); await route(request)
  token = 'second'; await route(request)
  time = 2000000000000; await route(request)
  assert.equal(calls, 3)
})

test('reports failures and rejects invalid route responses', async () => {
  const failure = createCopilotAutoRouter({ credential: async () => ({ token: 'token' }), fetcher: async () => new Response('', { status: 403 }) })
  await assert.rejects(failure(request), error => error.status === 403 && !error.message.includes('token'))
  const invalid = createCopilotAutoRouter({ credential: async () => ({ token: 'token' }), fetcher: async () => Response.json({}) })
  await assert.rejects(invalid(request), /无效/)
  const controller = new AbortController(); controller.abort()
  await assert.rejects(invalid({ ...request, signal: controller.signal }))
})

test('exposes only the active model for the requested session and expires it', async () => {
  let now = 0, count = 0
  const route = createCopilotAutoRouter({ credential: async () => ({ token: 'token' }), now: () => now, fetcher: async () => response(`model-${++count}`) })
  assert.equal(route.currentModel('one'), null)
  await route({ ...request, sessionId: 'one' })
  await route({ ...request, sessionId: 'two' })
  assert.equal(route.currentModel('one'), 'model-1')
  assert.equal(route.currentModel('two'), 'model-2')
  assert.equal(route.currentModel('other'), null)
  now = 2000000000000
  assert.equal(route.currentModel('one'), null)
})
