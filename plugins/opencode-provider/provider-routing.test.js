import test from 'node:test'
import assert from 'node:assert/strict'
import { reconcileProviderRecords, scheduleProviderRefresh } from './provider-routing.js'

const model = { id: 'real', name: 'Real', capabilities: { input: ['text'], output: ['text'], tools: true }, limit: { context: 1000, output: 200 }, variants: [] }
const template = { info: { id: 'github-copilot', name: 'Copilot', settings: {} }, models: [model] }
const copilot = { nativeProviderId: 'github-copilot', name: 'Copilot', model: 'auto', models: [{ id: 'auto' }] }
const openai = { nativeProviderId: 'openai', name: 'OpenAI', model: 'x', models: [{ id: 'x' }] }

test('keeps each connected provider when another provider remains discoverable', () => {
  const result = reconcileProviderRecords([copilot, openai], [openai], [template], ['github-copilot'])
  assert.deepEqual(result, [openai, copilot])
  assert.deepEqual(reconcileProviderRecords([copilot, openai], [openai], [template], []), [openai])
  assert.deepEqual(reconcileProviderRecords([copilot], [], [template], []), [])
})

test('registers an active Copilot route at startup while its catalog is initializing', () => {
  const [record] = reconcileProviderRecords([], [openai], [template], ['github-copilot']).filter(row => row.nativeProviderId === 'github-copilot')
  assert.equal(record.models[0].id, 'auto')
  assert.equal(record.models[0].contextWindow, 1000)
  assert.equal(reconcileProviderRecords([], [], [template], []).length, 0)
})

test('refresh retries after failure and stops cleanly', async () => {
  let callback, cleared = false, count = 0, errors = 0
  const dispose = scheduleProviderRefresh(async () => { if (++count === 1) throw Error('temporary') }, {
    setTimer: cb => { callback = cb; return 1 }, clearTimer: () => { cleared = true }, onError: () => { errors++ },
  })
  await callback(); assert.equal(errors, 1)
  await callback(); assert.equal(count, 2)
  dispose(); assert.equal(cleared, true)
  await callback(); assert.equal(count, 2)
})

test('a refresh completing after disposal does not schedule another timer', async () => {
  let callback, release, timers = 0
  const dispose = scheduleProviderRefresh(() => new Promise(resolve => { release = resolve }), {
    setTimer: cb => { callback = cb; timers++; return 1 }, clearTimer: () => {},
  })
  const inFlight = callback(); dispose(); release(); await inFlight
  assert.equal(timers, 1)
})

test('provider directory preserves and unregisters routes as the real discovery inputs change', async () => {
  const { readFile } = await import('node:fs/promises')
  const vm = await import('node:vm')
  const source = await readFile(new URL('./index.js', import.meta.url), 'utf8')
  const start = source.indexOf('var ProviderDirectory = class'), end = source.indexOf('\nfunction json8(', start)
  assert.ok(start > 0 && end > start)
  const context = vm.createContext({ path100: { join: (...parts) => parts.join('/') }, reconcileProviderRecords })
  vm.runInContext(source.slice(start, end) + '\nglobalThis.Directory = ProviderDirectory', context)
  let includeCopilot = true, connected = true
  const provider = id => ({ id, name: id, settings: {} })
  const catalogModel = id => ({ ...model, providerID: id, variants: [], status: 'active' })
  const host = { directory: '/workspace', api: {
    provider: { list: async () => ({ data: [provider('openai'), ...(includeCopilot ? [provider('github-copilot')] : [])] }) },
    model: { list: async () => ({ data: [catalogModel('openai'), ...(includeCopilot ? [catalogModel('github-copilot')] : [])] }) },
  }, templates: async () => [template, { info: { id: 'openai' }, models: [] }], configuredModelLimits: async () => ({}), activeIntegrations: async ids => ids.filter(id => id === 'github-copilot' && connected) }
  const directory = new context.Directory('/tmp/test'); directory.host = async () => host; directory.preferences = async () => ({ hidden: [], defaultModel: null })
  await directory.sync()
  assert.equal(directory.listModels().some(row => row.nativeProviderId === 'github-copilot'), true)
  includeCopilot = false; await directory.sync()
  assert.equal(directory.listModels().find(row => row.nativeProviderId === 'github-copilot').models[0].id, 'auto')
  connected = false; await directory.sync()
  assert.equal(directory.listModels().some(row => row.nativeProviderId === 'github-copilot'), false)
  connected = true; await directory.sync()
  assert.equal(directory.listModels().find(row => row.nativeProviderId === 'github-copilot').models[0].id, 'auto')
})

test('removing a source updates its configuration, default and discovery filter; it can be restored', async () => {
  const { readFile } = await import('node:fs/promises')
  const vm = await import('node:vm')
  const source = await readFile(new URL('./index.js', import.meta.url), 'utf8')
  const start = source.indexOf('var ProviderDirectory = class'), end = source.indexOf('\nfunction json8(', start)
  const context = vm.createContext({ path100: { join: (...parts) => parts.join('/') }, reconcileProviderRecords })
  vm.runInContext(source.slice(start, end) + '\nglobalThis.Directory = ProviderDirectory', context)
  let preferences = { hidden: ['example/a', 'other/b'], defaultModel: 'example/a', removedProviders: [] }
  const changes = []
  const host = { directory: '/tmp', configure: async (...args) => changes.push(args), api: { provider: { list: async () => ({ data: [{ id: 'example' }] }) } } }
  const directory = new context.Directory('/tmp'); directory.host = async () => host; directory.preferences = async () => preferences
  directory.updateSettings = async patch => { preferences = { ...preferences, ...patch } }
  directory.records = [{ nativeProviderId: 'example' }, { nativeProviderId: 'other' }]
  await directory.removeSource('example')
  assert.deepEqual(JSON.parse(JSON.stringify(changes)), [['example', null]])
  assert.deepEqual(JSON.parse(JSON.stringify(preferences)), { hidden: ['other/b'], defaultModel: null, removedProviders: ['example'] })
  assert.equal(directory.records.length, 1)
  await directory.restoreSource('example')
  assert.deepEqual(JSON.parse(JSON.stringify(preferences.removedProviders)), [])
  await assert.rejects(directory.removeSource('../bad'), /无效/)
})
