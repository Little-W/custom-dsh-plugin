import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { parseMode, foldMode, projectionDefinition, createPromptModeService, Config, apply, MODES, DEFAULT_MODE, PROJECTION_KEY } from './prompt-mode.js'
import { render, renderToolGuidance } from './prompt-renderer.js'

function mount(config = {}) {
  const provided = {}
  let command
  let definition
  const handle = { stateOf: () => ({ mode: config.defaultMode ?? DEFAULT_MODE, pending: null, commandId: null }) }
  const ctx = {
    provide(name, value) { provided[name] = value },
    sessionProjections: { register(value) { definition = value; return handle } },
    commands: { register(value) { command = value; return () => {} } },
    logger: { error() {} },
  }
  apply(ctx, config)
  return { provided, command, get definition() { return definition }, service: provided.studioPromptMode }
}

test('prompt mode supports strict, natural, and document modes', () => {
  assert.equal(parseMode(' strict '), 'strict')
  assert.equal(parseMode('NATURAL'), 'natural')
  assert.equal(parseMode('other'), undefined)
  assert.equal(parseMode(undefined), undefined)
  assert.equal(parseMode(' DOCS '), 'docs')
  assert.deepEqual(MODES, ['strict', 'natural', 'docs'])
  assert.equal(DEFAULT_MODE, 'natural')
  assert.equal(Config({}).defaultMode, 'natural')
})

test('prompt mode projection commits a successful command and discards a failed one', () => {
  const initial = { mode: 'strict', pending: null, commandId: null }
  const running = foldMode(initial, { type: 'command/run', data: { name: 'prompt-mode', args: 'natural', commandId: 'c1' } })
  assert.deepEqual(running, { mode: 'strict', pending: 'natural', commandId: 'c1' })
  const committed = foldMode(running, { type: 'command/done', data: { commandId: 'c1', kind: 'success' } })
  assert.deepEqual(committed, { mode: 'natural', pending: null, commandId: null })
  const failed = foldMode(running, { type: 'command/done', data: { commandId: 'c1', kind: 'error' } })
  assert.deepEqual(failed, initial)
  const docs = foldMode(initial, { type: 'command/run', data: { name: 'prompt-mode', args: 'docs', commandId: 'c2' } })
  assert.equal(foldMode(docs, { type: 'command/done', data: { commandId: 'c2', kind: 'success' } }).mode, 'docs')
  assert.equal(foldMode(initial, { type: 'command/run', data: { name: 'other', args: 'natural', commandId: 'c2' } }), initial)
})

test('prompt mode projection exposes a client view and validates the state', () => {
  const definition = projectionDefinition('strict')
  assert.equal(definition.key, PROJECTION_KEY)
  assert.equal(definition.stateVersion, 1)
  const initial = definition.init()
  assert.deepEqual(initial, { mode: 'strict', pending: null, commandId: null })
  const running = definition.apply(initial, { type: 'command/run', data: { name: 'prompt-mode', args: 'natural', commandId: 'c1' } })
  assert.deepEqual(definition.wire.view(running), { mode: 'natural', pending: true })
  assert.deepEqual(definition.wire.view(initial), { mode: 'strict', pending: false })
  definition.stateSchema.parse(initial)
  definition.wire.viewSchema.parse(definition.wire.view(initial))
  assert.throws(() => definition.stateSchema.parse({ mode: 'other', pending: null }), /invalid prompt mode state/)
})

test('prompt mode service reads session selections and rejects unsupported values', () => {
  const service = createPromptModeService('strict')
  const session = {}
  assert.equal(service.modeFor(session), 'strict')
  assert.equal(service.select(session, 'natural'), 'natural')
  assert.equal(service.modeFor(session), 'natural')
  assert.equal(service.modeFor(), 'strict')
  assert.throws(() => service.select(session, 'other'), /unsupported prompt mode/)
  service.attach({ stateOf: () => ({ mode: 'natural' }) })
  assert.equal(service.modeFor({}), 'natural')
})

