const REDIRECTS = new Set([301, 302, 303, 307, 308])
const MAX_BYTES = 5 * 1024 * 1024
const MAX_CHARS = 100000

function checkedURL(value) {
  let url
  try { url = new URL(value) } catch { throw new Error('网页地址无效。') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.href.length > 8192) throw new Error('网页地址必须是不含账户信息的 HTTP 或 HTTPS 地址。')
  return url
}
export class NativeFetchProvider {
  constructor(fetcher = globalThis.fetch) { this.fetcher = fetcher }
  id = 'studio-fetch'
  available() { return true }
  async fetch(request, signal) {
    signal?.throwIfAborted()
    const control = signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000)
    let url = checkedURL(request.url), response
    for (let hop = 0; hop <= 5; hop++) {
      response = await this.fetcher(url, { method: 'GET', redirect: 'manual', signal: control, headers: { 'user-agent': 'DSH-Web/1.0', accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9' } })
      if (!REDIRECTS.has(response.status)) break
      const location = response.headers.get('location')
      await response.body?.cancel()
      if (!location || hop === 5) throw new Error('网页重定向次数过多或缺少目标地址。')
      const next = checkedURL(new URL(location, url).href)
      if (next.origin !== url.origin) throw new Error(`网页重定向到其他来源：${next.origin}，请直接访问该地址。`)
      url = next
    }
    const contentType = response.headers.get('content-type') ?? ''
    const type = contentType.split(';')[0].trim().toLowerCase()
    const kind = ['text/html', 'application/xhtml+xml'].includes(type) ? 'html' : type.startsWith('text/') || type === 'application/json' || type.endsWith('+json') || type === 'application/xml' ? 'text' : undefined
    if (!kind) { await response.body?.cancel(); throw new Error(`不支持读取网页类型：${type || '未知'}。`) }
    if (Number(response.headers.get('content-length')) > MAX_BYTES) { await response.body?.cancel(); throw new Error('网页内容超过大小限制。') }
    if (!response.body) return { url: url.href, statusCode: response.status, body: { kind, content: '' }, truncated: false }
    const charset = /charset\s*=\s*['\"]?([^;\s'\"]+)/i.exec(contentType)?.[1] ?? 'utf-8'
    let decoder
    try { decoder = new TextDecoder(charset) } catch { decoder = new TextDecoder('utf-8') }
    const reader = response.body.getReader(), chunks = []; let bytes = 0, chars = 0, truncated = false
    try {
      for (;;) {
        control.throwIfAborted()
        const { value, done } = await reader.read()
        if (done) break
        bytes += value.byteLength
        if (bytes > MAX_BYTES) throw new Error('网页内容超过大小限制。')
        const text = decoder.decode(value, { stream: true })
        chars += text.length
        chunks.push(text)
        if (chars > MAX_CHARS) { truncated = true; break }
      }
      if (!truncated) chunks.push(decoder.decode())
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
    return { url: url.href, statusCode: response.status, body: { kind, content: chunks.join('').slice(0, MAX_CHARS) }, truncated }
  }
}
