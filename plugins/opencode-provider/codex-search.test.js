import assert from 'node:assert/strict'
import test from 'node:test'
import { codexSubscriptionSearch } from './codex-search.js'

test('searches with the selected subscription and returns only valid unique sources', async () => {
  let request
  const result = await codexSubscriptionSearch({ credential: { access: 'secret', accountId: 'account' }, query: 'current news', maxResults: 1, fetcher: async (url, init) => {
    request = { url, ...init }
    return Response.json({ results: [{ url: 'https://example.com/a', title: 'Example', snippet: 'Summary' }, { url: 'https://example.com/a' }, { url: 'javascript:alert(1)' }, { url: 'https://example.org/' }] })
  } })
  assert.equal(request.url, 'https://chatgpt.com/backend-api/codex/alpha/search')
  assert.equal(request.headers.authorization, 'Bearer secret')
  assert.equal(request.headers['chatgpt-account-id'], 'account')
  assert.equal(JSON.parse(request.body).commands.search_query[0].q, 'current news')
  assert.deepEqual(result, { sources: [{ url: 'https://example.com/a', title: 'Example', snippet: 'Summary' }], truncated: true })
})

test('handles missing authorization, invalid responses and HTTP failures safely', async () => {
  await assert.rejects(codexSubscriptionSearch({ credential: {}, query: 'x' }), /连接 Codex/)
  await assert.rejects(codexSubscriptionSearch({ credential: { access: 'secret', accountId: 'account' }, query: '', fetcher() { throw Error('unexpected') } }), /搜索词/)
  await assert.rejects(codexSubscriptionSearch({ credential: { access: 'secret', accountId: 'account' }, query: 'x', fetcher: async () => new Response('secret', { status: 401 }) }), e => e.status === 401 && !e.message.includes('secret'))
  await assert.rejects(codexSubscriptionSearch({ credential: { access: 'secret', accountId: 'account' }, query: 'x', fetcher: async () => Response.json({}) }), /格式无效/)
})

test('retries temporary server errors and rejects oversized responses', async () => {
  let attempts = 0
  const args = { credential: { access: 'secret', accountId: 'account' }, query: 'x' }
  const result = await codexSubscriptionSearch({ ...args, fetcher: async () => ++attempts === 1 ? new Response('busy', { status: 503 }) : Response.json({ results: [] }) })
  assert.equal(attempts, 2)
  assert.deepEqual(result.sources, [])
  await assert.rejects(codexSubscriptionSearch({ ...args, fetcher: async () => new Response('x', { headers: { 'content-length': String(3 * 1024 * 1024) } }) }), /响应过大/)
})