test('prompt mode component provides the service, projection, and command', async () => {
  const mounted = mount({ defaultMode: 'strict' })
  await Promise.resolve()
  assert.equal(typeof mounted.service.modeFor, 'function')
  assert.equal(mounted.definition.key, PROJECTION_KEY)
  assert.equal(mounted.command.name, 'prompt-mode')
  const session = {}
  assert.equal(mounted.command.handler({ agent: { session }, rawInput: '' }).text, 'Current prompt mode: strict')
  assert.equal(mounted.command.handler({ agent: { session }, rawInput: 'natural' }).text, 'Prompt mode set to natural.')
  assert.equal(mounted.service.modeFor(session), 'natural')
  assert.equal(mounted.command.handler({ agent: { session }, rawInput: 'bad' }).kind, 'error')
  assert.equal(mounted.command.handler({ agent: { session }, rawInput: '' }).text, 'Current prompt mode: natural')
  assert.equal(mounted.command.handler({ agent: { session }, rawInput: 'docs' }).text, 'Prompt mode set to docs.')
  assert.equal(mounted.service.modeFor(session), 'docs')
})

test('natural prompt mode uses plain language and omits the strict contract and link policy', () => {
  const template = 'Natural agent\n\n${DSH_TOOL_GUIDANCE}'
  const tools = [{ name: 'read', parameters: { file_path: { type: 'string' } } }, { name: 'apply_patch' }]
  const text = render(template, { tools, promptMode: 'natural' })
  assert.match(text, /^Natural agent/)
  assert.match(text, /## Tools in this session/)
  assert.match(text, /- file reading: read \(arguments: file_path\)/)
  assert.match(text, /## Wording for clarity/)
  assert.match(text, /Use one main term for each idea/)
  assert.match(text, /Prefer established standard terms over paraphrases/)
  assert.match(text, /mark it as "to be confirmed"/)
  assert.match(text, /## Clear, natural writing/)
  assert.match(text, /formulaic contrasts/)
  assert.doesNotMatch(text, /## DSH execution contract|## Local file links|Only run_code|do not invent|bypass the current tool restrictions/)
  const strict = render(template, { tools, promptMode: 'strict' })
  assert.doesNotMatch(strict, /## Wording for clarity|Use one main term for each idea/)
  assert.doesNotMatch(strict, /## Clear, natural writing/)
  const ptc = renderToolGuidance({ tools, ptc: true, promptMode: 'natural' })
  assert.match(ptc, /Code runs through run_code/)
  assert.doesNotMatch(ptc, /SDK|PTC executor/)
})

test('shipped client installs the mode selector beside the permission control', async () => {
  let client
  const React = {
    createElement: (component, props, ...children) => ({ component, props, children }),
    Fragment: 'fragment',
    useMemo: fn => fn(),
    useState: initial => [initial === false ? true : initial, () => {}],
    useEffect: () => {},
  }
  const source = await readFile(new URL('./client.js', import.meta.url), 'utf8')
  runInNewContext(source, { window: { __ModuleLoader__: { load: registration => { client = registration.factory(() => React) } } } })
  const entries = []
  const executed = []
  const ctx = {
    slots: {
      inject: (_name, factory) => { factory(); return () => {} },
      entries: () => entries,
      register: (options, component) => { entries.push({ options, component }); return () => {} },
      subscribe: () => () => {},
    },
    locale: { register: () => () => {} },
    remote: { commands: { execute: async (session, command, args) => { executed.push([session, command, args]); return { ok: true } } } },
    effect: fn => { fn(); return () => {} },
  }
  client.apply(ctx)
  const entry = entries.find(item => item.options.id === 'studio-codex-prompt-mode')
  assert.ok(entry)
  assert.equal(entry.options.name, 'conversation.input.left')
  assert.equal(entry.options.locale, 'codexPromptMode')
  const tree = entry.component({
    sessionId: 'session-1', locked: false,
    useProjection: () => ({ mode: 'strict', pending: false }),
    t: (key, values) => values?.name ? `${key}:${values.name}` : key,
    select: (session, mode) => ctx.remote.commands.execute(session, `/prompt-mode ${mode}`, []),
  })
  assert.equal(tree.component, 'div')
  assert.equal(tree.children[0].props.className, 'codex-mode_trigger')
  const options = tree.children[1].children[0]
  assert.deepEqual(Array.from(options, option => option.children[0].children[0]), ['modes.strict', 'modes.natural', 'modes.docs'])
  await entry.options.inject('session-1').select('session-1', 'natural')
  assert.deepEqual(JSON.parse(JSON.stringify(executed[0])), ['session-1', '/prompt-mode natural', []])
  await entry.options.inject('session-1').select('session-1', 'docs')
  assert.deepEqual(JSON.parse(JSON.stringify(executed[1])), ['session-1', '/prompt-mode docs', []])
})
