import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { request as httpRequest, Agent as HttpAgent } from 'node:http'
import { request as httpsRequest, Agent as HttpsAgent } from 'node:https'
import { connect as connectTls } from 'node:tls'

const denied = new BlockList()
for (const [address, bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.168.0.0',16],['198.18.0.0',15],['224.0.0.0',4],['240.0.0.0',4]]) denied.addSubnet(address,bits,'ipv4')
for (const [address, bits] of [['::',128],['::1',128],['fc00::',7],['fe80::',10],['ff00::',8],['2001:db8::',32]]) denied.addSubnet(address,bits,'ipv6')
const MAX_HTML = 256 * 1024
const MAX_IMAGE = 2 * 1024 * 1024

export function publicAddress(address) {
  const version = isIP(address)
  return version !== 0 && !denied.check(address, version === 4 ? 'ipv4' : 'ipv6')
}

export function previewUrl(value) {
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || value.length > 4096) return
    const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
    if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local') || (isIP(hostname) && !publicAddress(hostname))) return
    url.hash = ''
    return url
  } catch { return undefined }
}

async function connectProxy(proxyValue, url, address, signal) {
  const proxy = new URL(proxyValue)
  if (!['http:', 'https:'].includes(proxy.protocol)) throw new Error('Unsupported proxy')
  const port = url.port || (url.protocol === 'https:' ? '443' : '80')
  const host = isIP(address) === 6 ? `[${address}]` : address
  const headers = { host: `${url.hostname}:${port}` }
  if (proxy.username || proxy.password) headers['proxy-authorization'] = `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}`
  return await new Promise((resolve, reject) => {
    const connection = (proxy.protocol === 'https:' ? httpsRequest : httpRequest)({ hostname:proxy.hostname, port:proxy.port || undefined, method:'CONNECT', path:`${host}:${port}`, headers, signal }, response => { response.resume(); reject(new Error('Proxy refused connection')) })
    connection.once('connect', (response, socket) => {
      if (response.statusCode !== 200) { socket.destroy(); reject(new Error('Proxy refused connection')); return }
      if (url.protocol === 'https:') {
        const tls = connectTls({ socket, servername:isIP(url.hostname) ? undefined : url.hostname })
        const abort = () => tls.destroy(signal.reason)
        signal.addEventListener('abort', abort, { once:true })
        tls.once('error', error => { signal.removeEventListener('abort', abort); reject(error) })
        tls.once('secureConnect', () => { signal.removeEventListener('abort', abort); resolve(tls) })
      } else resolve(socket)
    })
    connection.once('error', reject); connection.end()
  })
}

function proxyFor(url) {
  const host = url.hostname.toLowerCase()
  const port = url.port || (url.protocol === 'https:' ? '443' : '80')
  const exclusions = (process.env.no_proxy || process.env.NO_PROXY || '').split(',').map(item => item.trim().toLowerCase()).filter(Boolean)
  if (exclusions.some(entry => {
    if (entry === '*') return true
    const match = /^(.*?)(?::(\d+))?$/.exec(entry)
    if (!match || (match[2] && match[2] !== port)) return false
    const domain = match[1].replace(/^\*?\./, '')
    return host === domain || host.endsWith(`.${domain}`)
  })) return undefined
  return url.protocol === 'https:' ? process.env.https_proxy || process.env.HTTPS_PROXY : process.env.http_proxy || process.env.HTTP_PROXY
}

export async function getResource(input, { image = false, signal } = {}) {
  let url = previewUrl(input)
  for (let redirects = 0; url && redirects <= 3; redirects++) {
    const deadline = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(12000)])
    deadline.throwIfAborted()
    const host = url.hostname.replace(/^\[|\]$/g, '')
    const records = isIP(host) ? [{ address: host, family: isIP(host) }] : await new Promise((resolve, reject) => {
      const aborted = () => reject(deadline.reason)
      deadline.addEventListener('abort', aborted, { once:true })
      lookup(host, { all:true, verbatim:true }).then(resolve, reject).finally(() => deadline.removeEventListener('abort', aborted))
    })
    if (!records.length || records.some(record => !publicAddress(record.address))) throw new Error('Address is unavailable')
    const selected = records[0]
    deadline.throwIfAborted()
    const proxy = proxyFor(url)
    const socket = proxy ? await connectProxy(proxy, url, selected.address, deadline) : undefined
    const agent = socket ? new (url.protocol === 'https:' ? HttpsAgent : HttpAgent)({ keepAlive:false }) : undefined
    if (agent) agent.createConnection = () => socket
    const response = await new Promise((resolve, reject) => {
      const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; DSHLinkPreview/1.0)', accept: image ? 'image/avif,image/webp,image/png,image/jpeg,image/gif' : 'text/html,application/xhtml+xml' },
        lookup(_name, options, done) { done(null, ...(options.all ? [[selected]] : [selected.address, selected.family])) },
        ...(agent ? { agent } : {}),
        signal: deadline
      }, resolve)
      request.once('error', reject)
      request.end()
    })
    if ([301,302,303,307,308].includes(response.statusCode)) {
      response.resume()
      url = response.headers.location ? previewUrl(new URL(response.headers.location, url).href) : undefined
      continue
    }
    const type = String(response.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
    if (response.statusCode < 200 || response.statusCode >= 300 || !(image ? ['image/jpeg','image/png','image/webp','image/gif','image/avif'].includes(type) : ['text/html','application/xhtml+xml'].includes(type))) { response.destroy(); throw new Error('Preview unavailable') }
    const chunks = []; let length = 0; const limit = image ? MAX_IMAGE : MAX_HTML
    for await (const chunk of response) {
      length += chunk.length
      if (length > limit) { response.destroy(); if (image) throw new Error('Image is too large'); break }
      chunks.push(chunk)
      if (!image && Buffer.concat(chunks).includes(Buffer.from('</head>'))) { response.destroy(); break }
    }
    return { data: Buffer.concat(chunks), type, url: url.href }
  }
  throw new Error('Preview unavailable')
}

