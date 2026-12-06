import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parsePreview, previewUrl, publicAddress, registerLinkPreview } from './link-preview.js'

test('extracts bounded readable preview metadata and resolves image URLs', () => {
  const data = parsePreview(`<title>Fallback</title><meta content="FEX &amp; Linux" property="og:title"><meta name='description' content='An emulator'><meta property="og:image" content="/cover.png">`, 'https://example.com/docs')
  assert.deepEqual(data, { title:'FEX & Linux', description:'An emulator', imageUrl:'https://example.com/cover.png' })
  assert.equal(parsePreview('<title>Fallback &amp; title</title>', 'https://example.com').title, 'Fallback & title')
  assert.equal(parsePreview('<meta property="og:image" content="http://127.0.0.1/a">', 'https://example.com').imageUrl, undefined)
})

test('limits previews to public HTTP and HTTPS addresses', () => {
  for (const url of ['file:///etc/passwd', 'http://127.0.0.1/', 'http://[::1]/', 'http://169.254.169.254/', 'http://user:secret@example.com/', 'https://localhost/']) assert.equal(previewUrl(url), undefined)
  for (const address of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.1.1', '::1', '::ffff:127.0.0.1', 'fc00::1', 'fe80::1']) assert.equal(publicAddress(address), false, address)
  assert.equal(publicAddress('1.1.1.1'), true)
  assert.equal(publicAddress('2606:4700:4700::1111'), true)
})

test('serves cached metadata and bounded image responses through authenticated connection routes', async () => {
  let route; const calls=[]
  registerLinkPreview({ connection:{ fetch:{ register(value) { route=value } } } }, async (url, options) => {
    calls.push({ url, image: options.image })
    return options.image ? { data:Buffer.from('image'), type:'image/png', url } : { data:Buffer.from('<meta property="og:title" content="Title">'), type:'text/html', url }
  })
  const invoke = body => route.fetch(new Request('http://local/api/studio-codex-link-preview', { method:'POST', body:JSON.stringify(body) }))
  assert.equal(route.path, '/api/studio-codex-link-preview')
  assert.deepEqual(await (await invoke({url:'https://example.com/a'})).json(), { title:'Title', description:'' })
  assert.equal((await invoke({url:'https://example.com/a'})).status, 200)
  assert.equal(calls.length, 1)
  const image = await invoke({url:'https://example.com/image.png',image:true})
  assert.equal(image.headers.get('content-type'),'image/png')
  assert.equal(await image.text(),'image')
  assert.equal((await invoke({url:'http://127.0.0.1/'})).status, 400)
  assert.equal(calls.length, 2)
})

test('retries a transient network failure without repeating rejected requests', async () => {
  let route, calls=0
  registerLinkPreview({connection:{fetch:{register(value){route=value}}}},async url=>{
    calls++
    if(calls===1) throw Object.assign(new Error('connection reset'),{code:'ECONNRESET'})
    return {url,type:'text/html',data:Buffer.from('<title>Ready</title>')}
  })
  const response=await route.fetch(new Request('http://local/api/studio-codex-link-preview',{method:'POST',body:JSON.stringify({url:'https://example.com/'})}))
  assert.equal(response.status,200)
  assert.equal((await response.json()).title,'Ready')
  assert.equal(calls,2)
})
