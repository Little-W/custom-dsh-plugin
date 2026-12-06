import test from 'node:test'
import assert from 'node:assert/strict'
import { parseExaRichResults, parseTavilyRichResults, mergeRichSources, richSearchContent } from './rich-search.js'

test('preserves source text, timestamps and bounded excerpts', () => {
  const text = 'original content '.repeat(900)
  const [result] = parseExaRichResults(`Title: Official page\nURL: https://example.com/a#x\nPublished Date: 2026-01-01\nText: ${text}`)
  assert.equal(result.url, 'https://example.com/a')
  assert.equal(result.publishedAt, '2026-01-01T00:00:00.000Z')
  assert.ok(result.summary.startsWith('original content'))
  assert.ok(result.summary.length <= 12000)
  assert.ok(result.snippet.length <= 800)
  assert.ok(richSearchContent('Search results', [result]).includes('original content'))
})

test('retains Tavily raw content and rejects invalid sources', () => {
  const rows = parseTavilyRichResults({ results: [{ url: 'https://example.com', content: 'short', raw_content: 'long original', published_date: '2026-02-01' }, { url: 'javascript:alert(1)' }, { url: 'https://user:pass@example.com' }] })
  assert.equal(rows.length, 1)
  assert.equal(rows[0].snippet, 'short')
  assert.equal(rows[0].summary, 'long original')
  assert.equal(rows[0].publishedAt, '2026-02-01T00:00:00.000Z')
})

test('merges duplicate source details and bounds total excerpts', () => {
  const rows = mergeRichSources([{ url: 'https://a.test', title: 'A' }, { url: 'https://a.test', summary: 'original', publishedAt: '2026-01-01' }, { url: 'https://b.test', summary: 'x'.repeat(12000) }, { url: 'https://c.test', summary: 'y'.repeat(12000) }])
  assert.equal(rows.length, 3)
  assert.equal(rows[0].summary, 'original')
  assert.equal(rows[0].publishedAt, '2026-01-01')
  assert.ok(richSearchContent('info', rows).length < 17000)
})
