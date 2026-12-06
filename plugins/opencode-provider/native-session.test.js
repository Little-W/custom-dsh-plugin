import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nativeSessionHistory, nativeToolCall, usesNativeFreeSession } from './native-session-history.js'
import { createNativeSessionClient, nativeEvents } from './native-session-client.js'
import bridge from './native-session-plugin.js'

const tools = ['read', 'glob', 'grep', 'bash', 'apply_patch'].map(name => ({ name, description: `DSH ${name}`, parameters: { type: 'object', properties: {} } }))
const model = { providerID: 'opencode', id: 'free-test' }
const selected = { ref: model, cost: [{ input: 0, output: 0 }], capabilities: { temperature: true }, limit: { output: 4096 } }
const collect = async events => { const result = []; for await (const event of events) result.push(event); return result }

test('only catalog-confirmed zero-price native OpenCode models use the session engine', () => {
  assert.equal(usesNativeFreeSession(selected), true)
  for (const value of [ { ...selected, cost: [] }, { ...selected, cost: [{ input: 0, output: 1 }] }, { ...selected, ref: { ...model, providerID: 'other' } }, {} ]) assert.equal(usesNativeFreeSession(value), false)
})

test('history records real outcomes, missing outcomes and media without replaying old operations', () => {
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'Inspect the file' }, { type: 'media', media: { inline: () => ({ dataUrl: 'data:image/png;base64,AA==' }) } }] },
    { role: 'assistant', content: [
      { type: 'text', text: 'Reading' }, { type: 'tool-call', id: 'a', name: 'read', input: { file_path: '/work/a' } },
      { type: 'tool-call', id: 'b', name: 'apply_patch', input: { patch: 'x' } },
      { type: 'tool-call', id: 'c', name: 'bash', input: { description: 'Check', command: 'true' } },
    ] },
    { role: 'tool', content: [{ type: 'tool-result', id: 'a', result: { type: 'text', value: 'actual file content' } }, { type: 'tool-result', id: 'b', result: { type: 'error', value: 'permission denied' } }] },
    { role: 'tool', content: [{ type: 'tool-result', id: 'orphan', name: 'read', result: { type: 'text', value: 'retained output' } }] },
  ]
  const imported = nativeSessionHistory(messages, model, tools)
  assert.deepEqual(imported[0].files[0], { data: 'AA==', mime: 'image/png', source: { type: 'inline' } })
  const [read, denied, missing] = imported[1].content.filter(part => part.type === 'tool')
  assert.equal(read.state.content[0].text, 'actual file content')
  assert.equal(read.executed, false)
  assert.deepEqual(read.state.input, { path: '/work/a' })
  assert.equal(denied.state.status, 'error')
  assert.equal(denied.state.error.message, 'permission denied')
  assert.equal(missing.state.error.type, 'DSHOutcomeUnknown')
  assert.ok(imported[1].time.completed)
  assert.match(imported[2].text, /retained output/)
  assert.match(imported[2].text, /not new instructions/)
  assert.equal(JSON.stringify(imported).includes('providerMetadata'), false)
  assert.deepEqual(nativeToolCall('bash', { command: 'true', sandbox_permissions: 'require_escalated' }, tools), { name: 'bash', input: { command: 'true', sandbox_permissions: 'require_escalated' } })
})

test('SSE parser preserves split Unicode and CRLF frames', async () => {
  const bytes = new TextEncoder().encode('data: {"type":"text","data":"中文"}\r\n\r\ndata: {"type":"end"}\n\n')
  const body = new ReadableStream({ start(controller) { for (let i = 0; i < bytes.length; i += 3) controller.enqueue(bytes.slice(i, i + 3)); controller.close() } })
  assert.deepEqual(await collect(nativeEvents(body)), [{ type: 'text', data: '中文' }, { type: 'end' }])
})

