import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'

const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
let loaded
const document = { createElement: () => ({ dataset: {}, textContent: '' }), head: { append() {} } }
const window = {
  __ModuleLoader__: { load(module) { loaded = module } },
  matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
}
vm.runInNewContext(source, { window, document, console, Intl, Date, Map, Object, String, Number, Array, setTimeout, clearTimeout })
const module = loaded.factory((id) => {
  assert.equal(id, 'react')
  return { Component: class {}, createElement(type, props, ...children) { return { type, props: { ...props, children } } }, useCallback() {}, useEffect() {}, useMemo() {}, useState() {}, useSyncExternalStore() {} }
})
const model = module.__test

function expand(React, element) {
  if (Array.isArray(element)) return element.map((child) => expand(React, child))
  if (!element || typeof element !== 'object') return element
  const { type, props } = element
  if (typeof type === 'function') {
    if (React.Component && type.prototype instanceof React.Component) {
      const instance = new type(props)
      instance.props = props
      instance.state = instance.state ?? {}
      return expand(React, instance.render())
    }
    return expand(React, type(props))
  }
  return { ...element, props: { ...props, children: expand(React, props?.children) } }
}

test('session states prioritize pending interaction, running, unread review, and done', () => {
  const row = { sessionId: 'session-1', running: true }
  assert.equal(model.classifySession(row, { pendingInteraction: { kind: 'question' }, running: true }), 'needs_input')
  assert.equal(model.classifySession(row, { running: true }), 'running')
  assert.equal(model.classifySession({ ...row, running: false }, { completionUnread: true }), 'review')
  assert.equal(model.classifySession({ ...row, running: false }, {}), 'done')
})

test('projects nonblank sessions, resolves titles, and orders by recent activity', () => {
  const rows = model.projectSessions({
    ids: ['older', 'blank', 'newer'],
    byId: {
      older: { sessionId: 'older', displayTitle: 'Older task', blank: false, running: false, updatedAt: 10, cwd: '/repo', projections: { values: { title: 'Projected title' } } },
      blank: { sessionId: 'blank', blank: true, running: false, updatedAt: 100 },
      newer: { sessionId: 'newer', blank: false, running: true, updatedAt: 20 },
    },
  }, new Map())

  assert.deepEqual(rows.map((row) => row.sessionId), ['newer', 'older'])
  assert.equal(rows[1].title, 'Older task')
  assert.equal(rows[0].title, 'newer')
})

test('projects DSH session rows that identify sessions with id and parentId', () => {
  const rows = model.projectSessions({
    phase: 'ready',
    ids: ['child', 'root'],
    byId: {
      child: { id: 'child', parentId: 'root', displayTitle: 'Sub task', blank: false, running: true, updatedAt: 30, projectionValues: { agentPreset: 'Codex', modelSelection: { next: { provider: 'openai', model: 'gpt-5' } } } },
      root: { id: 'root', displayTitle: 'Root task', blank: false, running: false, updatedAt: 20 },
    },
  }, new Map([['child', { pendingInteraction: { kind: 'approval' } }]]))

  assert.deepEqual(rows.map((row) => row.sessionId), ['child', 'root'])
  assert.equal(rows[0].parentSessionId, 'root')
  assert.equal(rows[0].lane, 'needs_input')
  assert.equal(rows[1].title, 'Root task')
  assert.equal(rows[0].title, 'Sub task')
  assert.equal(model.sessionTitle({ id: 'projected', projectionValues: { title: 'Projected DSH title' } }), 'Projected DSH title')
  assert.equal(model.sessionAgentLabel(rows[0]), 'Codex')
  assert.equal(model.sessionModelLabel(rows[0]), 'openai · gpt-5')
})

test('projects archived sessions into their own lane', () => {
  const rows = model.projectSessions({
    ids: ['archived', 'normal'],
    byId: {
      archived: { sessionId: 'archived', blank: false, running: false, updatedAt: 20 },
      normal: { sessionId: 'normal', blank: false, running: false, updatedAt: 10 },
    },
  }, new Map(), ['archived'])

  assert.equal(rows.find((row) => row.sessionId === 'archived').lane, 'archived')
  assert.equal(rows.find((row) => row.sessionId === 'archived').archived, true)
  assert.equal(rows.find((row) => row.sessionId === 'normal').lane, 'done')
})

