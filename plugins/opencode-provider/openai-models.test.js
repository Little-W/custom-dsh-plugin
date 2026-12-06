import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const source = await readFile(new URL('./index.js', import.meta.url), 'utf8')

test('embedded model catalog contains current OpenAI models and ChatGPT selections', () => {
  const start = source.indexOf('var snapshot_default = '), end = source.indexOf('\n', start)
  assert.ok(start >= 0 && end > start)
  const context = vm.createContext({})
  vm.runInContext(source.slice(start, end) + '\nglobalThis.snapshot = JSON.parse(snapshot_default)', context)
  for (const provider of ['openai', 'opencode']) for (const id of ['gpt-6.2-astra', 'gpt-6.2-sol']) {
    const model = context.snapshot[provider].models[id]
    assert.equal(model.id, id)
    assert.equal(model.limit.context, 1050000)
    assert.equal(model.limit.output, 128000)
    assert.equal(model.capabilities.tools.supported, true)
  }
  const begin = source.indexOf('var fallbackModels ='), stop = source.indexOf('\nvar nonRetryableSharingCodes', begin)
  assert.ok(begin >= 0 && stop > begin)
  const fallbackContext = vm.createContext({})
  vm.runInContext(source.slice(begin, stop) + '\nglobalThis.models = fallbackModels', fallbackContext)
  for (const id of ['gpt-6.2-astra', 'gpt-6.2-astra-fast', 'gpt-6.2-sol', 'gpt-6.2-sol-fast']) assert.equal(fallbackContext.models.has(id), true)
})

test('Responses requests put system instructions before user messages as developer input', () => {
  const start = source.indexOf('    fromRequest7 = Effect_exports.fn("OpenAIResponses.fromRequest")')
  const end = source.indexOf('\n    checkpointBody = {', start)
  assert.ok(start >= 0 && end > start)
  const context = vm.createContext({
    Effect_exports: { fn: () => fn => fn },
    shared_exports: { validateWith: () => function* () { return undefined } },
    Schema_exports: { decodeUnknownEffect: () => {}, UndefinedOr: () => {}, decodeUnknownSync: () => () => ({}) },
    ContextManagement2: {}, ReasoningOptions: {}, adapter3: {},
    open_responses_options_exports: { resolve: () => ({}) },
    resolveEffortUpdates: request => ({ request }),
    open_responses_exports: { lowerGeneration: () => ({}), lowerConversation: function* () { return { model: 'gpt-6.2-sol', instructions: 'system instruction', input: [{ role: 'user', content: 'hello' }] } } },
    openai_freeform_exports: { tools: () => new Map() },
    openAIRequestTTL: () => ({}), requestTTL: () => undefined,
  })
  vm.runInContext(source.slice(start, end).replace('    fromRequest7 =', '    globalThis.fromRequest7 ='), context)
  const result = context.fromRequest7({ providerOptions: {}, tools: [] }).next().value
  assert.equal(result.model, 'gpt-6.2-sol')
  assert.equal(result.instructions, undefined)
  assert.equal(result.input[0].role, 'developer')
  assert.equal(result.input[0].content, 'system instruction')
  assert.equal(result.input[1].role, 'user')
})
