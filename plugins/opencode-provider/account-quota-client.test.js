import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

test('each account requests and displays its own subscription quota', async () => {
  const source = await readFile(new URL('./client.js', import.meta.url), 'utf8')
  const begin = source.indexOf('function CodexAccountQuota('), end = source.indexOf('\nfunction ProviderAccountsDialog(', begin)
  assert.ok(begin > 0 && end > begin)
  const state = [], refs = []; let cursor = 0, refCursor = 0, called
  const react = {
    useState(initial) { const index = cursor++; if (!(index in state)) state[index] = initial; return [state[index], next => { state[index] = next }] },
    useRef(initial) { const index = refCursor++; return refs[index] ??= { current: initial } }, useEffect() {},
    createElement(type, props, ...children) { return { type, props: props ?? {}, children } },
  }
  const context = vm.createContext({ import_react6: react, Button: 'button', errorText: error => error.message })
  vm.runInContext(source.slice(begin, end) + '\nglobalThis.render = CodexAccountQuota', context)
  const props = { account: { id: 'account-two' }, client: { async settings(path, data) { called = { path, id: data.credentialId }; return { planType: 'plus', rateLimits: [{ id: 'codex', windows: [{ remainingPercent: 75, windowSeconds: 18000 }] }] } } } }
  const render = () => { cursor = 0; refCursor = 0; return context.render(props) }
  const first = render(); first.children[0].props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(called, { path: '/codex-usage', id: 'account-two' })
  const view = render(); const status = view.children.find(item => item?.props?.role === 'status')
  assert.ok(status)
  assert.match(status.children.flat(Infinity).map(item => item?.children?.join(' ') ?? '').join(' '), /75%/)
})
