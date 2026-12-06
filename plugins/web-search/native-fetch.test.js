import test from 'node:test'
import assert from 'node:assert/strict'
import { NativeFetchProvider } from './native-fetch.js'

test('reads HTML through the native fetch interface', async () => {
  const provider = new NativeFetchProvider(async () => new Response('<h1>原始页面</h1>', { headers: { 'content-type': 'text/html; charset=utf-8' } }))
  const result = await provider.fetch({ url: 'https://example.com/' }, AbortSignal.timeout(1000))
  assert.equal(result.statusCode, 200)
  assert.equal(result.body.kind, 'html')
  assert.match(result.body.content, /原始页面/)
  assert.equal(result.truncated, false)
})

test('follows same-origin redirects and blocks cross-origin redirects', async () => {
  let calls = 0
  const provider = new NativeFetchProvider(async () => ++calls === 1 ? new Response(null, { status: 302, headers: { location: '/article' } }) : new Response('content', { headers: { 'content-type': 'text/plain' } }))
  assert.equal((await provider.fetch({ url: 'https://example.com/' })).url, 'https://example.com/article')
  const other = new NativeFetchProvider(async () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } }))
  await assert.rejects(other.fetch({ url: 'https://example.com/' }), /重定向到其他来源/)
})

test('bounds large content and rejects unsupported types', async () => {
  const provider = new NativeFetchProvider(async () => new Response('a'.repeat(110000), { headers: { 'content-type': 'text/plain' } }))
  const result = await provider.fetch({ url: 'https://example.com/' })
  assert.equal(result.body.content.length, 100000)
  assert.equal(result.truncated, true)
  const binary = new NativeFetchProvider(async () => new Response('x', { headers: { 'content-type': 'application/octet-stream' } }))
  await assert.rejects(binary.fetch({ url: 'https://example.com/' }), /不支持读取网页类型/)
  await assert.rejects(provider.fetch({ url: 'https://user:pass@example.com/' }), /不含账户信息/)
})

test('decodes non-UTF-8 text according to the response charset', async () => {
  const provider = new NativeFetchProvider(async () => new Response(Uint8Array.from([0xc4,0xe3,0xba,0xc3]), { headers: { 'content-type': 'text/plain; charset=gbk' } }))
  assert.equal((await provider.fetch({ url: 'https://example.com/' })).body.content, '你好')
})