test('search matches titles, paths, session ids, and parent ids', () => {
  const rows = [
    { sessionId: 'one', title: 'Fix task board', cwd: '/repo/app', parentSessionId: 'root' },
    { sessionId: 'two', title: 'Write tests', cwd: '/repo/tests' },
  ]
  assert.deepEqual(model.filterSessions(rows, 'BOARD').map((row) => row.sessionId), ['one'])
  assert.deepEqual(model.filterSessions(rows, '/repo/tests').map((row) => row.sessionId), ['two'])
  assert.deepEqual(model.filterSessions(rows, 'root').map((row) => row.sessionId), ['one'])
})

test('sidebar selections combine multiple agents and directories with session type', () => {
  const rows = model.attachWorkspaces([
    { sessionId: 'one', cwd: '/a', projectionValues: { agentPreset: 'A' } },
    { sessionId: 'two', cwd: '/b', parentSessionId: 'one', projectionValues: { agentPreset: 'B' } },
    { sessionId: 'three', cwd: '/c', projectionValues: { agentPreset: 'C' } },
  ], [
    { workspaceId: 'a', title: 'Alpha', sessionIds: ['one', 'two'] },
    { workspaceId: 'b', title: 'Beta', sessionIds: ['two'] },
  ])
  assert.deepEqual(Array.from(rows[1].workspaces, (workspace) => workspace.id), ['a', 'b'])
  assert.deepEqual(Array.from(model.filterSessionScope(rows, ['A', 'B'], ['a', 'b'], 'all'), (row) => row.sessionId), ['one', 'two'])
  assert.deepEqual(Array.from(model.filterSessionScope(rows, ['A', 'B'], ['b'], 'subagent'), (row) => row.sessionId), ['two'])
  assert.deepEqual(Array.from(model.filterSessionScope(rows, [], ['a'], 'main'), (row) => row.sessionId), ['one'])
  assert.deepEqual(Array.from(model.filterSessionScope(rows, [], [], 'main'), (row) => row.sessionId), ['one', 'three'])
})

test('counts sessions by the five displayed lanes', () => {
  assert.deepEqual(model.laneCounts([
    { lane: 'needs_input' }, { lane: 'running' }, { lane: 'review' }, { lane: 'done' }, { lane: 'done' }, { lane: 'archived' },
  ]), { needs_input: 1, running: 1, review: 1, done: 2, archived: 1 })
})

test('board filters limit completed history, subtasks, and archived sessions', () => {
  const now = 100_000_000
  const rows = [
    { sessionId: 'recent', lane: 'done', updatedAt: now - 60_000 },
    { sessionId: 'old', lane: 'done', updatedAt: now - 3 * 24 * 60 * 60 * 1000 },
    { sessionId: 'child', lane: 'review', parentSessionId: 'parent', updatedAt: now },
    { sessionId: 'archived', lane: 'archived', updatedAt: now },
  ]
  const filtered = model.filterBoardSessions(rows, '', { doneWindow: '24h', showSubtasks: false, showArchived: false }, now)
  assert.deepEqual(filtered.map((row) => row.sessionId), ['recent'])
  assert.deepEqual(model.filterBoardSessions(rows, '', { doneWindow: 'all', showSubtasks: true, showArchived: true }, now).length, 4)
})

