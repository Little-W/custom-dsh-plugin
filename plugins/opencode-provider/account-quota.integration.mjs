import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const input = JSON.parse(process.argv[2])
const resources = input.dshEntryPath.slice(0, input.dshEntryPath.indexOf('/app.asar/'))
const { registerHostModuleFallback } = await import(pathToFileURL(`${resources}/host-module-fallback.mjs`).href)
registerHostModuleFallback(input.dshEntryPath)
const plugin = await import(pathToFileURL(input.pluginEntry).href)
const root = await mkdtemp(join(tmpdir(), 'dsh-codex-accounts-'))
const cleanup = []; let adapter, handler
const originalFetch = globalThis.fetch, requests = []
const server = { register({ path, handler: fn }) { if (path === '/api/v1/models') handler = fn; return () => {} } }
const ctx = { get: name => name === 'llm' ? { registerAdapter(_routes, value) { adapter = value; return Object.assign(() => {}, { replace() {} }) } } : name === 'webServer' ? server : undefined,
  provide() {}, inject(names, callback) { if (names.includes('webServer')) callback(ctx) }, effect: fn => cleanup.push(fn()), logger: { warn() {} } }
try {
  await plugin.apply(ctx, { dataDir: root })
  const host = await adapter.core.host()
  await host.importCredentials(['one', 'two'].map(name => ({ integrationID: 'openai', label: name, value: { type: 'oauth', methodID: 'chatgpt-browser', access: `access-${name}`, refresh: `refresh-${name}`, expires: 4000000000000, metadata: { accountID: `account-${name}` } } })))
  const connections = (await host.api.integration.list({ location: { directory: host.directory } })).data.find(item => item.id === 'openai').connections
  const first = connections.find(item => item.label === 'one'), second = connections.find(item => item.label === 'two')
  assert.ok(first && second)
  await host.api.credential.activate({ credentialID: first.id })
  assert.equal((await host.openAIDirectCredential()).access, 'access-one')
  globalThis.fetch = async (url, options) => {
    if (String(url) !== 'https://chatgpt.com/backend-api/wham/usage') return originalFetch(url, options)
    requests.push({ auth: options.headers.authorization, account: options.headers['chatgpt-account-id'] })
    return Response.json({ plan_type: 'plus', rate_limit: { primary_window: { used_percent: 25, limit_window_seconds: 18000, reset_at: 2000000000 } }, credits: { has_credits: true, unlimited: false, balance: '12.00' } })
  }
  const firstUsage = await host.codexAccountUsage(first.id), secondUsage = await host.codexAccountUsage(second.id)
  assert.equal(firstUsage.rateLimits[0].windows[0].remainingPercent, 75)
  assert.equal(secondUsage.credits.balance, '12.00')
  assert.deepEqual(requests, [{ auth: 'Bearer access-one', account: 'account-one' }, { auth: 'Bearer access-two', account: 'account-two' }])
  assert.equal((await host.openAIDirectCredential()).access, 'access-one')
  await host.api.credential.activate({ credentialID: second.id })
  assert.equal((await host.openAIDirectCredential()).access, 'access-two')
  const response = async (url, method = 'GET') => { let code, body; await handler({ url, method, headers: {} }, { writeHead(status) { code = status }, end(value) { body = value } }); return { code, body } }
  const forbidden = await response('/api/v1/models/opencode/api/credential')
  assert.equal(forbidden.code, 404); assert.ok(!forbidden.body.includes('access-'))
  const wrong = await host.codexAccountUsage('unknown').then(() => false, () => true)
  assert.equal(wrong, true)
  console.log(JSON.stringify({ success: true, accounts: 2, perAccountQuota: true, switching: true, credentialsPrivate: true }))
} finally {
  globalThis.fetch = originalFetch
  for (const dispose of cleanup.reverse()) await dispose?.()
  await rm(root, { recursive: true, force: true })
}