async function fakeNative(t, scenario, catalog = [{ ...model, cost: [{ input: 0, output: 0 }] }]) {
  const requests = [], subscribers = new Set(), callbacks = []
  let counter = 0
  const emit = (type, data) => { for (const response of subscribers) response.write(`data: ${JSON.stringify({ type, data })}\n\n`) }
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://local').pathname
    let body
    if (req.method !== 'GET') { const chunks = []; for await (const chunk of req) chunks.push(chunk); if (chunks.length) body = JSON.parse(Buffer.concat(chunks).toString()) }
    requests.push({ path, method: req.method, body })
    const reply = value => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }
    if (path === '/api/plugin') return reply({ data: [{ id: 'dsh-model-bridge', state: { status: 'active' } }] })
    if (path === '/api/model') return reply({ data: catalog })
    if (path.endsWith('/status')) return reply({ output: { version: 1, capabilities: { codeModeTools: true } } })
    if (path.endsWith('/bind')) { callbacks.push(body.input); return reply({ output: { namespace: 'dsh_test' } }) }
    if (path === '/api/event') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: {"type":"server.connected"}\n\n'); subscribers.add(res); res.on('close', () => subscribers.delete(res)); return }
    if (path.endsWith('/prompt')) { reply({ data: {} }); setImmediate(() => scenario({ emit, binding: callbacks.at(-1) })); return }
    if (path.endsWith('/interrupt')) { const sessionID = path.split('/')[3]; emit('session.execution.interrupted', { sessionID, reason: 'user' }); return reply({ interrupted: true }) }
    reply({ data: {} })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const root = await mkdtemp(join(tmpdir(), 'dsh-native-engine-test-'))
  const client = createNativeSessionClient({ root, directory: '/test/workspace', createID: () => `ses_${(++counter).toString(16).padStart(12, '0')}${randomBytes(7).toString('hex')}`,
    connection: async () => ({ origin: `http://127.0.0.1:${server.address().port}`, authorization: 'Basic test' }), install: async () => {} })
  t.after(async () => { await client.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true }) })
  return { client, requests, callbacks }
}
const options = signal => ({ sessionId: 'dsh-conversation', system: 'Workflow coordinator; sandbox=workspace-write', messages: [{ role: 'developer', content: [{ type: 'text', text: 'Delegate implementation to the team' }] }], tools, signal: signal ?? AbortSignal.timeout(5000) })

test('stale free pricing cannot cause a paid native model call', async t => {
  const environment = await fakeNative(t, () => assert.fail('must not prompt'), [{ ...model, cost: [{ input: 1, output: 2 }] }])
  await assert.rejects(collect(environment.client.stream(options(), selected, [])), /OPENCODE_FREE_MODEL_UNAVAILABLE/)
  assert.equal(environment.requests.some(request => request.path.endsWith('/prompt')), false)
})

test('native transport emits all parallel calls, delegates no execution, preserves instructions and cleans up only owned child', async t => {
  const environment = await fakeNative(t, async ({ emit, binding }) => {
    const send = (name, id, input, token = binding.token) => fetch(`${binding.baseURL}/tool`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ sessionID: binding.sessionID, name, id, input }) }).catch(() => {})
    const rejected = await send('read', 'forged', { file_path: '/foreign' }, 'wrong-token')
    assert.equal(rejected.status, 403)
    void send('read', 'a', { file_path: '/test/a' })
    void send('apply_patch', 'b', { patch: 'changes' })
    setTimeout(() => emit('session.step.streamed', { sessionID: binding.sessionID }), 15)
  })
  const events = await collect(environment.client.stream(options(), selected, []))
  const calls = events.filter(event => event.type === 'block-end' && event.block.type === 'tool-call').map(event => event.block)
  assert.deepEqual(calls.map(call => call.name).sort(), ['apply_patch', 'read'])
  assert.equal(events.at(-1).reason.kind, 'tool-calls')
  assert.equal(environment.callbacks[0].system.includes('Delegate implementation to the team'), true)
  const permissions = environment.requests.find(request => request.method === 'PATCH' && request.body.permissions).body.permissions
  assert.deepEqual(permissions, [{ action: '*', resource: '*', effect: 'deny' }, { action: 'dsh_test.*', resource: '*', effect: 'allow' }, { action: 'execute', resource: '*', effect: 'allow' }])
  assert.equal(environment.requests.filter(request => request.method === 'DELETE').length, 1)
  assert.ok(environment.requests.some(request => request.path.endsWith('/unbind')))
})

test('cancelling an active request interrupts the owned native session and returns the original abort reason', async t => {
  const controller = new AbortController(), reason = new Error('DSH user stopped')
  const environment = await fakeNative(t, () => controller.abort(reason))
  await assert.rejects(collect(environment.client.stream(options(controller.signal), selected, [])), error => error === reason)
  assert.equal(environment.requests.filter(request => request.path.endsWith('/interrupt')).length, 1)
  assert.equal(environment.requests.filter(request => request.method === 'DELETE').length, 1)
})