test('mobile layout renders status navigation and one selected lane', () => {
  const React = {
    Component: class Component { constructor(props) { this.props = props } },
    createElement(type, props, ...children) {
      return { type, props: { ...props, children: children.length === 1 ? children[0] : children } }
    },
    useCallback: (callback) => callback,
    useEffect() {},
    useMemo: (callback) => callback(),
    useRef: (current) => ({ current }),
    useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}] },
    useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot() },
  }
  const component = model.createPanel(React).WorkbenchPanel
  const snapshot = {
    phase: 'ready',
    ids: ['active'],
    byId: {
      active: { sessionId: 'active', title: 'Running task', blank: false, running: true, updatedAt: 10 },
    },
  }
  const store = { getSnapshot: () => snapshot, subscribe: () => () => {} }
  const workspaceStore = { getSnapshot: () => ({ items: [], archivedSessionIds: [], pinnedSessionIds: [] }), subscribe: () => () => {} }
  const tree = expand(React, component({
    service: {
      ctx: { sessions: { list: store }, uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } }, workspaces: { list: workspaceStore } },
      showSession() {},
    },
    conversation: null,
  }))
  const nodes = []
  const visit = (node) => {
    if (Array.isArray(node)) return node.forEach(visit)
    if (!node || typeof node !== 'object') return
    nodes.push(node)
    visit(node.props?.children)
  }
  visit(tree)
  assert.ok(nodes.some((node) => node.type === 'nav' && node.props.className === 'bpw-mobile-lanes'))
  assert.equal(nodes.filter((node) => node.type === 'section' && node.props.className === 'bpw-lane').length, 1)
  const selectedTab = nodes.find((node) => node.type === 'button' && node.props.className === 'bpw-mobile-lane' && node.props['aria-pressed'] === true)
  assert.equal(selectedTab.props.children[0].props.children, '运行中')
})

test('renders a current DSH session row and opens it through uiWorkspace', () => {
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  const React = {
    Component: class Component { constructor(props) { this.props = props } },
    createElement(type, props, ...children) {
      return { type, props: { ...props, children: children.length === 1 ? children[0] : children } }
    },
    useCallback: (callback) => callback,
    useEffect() {},
    useMemo: (callback) => callback(),
    useRef: (current) => ({ current }),
    useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}] },
    useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot() },
  }
  const session = { id: 'session-real-shape', displayTitle: '修复任务看板', blank: false, running: false, updatedAt: Date.now(), cwd: '/workspace/better-paseo', projectionValues: { agentPreset: 'Codex', modelSelection: { lastUsed: { provider: 'openai', model: 'gpt-5' } } } }
  const list = { getSnapshot: () => ({ phase: 'ready', ids: [session.id], byId: { [session.id]: session } }), subscribe: () => () => {} }
  const workspaceList = { getSnapshot: () => ({ archivedSessionIds: [] }), subscribe: () => () => {} }
  const opened = []
  const branchRequests = []
  const diffRequests = []
  const ctx = {
    sessions: { list },
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    workspaces: { list: workspaceList },
    uiWorkspace: { openSession: (id) => opened.push(id) },
    remote: { forgePanel: {
      branches: async (id) => { branchRequests.push(id); return { ok: true, value: { current: 'main', branches: ['main'] } } },
      localDiff: async (id, scope) => { diffRequests.push([id, scope.kind]); return { ok: true, value: { base: 'main', files: [], omitted: 0 } } },
    } },
  }
  const tree = expand(React, model.createPanel(React).WorkbenchPanel({ service: { ctx }, conversation: null }))
  const nodes = []
  const visit = (node) => {
    if (Array.isArray(node)) return node.forEach(visit)
    if (!node || typeof node !== 'object') return
    nodes.push(node)
    visit(node.props?.children)
  }
  visit(tree)

  assert.ok(nodes.some((node) => node.type === 'span' && node.props.className === 'bpw-card-title' && node.props.children === '修复任务看板'))
  assert.ok(nodes.some((node) => node.type === 'div' && node.props.className === 'bpw-card-model' && node.props.children === 'openai · gpt-5'))
  assert.ok(nodes.some((node) => node.type === 'section' && node.props.className === 'bpw-lane'))
  assert.ok(nodes.some((node) => node.type === 'aside' && node.props.className === 'bpw-sidebar'))
  assert.ok(nodes.some((node) => node.type === 'option' && node.props.value === 'Codex'))
  const branchButton = nodes.find((node) => node.type === 'button' && node.props.children === '查看 Git 分支')
  assert.ok(branchButton)
  branchButton.props.onClick()
  assert.deepEqual(branchRequests, [session.id])
  const diffButton = nodes.find((node) => node.type === 'button' && node.props.children === '查看分支变更')
  assert.ok(diffButton)
  diffButton.props.onClick()
  assert.deepEqual(diffRequests, [[session.id, 'branch']])
  const openButton = nodes.find((node) => node.type === 'button' && node.props.className === 'bpw-button bpw-button-primary' && node.props.children === '打开会话')
  assert.ok(openButton)
  openButton.props.onClick()
  assert.deepEqual(opened, [session.id])
})

