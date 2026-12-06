import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

export async function codexSubscriptionSearch({ credential, query, maxResults = 8, signal, fetcher = fetch }) {
  signal?.throwIfAborted()
  if (!credential?.access || !credential?.accountId) throw new Error('请在 OpenCode 模型设置中连接 Codex 账户。')
  if (typeof query !== 'string' || !query.trim() || query.length > 2000) throw new Error('搜索词不能为空且不能超过 2000 个字符。')
  const url = 'https://chatgpt.com/backend-api/codex/alpha/search'
  const init = {
    method: 'POST', redirect: 'error', signal,
    headers: { authorization: `Bearer ${credential.access}`, 'chatgpt-account-id': credential.accountId, accept: 'application/json', 'content-type': 'application/json', originator: 'pi', 'user-agent': 'dsh-opencode-provider' },
    body: JSON.stringify({ id: randomUUID(), model: 'gpt-5.6-luna', input: query, commands: { search_query: [{ q: query }], response_length: 'short' }, settings: { allowed_callers: ['direct'], external_web_access: true }, max_output_tokens: 4096 }),
  }
  let response = await fetcher(url, init)
  if ([500, 502, 503, 504].includes(response.status)) {
    await response.body?.cancel()
    await delay(300, undefined, { signal })
    response = await fetcher(url, init)
  }
  if (!response.ok) throw Object.assign(new Error(`Codex 网页搜索失败（HTTP ${response.status}）。`), { status: response.status })
  const maximum = 2 * 1024 * 1024
  if (Number(response.headers.get('content-length')) > maximum) throw new Error('Codex 网页搜索响应过大。')
  if (!response.body) throw new Error('Codex 网页搜索未返回响应内容。')
  const reader = response.body.getReader(), chunks = []
  let bytes = 0
  for (;;) {
    signal?.throwIfAborted()
    const { value, done } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > maximum) { await reader.cancel(); throw new Error('Codex 网页搜索响应过大。') }
    chunks.push(value)
  }
  let result
  try { result = JSON.parse(Buffer.concat(chunks.map(chunk => Buffer.from(chunk)), bytes).toString('utf8')) }
  catch { throw new Error('Codex 网页搜索返回的数据格式无效。') }
  if (!Array.isArray(result?.results)) throw new Error('Codex 网页搜索返回的数据格式无效。')
  const seen = new Set(), sources = []
  for (const item of result.results) {
    if (typeof item?.url !== 'string') continue
    let url
    try { url = new URL(item.url) } catch { continue }
    if (!['http:', 'https:'].includes(url.protocol) || seen.has(url.href)) continue
    seen.add(url.href)
    sources.push({ url: url.href, title: typeof item.title === 'string' && item.title.trim() ? item.title.trim().slice(0, 400) : url.hostname, ...(typeof item.snippet === 'string' ? { snippet: item.snippet.trim().slice(0, 1800) } : {}) })
  }
  const limit = Math.max(1, Math.min(20, Math.floor(Number(maxResults) || 8)))
  return { sources: sources.slice(0, limit), truncated: sources.length > limit }
}