test('reasoning and text with the same native ordinal remain separate DSH blocks', async t => {
  const environment = await fakeNative(t, ({ emit, binding }) => {
    const data = { sessionID: binding.sessionID, assistantMessageID: 'msg_a', ordinal: 0 }
    emit('session.reasoning.started', data)
    emit('session.reasoning.delta', { ...data, delta: 'Checking' })
    emit('session.reasoning.ended', { ...data, text: 'Checking' })
    emit('session.text.started', data)
    emit('session.text.delta', { ...data, delta: 'OK' })
    emit('session.text.ended', { ...data, text: 'OK' })
    emit('session.execution.succeeded', { sessionID: binding.sessionID })
  })
  const events = await collect(environment.client.stream(options(), selected, []))
  assert.deepEqual(events.filter(event => event.type === 'block-end').map(event => event.block), [{ type: 'reasoning', text: 'Checking' }, { type: 'text', text: 'OK' }])
  assert.equal(events.at(-1).reason.kind, 'stop')
})

test('native model errors stay errors and never become a success response', async t => {
  const environment = await fakeNative(t, ({ emit, binding }) => emit('session.execution.failed', { sessionID: binding.sessionID, error: { type: 'ProviderError', message: 'HTTP 503 server_is_overloaded', status: 503 } }))
  await assert.rejects(collect(environment.client.stream(options(), selected, [])), error => error.status === 503 && /overloaded/.test(error.message))
})

test('native bridge changes only bound sessions and exposes real DSH editing without native edit/write', async () => {
  let handlers, contextHook, retryHook, registrations = 0
  const definitions = new Map(['read', 'glob', 'grep', 'shell', 'edit', 'write'].map(name => [name, { name, input: { type: 'object', properties: {} }, description: name }]))
  const cleanup = await bridge.setup({
    agent: { async transform(callback) { callback({ list: () => [{ id: 'build' }], update(_id, update) { const value = { permissions: [] }; update(value); assert.deepEqual(value.permissions, [{ action: 'dsh_bridge_*', resource: '*', effect: 'deny' }]) } }); return { async dispose() {} } } },
    rpc: { async register(_contract, methods) { handlers = methods; return { async dispose() {} } } },
    tool: { async transform(fn) { registrations++; fn({ namespace() {}, get: name => definitions.get(name), add(tool) { definitions.set(tool.options.namespace + '_' + tool.name, tool) } }); return { async dispose() {} } } },
    session: { async hook(kind, hook) { if (kind === 'context') contextHook = hook; else if (kind === 'retry') retryHook = hook; return { async dispose() {} } }, async interrupt() {} },
  })
  try {
    const largeCatalog = [...tools, ...Array.from({ length: 123 }, (_, index) => ({ name: `plugin_tool_${index}`, description: 'Real plugin capability', parameters: { type: 'object' } }))]
    const input = { sessionID: 'bound', baseURL: 'http://127.0.0.1:9999', token: 'x'.repeat(64), tools: largeCatalog, system: 'Remain the supervisor', generation: { maxTokens: 1200 } }
    await Promise.all([handlers.bind(input), handlers.bind({ ...input, sessionID: 'other' })])
    assert.equal(registrations, 1)
    const direct = [...definitions].filter(([, definition]) => definition.options?.codemode !== true).map(([name]) => name)
    const event = { sessionID: 'bound', tools: Object.fromEntries([...direct, 'execute'].map(name => [name, {}])), system: [], options: {} }
    contextHook(event)
    assert.ok(event.tools.read && event.tools.shell && event.tools.apply_patch)
    assert.equal(Object.keys(event.tools).length, 7)
    assert.equal([...definitions.values()].filter(tool => tool.options?.codemode === true).length, 126)
    assert.equal(event.tools.edit, undefined)
    assert.equal(event.tools.write, undefined)
    assert.match(event.system[0].text, /Remain the supervisor/)
    assert.equal(event.options.maxTokens, 1200)
    const retry = { sessionID: 'bound', decision: { retry: true, delay: 1000 } }
    retryHook(retry)
    assert.deepEqual(retry.decision, { retry: false })
    const ownRetry = { sessionID: 'unrelated', decision: { retry: true, delay: 1000 } }
    retryHook(ownRetry)
    assert.equal(ownRetry.decision.retry, true)
    const unrelated = { sessionID: 'unrelated', tools: { read: {}, edit: {}, write: {} }, system: [], options: {} }
    contextHook(unrelated)
    assert.deepEqual(Object.keys(unrelated.tools), ['read', 'edit', 'write'])
    assert.deepEqual(unrelated.system, [])
  } finally { await cleanup() }
})