test('branch change results render file summaries and errors', async () => {
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  const states = []
  let index = 0
  let layoutDependencies
  const React = {
    Component: class Component { constructor(props) { this.props = props } },
    createElement(type, props, ...children) { return { type, props: { ...props, children: children.length === 1 ? children[0] : children } } },
    useCallback: (callback) => callback,
    useEffect() {},
    useLayoutEffect(_callback, dependencies) { layoutDependencies = Array.from(dependencies) },
    useMemo: (callback) => callback(),
    useRef: (current) => ({ current }),
    useState(initial) {
      const current = index++
      if (!(current in states)) states[current] = typeof initial === 'function' ? initial() : initial
      return [states[current], (value) => { states[current] = typeof value === 'function' ? value(states[current]) : value }]
    },
  }
  const row = { sessionId: 's1', title: 'Task', blank: false, updatedAt: Date.now() }
  const store = (value) => ({ getSnapshot: () => value, subscribe: () => () => {} })
  let success = true
  const ctx = {
    sessions: { list: store({ phase: 'ready', ids: ['s1'], byId: { s1: row } }) },
    uiSession: { sessionStatus: store(new Map()) },
    workspaces: { list: store({ items: [], archivedSessionIds: [] }) },
    remote: { forgePanel: { localDiff: async () => success
      ? { ok: true, value: { base: 'origin/main', files: [{ path: 'src/app.js', additions: 4, deletions: 2, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-old', '+new'] }] }, { path: 'image.png', binary: true }], omitted: 1 } }
      : { ok: false, error: { code: 'permission-denied' } } } },
  }
  const component = model.createPanel(React).WorkbenchPanel
  const renderNodes = () => {
    index = 0
    const tree = expand(React, component({ service: { ctx }, conversation: null }))
    const nodes = []
    const visit = (node) => {
      if (Array.isArray(node)) return node.forEach(visit)
      if (!node || typeof node !== 'object') return
      nodes.push(node)
      visit(node.props?.children)
    }
    visit(tree)
    return nodes
  }
  let nodes = renderNodes()
  const initialLayoutDependencies = layoutDependencies
  const collapse = nodes.find((node) => node.type === 'button' && node.props.className === 'bpw-sidebar-toggle')
  assert.equal(collapse.props['aria-expanded'], true)
  assert.ok(nodes.some((node) => node.type === 'aside' && node.props.id === 'bpw-sidebar'))
  collapse.props.onClick()
  nodes = renderNodes()
  assert.ok(layoutDependencies.every((value, index) => Object.is(value, initialLayoutDependencies[index])))
  assert.equal(nodes.find((node) => node.type === 'button' && node.props.className === 'bpw-sidebar-toggle').props['aria-expanded'], false)
  assert.equal(nodes.find((node) => node.type === 'aside' && node.props.id === 'bpw-sidebar').props['data-closing'], 'true')
  nodes.find((node) => node.type === 'button' && node.props.className === 'bpw-sidebar-toggle').props.onClick()
  nodes = renderNodes()
  assert.ok(layoutDependencies.every((value, index) => Object.is(value, initialLayoutDependencies[index])))
  assert.ok(nodes.some((node) => node.type === 'aside' && node.props.id === 'bpw-sidebar'))
  const resize = nodes.find((node) => node.props?.className === 'bpw-lane-resize')
  assert.ok(resize)
  resize.props.onKeyDown({ key: 'ArrowRight', preventDefault() {}, currentTarget: { parentElement: { getBoundingClientRect: () => ({ width: 500 }) } } })
  nodes = renderNodes()
  assert.ok(layoutDependencies.some((value, index) => !Object.is(value, initialLayoutDependencies[index])))
  assert.ok(nodes.some((node) => node.type === 'section' && node.props.className === 'bpw-lane' && node.props['data-wide'] === 'true' && node.props.style.flexBasis === '520px'))
  nodes.find((node) => node.type === 'button' && node.props.children === '查看分支变更').props.onClick()
  await new Promise((resolve) => setImmediate(resolve))
  nodes = renderNodes()
  assert.ok(nodes.some((node) => node.type === 'span' && node.props.children === 'src/app.js'))
  assert.ok(nodes.some((node) => node.type === 'span' && node.props.children === '+4 −2'))
  assert.ok(nodes.some((node) => node.type === 'span' && node.props.children === '二进制文件'))
  assert.ok(nodes.some((node) => node.type === 'pre' && node.props.children === '@@ -1,1 +1,1 @@\n-old\n+new'))
  assert.ok(nodes.some((node) => node.type === 'p' && node.props.children === '另有 1 个未跟踪文件未显示'))
  success = false
  nodes.find((node) => node.type === 'button' && node.props.children === '刷新分支变更').props.onClick()
  await new Promise((resolve) => setImmediate(resolve))
  nodes = renderNodes()
  assert.ok(nodes.some((node) => node.type === 'p' && node.props.role === 'status' && node.props.children.includes('无法读取')))
})

test('panel renders when service getters and store snapshots are unavailable', () => {
  const React = {
    Component: class Component { constructor(props) { this.props = props } },
    createElement(type, props, ...children) {
      return { type, props: { ...props, children: children.length === 1 ? children[0] : children } }
    },
    useCallback: (callback) => callback,
    useEffect() {},
    useMemo: (callback) => callback(),
    useRef: (current) => ({ current }),
    useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}] },
    useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot() },
  }
  const component = model.createPanel(React).WorkbenchPanel
  const ctx = new Proxy({}, {
    get(_target, property) {
      if (property === 'sessions') return { list: { getSnapshot: () => ({ phase: 'ready', ids: [], byId: {} }), subscribe: () => () => {} } }
      throw new Error(`cannot get property "${String(property)}" without inject`)
    },
  })
  const tree = expand(React, component({ service: { ctx, showSession() {} }, conversation: null }))
  assert.equal(tree.type, 'main')
  assert.equal(tree.props.className, 'bpw-root')
})

