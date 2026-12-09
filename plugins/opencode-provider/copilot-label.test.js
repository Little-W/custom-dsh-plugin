import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

test('model label updates for the current session and cleans up when it changes', async () => {
  const source = await readFile(new URL('./client.js', import.meta.url), 'utf8')
  const start = source.indexOf('function CopilotModelLabel('), end = source.indexOf('\nvar inject = ["slots"]', start)
  assert.ok(start > 0 && end > start)
  let value, cleanup, effect, requested, interval, aborted = false
  const react = { useRef: () => ({ current: null }), useState: initial => [value ?? initial, next => { value = next }], useEffect: fn => { effect = fn }, createElement: (tag, props, ...children) => ({ tag, props, children }) }
  const context = vm.createContext({ import_react9: react, AbortController, document: { documentElement: { lang: 'en' } }, setInterval: fn => { interval = fn; return 1 }, clearInterval: () => { interval = undefined }, fetch: async (url, options) => { requested = url; options.signal.addEventListener('abort', () => { aborted = true }); return { ok: true, json: async () => ({ model: 'mai-code-2-flash' }) } } })
  vm.runInContext(source.slice(start, end) + '\nglobalThis.render = CopilotModelLabel', context)
  const props = { provider: { id: 'opencode:github-copilot' }, model: { id: 'auto', name: 'Auto' }, sessionId: 'session one', placement: 'trigger', selected: true }
  assert.equal(context.render(props).children[0], 'Auto')
  cleanup = effect(); await new Promise(resolve => setImmediate(resolve))
  assert.equal(requested, '/api/v1/models/opencode/copilot-auto?sessionId=session%20one')
  assert.equal(context.render(props).children[0], 'Auto (mai-code-2-flash)')
  assert.equal(context.render({ ...props, sessionId: 'other-session' }).children[0], 'Auto')
  assert.equal(typeof interval, 'function')
  cleanup()
  assert.equal(interval, undefined)
  assert.equal(aborted, true)
  context.render({ ...props, selected: false }); effect()
  assert.equal(value, null)
})