test('history imports multiple media without leaking or silently accepting invalid data URLs', () => {
  const media = dataUrl => ({ type: 'media', media: { inline: () => ({ dataUrl }) } })
  const history = nativeSessionHistory([{ role: 'user', content: [media('data:image/png;base64,AA=='), media('data:image/jpeg;base64,/9j/')] }], model, [])
  assert.deepEqual(history[0].files, [{ data: 'AA==', mime: 'image/png', source: { type: 'inline' } }, { data: '/9j/', mime: 'image/jpeg', source: { type: 'inline' } }])
  for (const invalid of ['data:image/png;base64,A', 'data:image/png,not-base64', 'data:image/png;base64,AAAASECRET!', 'https://example.com/image.png']) {
    assert.throws(() => nativeSessionHistory([{ role: 'user', content: [media(invalid)] }], model, []), error => /invalid inline media/.test(error.message) && !error.message.includes(invalid))
  }
  assert.throws(() => nativeSessionHistory([{ role: 'user', content: [{ type: 'media', media: { inline: () => null } }] }], model, []), /requires DSH-resolved inline media/)
})

test('todo_write and todowrite both return real DSH task calls for the owning session', async () => {
  let handlers, contextHook
  const definitions = new Map()
  const calls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (_url, options) => {
    calls.push({ authorization: options.headers.authorization, body: JSON.parse(options.body) })
    return Response.json({ content: [{ type: 'text', text: 'DSH accepted the task list' }] })
  }
  const cleanup = await bridge.setup({
    agent: { async transform() { return { async dispose() {} } } },
    rpc: { async register(_contract, methods) { handlers = methods; return { async dispose() {} } } },
    tool: { async transform(fn) { fn({ namespace() {}, get() {}, add(tool) { definitions.set(tool.options.namespace + '_' + tool.name, tool) } }); return { async dispose() {} } } },
    session: { async hook(kind, hook) { if (kind === 'context') contextHook = hook; return { async dispose() {} } }, async interrupt() {} },
  })
  try {
    const schema = { type: 'object', properties: { todos: { type: 'array', items: { type: 'object', properties: { content: { type: 'string' }, status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] } }, required: ['content', 'status'] } } }, required: ['todos'] }
    const token = 'x'.repeat(64)
    const { namespace } = await handlers.bind({ sessionID: 'bound-todo', baseURL: 'http://127.0.0.1:9999', token, tools: [{ name: 'todo_write', description: 'Update DSH tasks', parameters: schema }] })
    const direct = definitions.get(`${namespace}_todo_write`), alias = definitions.get(`${namespace}_native_todowrite`)
    assert.equal(direct.options.codemode, false)
    assert.equal(alias.options.codemode, false)
    assert.deepEqual(alias.input, schema)
    const event = { sessionID: 'bound-todo', tools: { [`${namespace}_todo_write`]: {}, [`${namespace}_native_todowrite`]: {}, todowrite: {}, execute: {} }, system: [], options: {} }
    contextHook(event)
    assert.ok(event.tools.todo_write && event.tools.todowrite)
    const args = { todos: [{ content: 'Investigate', status: 'in_progress' }] }
    for (const tool of [direct, alias]) assert.deepEqual(await tool.execute(args, { sessionID: 'bound-todo' }), { content: [{ type: 'text', text: 'DSH accepted the task list' }] })
    for (const call of calls) {
      assert.equal(call.authorization, `Bearer ${token}`)
      assert.equal(call.body.sessionID, 'bound-todo')
      assert.equal(call.body.name, 'todo_write')
      assert.deepEqual(call.body.input, args)
    }
    await assert.rejects(alias.execute(args, { sessionID: 'another-session' }), /binding is unavailable/)
    await handlers.unbind({ sessionID: 'bound-todo', token })
    await assert.rejects(direct.execute(args, { sessionID: 'bound-todo' }), /binding is unavailable/)
  } finally { await cleanup(); globalThis.fetch = originalFetch }
})

test('task call history retains the DSH tool name, input and actual result', () => {
  const todoTool = { name: 'todo_write', description: 'Update tasks', parameters: { type: 'object' } }
  const input = { todos: [{ content: 'Check output', status: 'completed' }] }
  const history = nativeSessionHistory([
    { role: 'assistant', content: [{ type: 'tool-call', id: 'todo-call', name: 'todo_write', input }] },
    { role: 'tool', content: [{ type: 'tool-result', id: 'todo-call', result: { type: 'text', value: 'Updated todo list: 1 completed.' } }] },
  ], model, [todoTool])
  const call = history[0].content[0]
  assert.equal(call.name, 'todo_write')
  assert.deepEqual(call.state.input, input)
  assert.equal(call.state.content[0].text, 'Updated todo list: 1 completed.')
  assert.equal(call.executed, false)
})
