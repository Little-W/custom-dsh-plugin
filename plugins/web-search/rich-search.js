const MAX_SOURCE_CHARS = 12000
const MAX_OUTPUT_CHARS = 16000

function cleanText(value) {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : ''
}
function excerpt(value, limit = MAX_SOURCE_CHARS) {
  const text = cleanText(value)
  if (text.length <= limit) return text
  return `${text.slice(0, limit - 1)}…`
}
function safeURL(value) {
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return
    url.hash = ''
    return url.href
  } catch {}
}
function date(value) {
  if (typeof value !== 'string' || !value.trim() || Number.isNaN(Date.parse(value))) return
  return new Date(value).toISOString()
}
export function parseExaRichResults(body) {
  return body.split(/\n\s*---\s*\n/).flatMap(block => {
    const url = safeURL(block.match(/^URL:\s*(.+)$/im)?.[1]?.trim())
    if (!url) return []
    const title = block.match(/^Title:\s*(.+)$/im)?.[1]?.trim()
    const publishedAt = date(block.match(/^(?:Published Date|Published|Date):\s*(.+)$/im)?.[1]?.trim())
    const text = excerpt(block.match(/^(?:Text|Highlights):\s*\n?([\s\S]*)$/im)?.[1])
    return [{ url, ...(title && title !== 'N/A' ? { title: title.slice(0, 400) } : {}), ...(text ? { snippet: excerpt(text, 800), summary: text } : {}), ...(publishedAt ? { publishedAt } : {}) }]
  })
}
export function parseTavilyRichResults(value) {
  if (!Array.isArray(value?.results)) throw new Error('WEB_SEARCH_BAD_RESPONSE: Tavily 未返回 results')
  return value.results.flatMap(row => {
    const url = typeof row?.url === 'string' && safeURL(row.url)
    if (!url) return []
    const title = excerpt(row.title, 400), snippet = excerpt(row.content, 800), summary = excerpt(row.raw_content)
    const publishedAt = date(row.published_date ?? row.publishedDate)
    return [{ url, ...(title ? { title } : {}), ...(snippet ? { snippet } : {}), ...(summary ? { summary } : {}), ...(publishedAt ? { publishedAt } : {}) }]
  })
}
export function mergeRichSources(sources) {
  const byURL = new Map()
  for (const source of sources) {
    const previous = byURL.get(source.url)
    if (!previous) { byURL.set(source.url, { ...source }); continue }
    for (const key of ['title', 'snippet', 'summary', 'publishedAt']) {
      if (typeof source[key] === 'string' && (!previous[key] || (key === 'summary' && source[key].length > previous[key].length))) previous[key] = source[key]
    }
  }
  return [...byURL.values()]
}
export function richSearchContent(prefix, sources) {
  let remaining = MAX_OUTPUT_CHARS
  const blocks = []
  for (const source of sources) {
    if (!source.summary || remaining < 128) continue
    const text = excerpt(source.summary, Math.min(remaining, MAX_SOURCE_CHARS))
    blocks.push(`来源：${source.url}\n${text}`)
    remaining -= text.length + source.url.length + 10
  }
  return blocks.length ? `${prefix}\n\n以下是搜索服务返回的网页正文或摘录；需要完整页面时使用 web_fetch。\n\n${blocks.join('\n\n')}` : prefix
}
