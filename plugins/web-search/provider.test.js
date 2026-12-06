import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from './index.js'

function providerFor(settings, fetcher) {
  let provider
  const old = globalThis.fetch
  globalThis.fetch = fetcher
  const ctx = { get: name => name === 'web' ? { registerSearchProvider(value) { if (value.id === 'studio-search') provider = value; return () => {} }, registerFetchProvider() { return () => {} } } : undefined, provide() {}, effect(fn) { fn() } }
  apply(ctx, { get: () => ({ provider: 'auto', mode: 'fallback', maxResults: 8, timeoutSeconds: 15, cacheSeconds: 0, searxngURL: '', language: 'auto', ...settings }) })
  globalThis.fetch = old
  return provider
}

test('native search provider retains Exa text in the model output', async () => {
  const source = 'Original document details '.repeat(100)
  const provider = providerFor({}, async () => Response.json({ result: { content: [{ type: 'text', text: `Title: Page\nURL: https://example.com/article\nText: ${source}` }] } }))
  const value = await provider.search({ query: 'test', maxResults: 3 }, AbortSignal.timeout(3000))
  assert.equal(value.sources.length, 1)
  assert.ok(value.content.includes(source.trim()))
  assert.equal(value.sources[0].url, 'https://example.com/article')
})

test('Tavily raw content is requested and retained as source text', async () => {
  let request
  const provider = providerFor({ provider: 'tavily' }, async (_url, init) => { request = JSON.parse(init.body); return Response.json({ results: [{ url: 'https://example.com/', title: 'Page', content: 'brief', raw_content: 'More detailed original text' }] }) })
  const value = await provider.search({ query: 'test' }, AbortSignal.timeout(3000))
  assert.equal(request.include_raw_content, 'text')
  assert.ok(value.content.includes('More detailed original text'))
  assert.equal(value.sources[0].snippet, 'brief')
})

test('automatic search falls back after an unavailable provider', async () => {
  const urls = []
  const provider = providerFor({}, async url => { urls.push(String(url)); if (urls.length === 1) return new Response('', { status: 503 }); return new Response('<?xml version="1.0"?><rss><channel><item><title>Source</title><link>https://example.com/</link><description>Relevant text</description></item></channel></rss>') })
  const value = await provider.search({ query: 'test' }, AbortSignal.timeout(3000))
  assert.equal(urls.length, 2)
  assert.equal(value.sources[0].url, 'https://example.com/')
})

test('native OpenAI selection works independently of the studio search settings', async () => {
  const providers = new Map(), calls = []
  let core = { async openAIWebSearch(...args) { calls.push(args); return { sources: [{ url: 'https://example.com/', title: 'Example' }], truncated: false } } }
  const web = { registerSearchProvider(value) { providers.set(value.id, value); return () => {} }, registerFetchProvider() { return () => {} } }
  const ctx = { get: name => name === 'web' ? web : name === 'opencodeProviderCore' ? core : undefined, provide() {}, effect(fn) { fn() } }
  apply(ctx, { get: () => ({ provider: 'auto' }) })
  const openai = providers.get('opencode-openai-web-search')
  assert.equal(openai.available(), true)
  const signal = AbortSignal.timeout(3000)
  const result = await openai.search({ query: 'query', maxResults: 3 }, signal)
  assert.deepEqual(calls[0], ['query', 3, signal])
  assert.equal(result.sources[0].url, 'https://example.com/')
  core = undefined
  assert.equal(openai.available(), true)
  await assert.rejects(openai.search({ query: 'query' }, signal), /OpenCode.*未启用/)
  core = { async openAIWebSearch() { throw new Error('请连接 ChatGPT 账户') } }
  await assert.rejects(openai.search({ query: 'query' }, signal), /请连接 ChatGPT 账户/)
})