function decode(value) {
  return value.replace(/&(#x[\da-f]+|#\d+|amp|quot|apos|lt|gt|nbsp);/gi, (match, key) => {
    if (key[0] === '#') { const number = key[1]?.toLowerCase() === 'x' ? parseInt(key.slice(2),16) : parseInt(key.slice(1),10); return number > 0 && number <= 0x10ffff ? String.fromCodePoint(number) : '' }
    return ({ amp:'&',quot:'"',apos:"'",lt:'<',gt:'>',nbsp:' ' })[key.toLowerCase()] ?? match
  }).replace(/\s+/g,' ').trim()
}

export function parsePreview(html, pageUrl) {
  const metadata = new Map()
  for (const tag of html.match(/<meta\s+[^>]*>/gi) ?? []) {
    const attrs = new Map()
    for (const part of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) attrs.set(part[1].toLowerCase(), decode(part[2] ?? part[3] ?? part[4] ?? ''))
    const key = (attrs.get('property') ?? attrs.get('name') ?? '').toLowerCase()
    if (key && !metadata.has(key)) metadata.set(key, attrs.get('content') ?? '')
  }
  const title = metadata.get('og:title') || metadata.get('twitter:title') || decode(html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '')
  const description = metadata.get('og:description') || metadata.get('twitter:description') || metadata.get('description') || ''
  const image = metadata.get('og:image') || metadata.get('twitter:image') || ''
  let imageUrl
  try { if (image) imageUrl = previewUrl(new URL(image, pageUrl).href)?.href } catch { imageUrl = undefined }
  return { title: title.slice(0,240), description: description.slice(0,500), ...(imageUrl ? { imageUrl } : {}) }
}

export function registerLinkPreview(ctx, fetchResource = getResource) {
  const cache = new Map()
  let active = 0
  const load = async (url, options) => {
    try { return await fetchResource(url, options) }
    catch (error) {
      if (options.signal?.aborted || !['ECONNRESET','ETIMEDOUT','EPIPE','EPROTO'].includes(error?.code)) throw error
      return fetchResource(url, options)
    }
  }
  ctx.connection.fetch.register({ path:'/api/studio-codex-link-preview', methods:['POST'], requestBody:'buffered', async fetch(request) {
    if (active >= 8) return new Response('Preview is busy', { status:503 })
    active++
    try {
      const text = await request.text()
      if (text.length > 5000) return new Response('Invalid request', { status:400 })
      const value = JSON.parse(text)
      const url = typeof value?.url === 'string' ? previewUrl(value.url) : undefined
      if (!url) return new Response('Invalid URL', { status:400 })
      if (value.image === true) {
        const result = await load(url.href, { image:true, signal:request.signal })
        return new Response(result.data, { headers:{ 'content-type':result.type, 'cache-control':'private, max-age=3600', 'x-content-type-options':'nosniff' } })
      }
      const cached = cache.get(url.href)
      if (cached && cached.expires > Date.now()) return Response.json(cached.data)
      const result = await load(url.href, { signal:request.signal })
      const data = parsePreview(result.data.toString('utf8'), result.url)
      if (cache.size >= 128) cache.delete(cache.keys().next().value)
      cache.set(url.href, { expires:Date.now()+3600000, data })
      return Response.json(data, { headers:{ 'cache-control':'private, max-age=300' } })
    } catch { return new Response('Preview unavailable', { status:502, headers:{ 'cache-control':'no-store' } }) }
    finally { active-- }
  } })
}
