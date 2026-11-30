/** Runs inside Desktop Electron; uses the embedded native runtime without model I/O. */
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
const directory = await mkdtemp(join(tmpdir(), 'opencode-native-request-'))
const cleanup = []
let adapter
try {
  await plugin.apply({
    get: name => name === 'llm' ? { registerAdapter(_routes, value) { adapter = value; return Object.assign(() => {}, { replace() {} }) } } : undefined,
    provide() {}, inject() {}, effect: factory => cleanup.push(factory()), logger: { warn() {} },
  }, { dataDir: directory })
  const host = await adapter.core.host()
  const selected = await host.resolve('opencode', 'deepseek-v4.1-flash-free')
  const tools = ['apply_patch', 'read', 'glob', 'grep', 'bash'].map(name => ({ name, description: `DSH ${name}`, parameters: { type: 'object', properties: { value: { type: 'string' } } } }))
  const options = {
    sessionId: 'dsh-session-not-an-opencode-id', system: 'DSH sandbox=workspace-write; approval=ask',
    messages: [{ role: 'developer', content: [{ type: 'text', text: 'DSH workflow supervisor' }] }],
    tools, maxTokens: 128, stop: ['STOP'], signal: AbortSignal.timeout(30000),
  }
  const before = JSON.stringify(options.tools)
  const first = await host.prepareRequest(options, selected, [])
  const second = await host.prepareRequest(options, selected, [])
  const other = await host.prepareRequest({ ...options, sessionId: 'another-dsh-session' }, selected, [])
  const headers = first.request.http.headers
  assert.match(headers['x-opencode-session-id'], /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/)
  for (const key of ['x-opencode-session', 'x-session-affinity', 'x-session-id']) assert.equal(headers[key], headers['x-opencode-session-id'])
  assert.equal(second.request.http.headers['x-opencode-session-id'], headers['x-opencode-session-id'])
  assert.notEqual(other.request.http.headers['x-opencode-session-id'], headers['x-opencode-session-id'])
  assert.deepEqual(first.request.tools.map(tool => tool.name), tools.map(tool => tool.name))
  assert.equal(JSON.stringify(options.tools), before)
  assert.equal(first.request.generation.maxTokens, 128)
  assert.deepEqual(first.request.generation.stop, ['STOP'])
  const system = first.request.system.map(part => part.text).join('\n')
  assert.ok(system.includes('DSH sandbox=workspace-write; approval=ask'))
  assert.ok(system.includes('DSH workflow supervisor'))
  assert.ok(system.includes('DSH owns tool execution'))
  assert.ok(!first.request.tools.some(tool => ['edit', 'write', 'execute', 'shell'].includes(tool.name)))
  const stored = await host.api.session.get({ sessionID: headers['x-opencode-session-id'] })
  assert.deepEqual(stored.permissions, [{ action: '*', resource: '*', effect: 'deny' }])
  const openai = await host.resolve('opencode', 'gpt-6-luna')
  const optimized = await host.prepareRequest(options, openai, [])
  assert.deepEqual(optimized.request.tools.map(tool => tool.name), tools.map(tool => tool.name))
  assert.ok(optimized.request.system.at(-1).text.includes('DSH workflow supervisor'))
  assert.ok(!optimized.request.system[0].text.includes('spawn_teammate'))
  const controller = new AbortController(); controller.abort(new Error('test cancellation'))
  await assert.rejects(host.prepareRequest({ ...options, signal: controller.signal }, selected, []), /test cancellation/)
  console.log(JSON.stringify({ ok: true, nativeRequestPipeline: true, dshToolsPreserved: true, permissionInstructionsPreserved: true, modelRequestsSent: 0 }))
} finally {
  for (const dispose of cleanup.reverse()) await dispose?.()
  await rm(directory, { recursive: true, force: true })
}