test('archive fallback uses the public workspace service and preserves active-work refusal', async () => {
  const calls = []
  const result = await model.workspaceSessionOperation({
    workspaces: { archiveSession: async (...args) => { calls.push(args); return { ok: true, value: 'archived' } } },
  }, 'archiveSession', 'session-1', { stopActivity: true })
  assert.equal(result, 'archived')
  assert.deepEqual(calls, [['session-1', { stopActivity: true }]])
  assert.equal(model.activeArchiveRefusal({ rpcError: { code: 'workspace/session-active' } }), true)
})

test('registers the standalone page, sidebar entry, and DSH service dependencies', () => {
  const registrations = []
  const effects = []
  const opened = []
  const slots = {
    inject(name, create) { registrations.push({ injection: name, dispose: create() }) },
    register(options, component) { registrations.push({ options, component }); return () => {} },
  }
  module.apply({
    slots,
    uiWorkspace: { openSession: (id) => opened.push(id) },
    effect: (create) => { effects.push(create()) },
  })
  const main = registrations.find((item) => item.options?.name === 'main')
  const sidebar = registrations.find((item) => item.options?.name === 'sidebar.panellist')
  assert.equal(main.options.key, 'dsh-task-board')
  assert.equal(typeof main.component, 'function')
  assert.equal(sidebar.options.label(), '任务看板')
  assert.equal(typeof sidebar.component, 'function')
  assert.equal(registrations.some((item) => item.options?.customFrame), false)
  const panelElement = main.component().props.children[0]
  panelElement.props.service.showSession('session-from-board')
  assert.deepEqual(opened, ['session-from-board'])
  assert.ok(['slots', 'sessions', 'uiSession', 'workspaces', 'uiWorkspace', 'remote'].every((name) => Array.from(module.inject).includes(name)))
  assert.equal(effects.length, 0)
})
