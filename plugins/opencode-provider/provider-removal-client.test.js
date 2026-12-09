import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

const runtime = process.env.DSH_UI_TEST_RUNTIME

test('source removal confirms the selected source and refreshes the provider list', { skip: !runtime }, async () => {
  const require = createRequire(`${runtime}/package.json`), React = require('react'), jsx = require('react/jsx-runtime')
  const { createRoot } = require('react-dom/client'), { JSDOM } = require('jsdom')
  const source = await readFile(new URL('./client.js', import.meta.url), 'utf8')
  const start = source.indexOf('function ProviderSettings('), end = source.indexOf('\n// ', start)
  assert.ok(start > 0 && end > start)
  let removed = false
  const actions = []
  const client = {
    async catalog() { return { preferences: { hidden: [], removedProviders: removed ? ['example'] : [] }, providers: [{ id: 'example', name: 'Example' }], models: [{ providerID: 'example', id: 'm', name: 'M' }], integrations: [] } },
    async settings(path, data) { actions.push([path, data]); if (path === '/remove') removed = true },
  }
  const Basic = ({ children, ...props }) => React.createElement('div', props, children)
  const Button = ({ children, onClick, disabled }) => React.createElement('button', { onClick, disabled }, children)
  const empty = () => null
  const ctx = { import_react9: React, import_jsx_runtime8: jsx, createProviderClient: () => client, accountConnections: () => [], recommended: [], notes: {}, cn: (...x) => x.join(' '), panel: '', errorText: e => e.message, Button, Badge: Basic, SectionTitle: Basic, ProviderMark: empty, EmptyState: empty, Spinner: empty, Modal: empty, Input: empty, ModelGroup: empty, ProviderAccountsDialog: empty, ProviderConnectionDialog: empty, ProviderModelsDialog: empty, CustomProviderDialog: empty, Plus: empty, ArrowRight: empty, Settings2: empty, CircleCheck: empty, RefreshCw: empty, Search: empty, Cpu: empty, Earth: empty, Boxes: empty }
  const Component = new Function(...Object.keys(ctx), `${source.slice(start,end)}; return ProviderSettings`)(...Object.values(ctx))
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' })
  const previous = { window: globalThis.window, document: globalThis.document, act: globalThis.IS_REACT_ACT_ENVIRONMENT }
  globalThis.window = dom.window; globalThis.document = dom.window.document; globalThis.IS_REACT_ACT_ENVIRONMENT = true
  dom.window.confirm = () => true
  const root = createRoot(dom.window.document.querySelector('#root'))
  try {
    await React.act(async () => root.render(React.createElement(Component, { onChanged: async () => {} })))
    const button = [...dom.window.document.querySelectorAll('button')].find(item => item.textContent === '移除来源')
    assert.ok(button)
    await React.act(async () => button.click())
    assert.deepEqual(actions, [['/remove', { providerID: 'example' }]])
    assert.equal(dom.window.document.querySelector('[data-testid="connected-provider-card"]'), null)
  } finally { await React.act(async () => root.unmount()); dom.window.close(); globalThis.window = previous.window; globalThis.document = previous.document; globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act }
})
