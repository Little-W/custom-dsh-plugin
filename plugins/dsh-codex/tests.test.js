import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { apply, inject } from './index.js'
import { apply as applyGlobalFileEdit } from './global-file-edit.js'

function nativeTool(name, execute = async args => args, extra = {}) {
  return {
    name, description: `Native ${name} contract; permissions are checked by the host.`,
    parameters: { file_path: { type: 'string' }, sandbox_permissions: { type: 'string' } },
    output: { schema: { type: 'object' }, render: (_args, result) => result },
    isConcurrencySafe: () => false,
    presentCall: args => ({ title: name, rawInput: args }),
    execute, ...extra,
  }
}

// Contract-level registry, not a replacement DSH executor. The scope and
// admission arguments mirror DSH; scoped views also check `this` forwarding.
function createHarness(t, { definitions = [], fs = {}, services = {} } = {}) {
  const globals = new Map(definitions.map(tool => [tool.name, tool]))
  const scoped = new Map()
  const calls = { register: [], get: [], definitions: [], schemas: [], observed: [], warnings: [] }
  const listeners = new Map(), sections = new Map(), returnedDisposers = []
  const table = scope => {
    if (scope === undefined) return globals
    if (!scoped.has(scope)) scoped.set(scope, new Map())
    return scoped.get(scope)
  }
  const tools = {
    get(name, ...args) {
      const scope = args[0] ?? this.scope, admitted = args[1]
      calls.get.push({ name, args, scope, receiver: this })
      if (admitted !== undefined && !new Set(admitted).has(name)) return undefined
      return table(scope).get(name) ?? globals.get(name)
    },
    register(definition, ...args) {
      calls.register.push({ definition, args, scope: this.scope })
      const entries = table(this.scope)
      if (entries.has(definition.name)) throw new Error(`duplicate tool registration: ${definition.name}`)
      entries.set(definition.name, definition)
      return () => { if (entries.get(definition.name) === definition) entries.delete(definition.name) }
    },
    definitions(scope, toolSet) {
      calls.definitions.push({ scope, toolSet, receiver: this })
      const entries = new Map([...globals, ...table(scope)])
      const admitted = toolSet === undefined ? undefined : new Set(toolSet)
      return [...entries.values()].filter(tool => admitted === undefined || admitted.has(tool.name))
    },
    schemas(scope, toolSet) {
      calls.schemas.push({ scope, toolSet, receiver: this })
      return this.definitions(scope, toolSet).map(({ name, description, parameters }) => ({ name, description, parameters }))
    },
  }
  const ctx = {
    tools,
    systemPrompt: { section(section) {
      if (sections.has(section.name)) throw new Error(`duplicate prompt section: ${section.name}`)
      sections.set(section.name, section)
      return () => sections.delete(section.name)
    } },
    fs: {
      async resolve(filePath, options = {}) { return { displayPath: path.resolve(options.cwd ?? '/workspace', filePath) } },
      async stat() { return { type: 'file', version: 'v1' } },
      async listDir() { return [] },
      processPath(target) { return target.displayPath }, ...fs,
    },
    workingDirectory: { async ensure() { return '/workspace' } },
    get(name) { return services[name] },
    emit(event, ...args) {
      if (event === 'fs/observed') calls.observed.push(args)
      for (const listener of listeners.get(event) ?? []) listener(...args)
    },
    on(event, listener) {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event).add(listener)
      return () => listeners.get(event)?.delete(listener)
    },
    logger: { warn(message) { calls.warnings.push(String(message)) } },
  }
  let disposed = false
  const harness = {
    ctx, tools, globals, scoped, calls, sections,
    mount(plugin) {
      const dispose = plugin(ctx)
      if (typeof dispose === 'function') returnedDisposers.push(dispose)
      return dispose
    },
    scope(scope) { return Object.assign(Object.create(tools), { scope }) },
    putInScope(scope, tool) { table(scope).set(tool.name, tool) },
    async assemble(input = { sections: [], tools: [] }, context = {}) {
      const hooks = [...(listeners.get('system-prompt/assemble') ?? [])]
      const next = index => index < hooks.length ? hooks[index](input, context, () => next(index + 1)) : Promise.resolve(input)
      return next(0)
    },
    async dispose() {
      if (disposed) return
      disposed = true
      for (const listener of [...(listeners.get('dispose') ?? [])].reverse()) await listener()
      for (const dispose of [...returnedDisposers].reverse()) await dispose()
    },
  }
  t.after(() => harness.dispose())
  return harness
}

function executionContext() {
  return {
    agent: { session: { requestHeader: () => ({ config: { provider: 'test', model: 'vision' } }) }, options: {} },
    signal: new AbortController().signal, callId: 'call-1',
  }
}

test('bundle enables global enhancements without introducing a persona, preset, shell or executor', async () => {
  const patch = await readFile(new URL('./cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(patch, /name: ['"]@agent-studio\/plugin-dsh-codex['"]/)
  assert.match(patch, /@agent-studio\/plugin-dsh-codex\/global-edit/)
  assert.match(patch, /@deepseek-ai\/dsh-tool-fs-search/)
  for (const setting of ['read', 'readImage', 'applyPatch']) assert.match(patch, new RegExp(`${setting}:\\s*true`))
  for (const setting of ['edit', 'write']) assert.match(patch, new RegExp(`${setting}:\\s*false`))
  assert.doesNotMatch(patch, /@deepseek-ai\/dsh-(?:agent-preset|persona|tool-executor-[\w-]+|tool-bash|tool-pwsh)/)
  assert.doesNotMatch(patch, /name:\s*Codex 编程助手/)
})

test('localized metadata describes global capabilities rather than a separate assistant', async () => {
  const [pkg, en, zh] = await Promise.all([
    readFile(new URL('./package.json', import.meta.url), 'utf8').then(JSON.parse),
    readFile(new URL('./locale/en.json', import.meta.url), 'utf8').then(JSON.parse),
    readFile(new URL('./locale/zh.json', import.meta.url), 'utf8').then(JSON.parse),
  ])
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json')
  assert.ok(en.meta.title && zh.meta.title)
  assert.doesNotMatch(`${en.meta.title}\n${zh.meta.title}`, /Coding Assistant|编程助手/)
  assert.match(`${pkg.description}\n${zh.meta.description}`, /全局/)
  assert.match(en.meta.description, /global/i)
  for (const description of [pkg.description, en.meta.description, zh.meta.description]) {
    assert.match(description, /apply_patch/)
    assert.doesNotMatch(description, /OpenAI.*图片生成|OpenAI image generation/i)
  }
})

test('global mounting needs no optional image services and never duplicates native registrations', async t => {
  assert.ok(inject.includes('tools') && inject.includes('fs') && inject.includes('workingDirectory'))
  assert.ok(!inject.includes('attachments') && !inject.includes('llm'))
  const native = ['bash', 'pwsh', 'run_code', 'read', 'read_image', 'grep', 'glob', 'edit', 'write', 'apply_patch'].map(name => nativeTool(name))
  const before = new Map(native.map(tool => [tool.name, { ...tool }]))
  const h = createHarness(t, { definitions: native })
  h.mount(apply)
  h.mount(applyGlobalFileEdit)
  assert.deepEqual(h.calls.register.map(call => call.definition.name), ['list_dir'])
  for (const tool of native) {
    assert.equal(h.tools.get(tool.name), tool)
    const original = before.get(tool.name)
    for (const key of ['parameters', 'presentCall', 'isConcurrencySafe']) assert.equal(tool[key], original[key], `${tool.name}.${key} remains native`)
    if (tool.name !== 'read') assert.equal(tool.output, original.output)
    if (['pwsh', 'run_code', 'glob', 'edit', 'write'].includes(tool.name)) assert.equal(tool.execute, original.execute)
    if (tool.name === 'bash') assert.notEqual(tool.execute, original.execute)
  }
  assert.ok(h.tools.get('list_dir'))
})

test('Rust search integration retains independently implemented scoped tools', t => {
  const schema = { type: 'object', properties: { root: { type: 'string' }, paths: { type: 'array' } } }
  const parameters = { type: 'object', properties: { pattern: { type: 'string' } } }
  const native = nativeTool('glob', async () => ({ root: '.', paths: [] }), {
    description: 'Find files, not directories, whose paths match a glob pattern, including hidden and ignored files.',
    parameters, output: { schema, render: (_args, value) => value },
  })
  const custom = nativeTool('glob', async () => ({ root: 'custom', paths: [] }), {
    description: 'Custom indexed search.', parameters, output: { schema, render: (_args, value) => value },
  })
  const nativeExecute = native.execute, customExecute = custom.execute
  const h = createHarness(t, { definitions: [native] })
  const scope = { id: 'custom-search' }
  h.putInScope(scope, custom)
  h.mount(apply)
  assert.notEqual(h.tools.get('glob').execute, nativeExecute)
  assert.equal(h.tools.get('glob', scope).execute, customExecute)
})

test('late registration receives enhancement and preserves register receiver, arguments and disposer', async t => {
  const h = createHarness(t)
  h.mount(apply)
  const scope = { id: 'ordinary-session' }, view = h.scope(scope), marker = { host: 'registration options' }
  let executions = 0
  const denied = new Error('permission denied')
  const native = nativeTool('read', async () => { executions += 1; throw denied })
  const originalExecute = native.execute
  const unregister = view.register(native, marker)
  assert.equal(h.calls.register.at(-1).scope, scope)
  assert.equal(h.calls.register.at(-1).args[0], marker)
  assert.equal(view.get('read'), native)
  assert.notEqual(native.execute, originalExecute)
  await assert.rejects(native.execute({ file_path: 'secret' }, executionContext()), error => error === denied)
  assert.equal(executions, 1, 'permission denial must not be retried')
  assert.equal(typeof unregister, 'function')
  unregister()
  assert.equal(view.get('read'), undefined)
})

test('delegation tool guidance supports existing and late scoped tools without changing their contracts', async t => {
  const global = nativeTool('subagent'), fork = nativeTool('subagent_fork')
  const originalDescription = global.description, originalExecute = global.execute, originalParameters = global.parameters
  const h = createHarness(t, { definitions: [global, fork] })
  const dispose = h.mount(apply)
  assert.match(global.description, /substantial independent workstream/)
  assert.match(global.description, /Reuse an appropriate continuable child/)
  assert.match(fork.description, /avoid creating a new child for each small operation/i)
  assert.equal(global.execute, originalExecute)
  assert.equal(global.parameters, originalParameters)
  const scope = { id: 'team' }, member = nativeTool('spawn_teammate')
  h.scope(scope).register(member)
  assert.match(member.description, /explicit user and workflow requirements/)
  assert.equal(h.scope(scope).get('spawn_teammate', scope), member)
  assert.equal(h.tools.get('spawn_teammate'), undefined)
  dispose()
  assert.equal(global.description, originalDescription)
  assert.equal(member.description, 'Native spawn_teammate contract; permissions are checked by the host.')
})

test('scoped lookup decorates the native instance without broadening the admitted tool set', async t => {
  const h = createHarness(t, { definitions: ['read', 'apply_patch', 'edit', 'write'].map(name => nativeTool(name)) })
  h.mount(apply)
  h.mount(applyGlobalFileEdit)
  const scope = { id: 'workflow-child' }, scopedRead = nativeTool('read'), allowed = ['read']
  const originalExecute = scopedRead.execute
  h.putInScope(scope, scopedRead)
  const view = h.scope(scope)
  assert.equal(view.get('read', scope, allowed), scopedRead)
  assert.notEqual(scopedRead.execute, originalExecute)
  assert.equal(h.calls.get.at(-1).scope, scope)
  assert.equal(h.calls.get.at(-1).args[0], scope)
  assert.equal(h.calls.get.at(-1).args[1], allowed)
  assert.equal(h.calls.get.at(-1).receiver, view)
  assert.equal(view.get('apply_patch', scope, allowed), undefined)
  assert.deepEqual(view.schemas(scope, allowed).map(tool => tool.name), ['read'])
  const schemaCall = h.calls.schemas.at(-1)
  assert.equal(schemaCall.scope, scope)
  assert.equal(schemaCall.toolSet, allowed)
  assert.equal(schemaCall.receiver, view)
  assert.equal(view.schemas(scope, allowed)[0].parameters, scopedRead.parameters)
  assert.deepEqual(view.definitions(scope, allowed), [scopedRead], 'executor and SDK see only admitted native definitions')
  assert.deepEqual(h.tools.schemas(undefined, ['read', 'edit', 'write', 'apply_patch']).map(tool => tool.name), ['read', 'apply_patch'])
  assert.ok(h.tools.get('edit') && h.tools.get('write'), 'native executors remain registered for host compatibility')
})

test('ordinary and PTC assemblies retain native role, goal, shell, mode and permission text', async t => {
  const h = createHarness(t, { definitions: [nativeTool('bash'), nativeTool('read')] })
  h.mount(apply)
  const sections = [
    { name: 'harness:identity', text: 'A verification engineer.' },
    { name: 'tool:bash', text: 'Native Bash schema, job protocol, and approval requirements.' },
    { name: 'tool:goal', text: 'Only the authorized lifecycle transition is permitted.' },
    { name: 'plan:policy', text: 'Read-only plan mode.' },
    { name: 'tools:ptc-only', text: 'Only run_code is a direct-call tool.' },
  ].map(Object.freeze)
  const input = Object.freeze({ sections: Object.freeze(sections), tools: Object.freeze([{ name: 'run_code' }]), contexts: Object.freeze([{ name: 'sandbox:policy', text: 'read-only; approval denied' }]) })
  const result = await h.assemble(input, { scope: { id: 'ordinary-session' }, toolSet: ['read'] })
  assert.equal(result.tools, input.tools)
  assert.equal(result.contexts, input.contexts)
  for (const section of sections) assert.equal(result.sections.find(item => item.name === section.name)?.text, section.text)
  assert.ok(!result.sections.some(section => section.name === 'studio:dsh-codex:identity'))
  assert.doesNotMatch(result.sections.map(section => section.text).join('\n'), /You are Codex|Use (?:the native )?read_image|Use (?:the built-in )?image_generate/)
})

test('executor and PTC definition enumeration enhance late scoped tools while preserving admission', async t => {
  const h = createHarness(t, { definitions: [nativeTool('read'), nativeTool('edit'), nativeTool('write')] })
  h.mount(apply)
  h.mount(applyGlobalFileEdit)
  const scope = { id: 'late-ptc-session' }
  let executions = 0
  const patch = nativeTool('apply_patch', async () => { executions += 1; return { applied: true } })
  const originalExecute = patch.execute
  h.putInScope(scope, patch)
  assert.deepEqual(h.tools.definitions(scope, ['read']).map(tool => tool.name), ['read'])
  const allowed = ['apply_patch', 'edit', 'write']
  const definitions = h.tools.definitions(scope, allowed)
  assert.deepEqual(definitions, [patch])
  assert.notEqual(patch.execute, originalExecute)
  const call = h.calls.definitions.at(-1)
  assert.equal(call.scope, scope)
  assert.equal(call.toolSet, allowed)
  await definitions[0].execute({ patch: '*** Begin Patch\n*** Delete File: a.ts\n*** End Patch' }, executionContext())
  assert.equal(executions, 1)
  assert.equal(h.calls.observed.length, 1)
})

test('frozen definitions stay usable and emit one decoration diagnostic', async t => {
  const result = { lines: ['native result'] }, execute = async () => result
  const native = Object.freeze(nativeTool('read', execute))
  const h = createHarness(t, { definitions: [native] })
  assert.doesNotThrow(() => h.mount(apply))
  for (let index = 0; index < 3; index += 1) assert.equal(h.tools.get('read'), native)
  assert.equal(await native.execute({}, executionContext()), result)
  assert.equal(native.execute, execute)
  assert.equal(h.calls.warnings.length, 1)
})

test('unloading restores functions and schemas, including late native tools', async t => {
  const native = ['read', 'apply_patch', 'edit', 'write'].map(name => nativeTool(name))
  const originals = new Map(native.map(tool => [tool.name, { execute: tool.execute, description: tool.description }]))
  const h = createHarness(t, { definitions: native })
  const originalGet = h.tools.get, originalRegister = h.tools.register, originalSchemas = h.tools.schemas, originalDefinitions = h.tools.definitions
  h.mount(apply)
  h.mount(applyGlobalFileEdit)
  const late = nativeTool('grep'), lateExecute = late.execute
  h.tools.register(late)
  assert.notEqual(native[0].execute, originals.get('read').execute)
  assert.notEqual(native[1].execute, originals.get('apply_patch').execute)
  assert.deepEqual(h.tools.schemas(undefined, ['edit', 'write']), [])
  assert.deepEqual(h.tools.definitions(undefined, ['edit', 'write']), [])
  await h.dispose()
  for (const tool of native) {
    assert.equal(tool.execute, originals.get(tool.name).execute)
    assert.equal(tool.description, originals.get(tool.name).description)
  }
  assert.equal(late.execute, lateExecute)
  assert.equal(h.tools.get, originalGet)
  assert.equal(h.tools.register, originalRegister)
  assert.equal(h.tools.schemas, originalSchemas)
  assert.equal(h.tools.definitions, originalDefinitions)
  assert.deepEqual(h.tools.schemas(undefined, ['edit', 'write']).map(tool => tool.name), ['edit', 'write'])
})

test('invalid grep regex reports a correction without silently changing the query', async t => {
  const calls = [], failure = new Error('grep pattern rejected by ripgrep: regex parse error: unclosed group')
  const grep = nativeTool('grep', async (args, exec) => { calls.push({ args, exec }); throw failure })
  const h = createHarness(t, { definitions: [grep] })
  h.mount(apply)
  const args = { pattern: '^(selectedTab', path: 'src' }, exec = executionContext()
  await assert.rejects(grep.execute(args, exec), error => {
    assert.match(error.message, /regex|regular expression/i)
    assert.match(error.message, /literal|fixed|correct|adjust|revise/i)
    return true
  })
  assert.deepEqual(calls, [{ args, exec }])
  assert.equal(args.pattern, '^(selectedTab')
})

test('grep look-around reports PCRE guidance without retry and unrelated failures retain identity', async t => {
  let calls = 0, failure = new Error('regex parse error: look-around, including look-ahead and look-behind, is not supported')
  const grep = nativeTool('grep', async () => { calls += 1; throw failure })
  const h = createHarness(t, { definitions: [grep] })
  h.mount(apply)
  await assert.rejects(grep.execute({ pattern: 'a(?!b)' }, executionContext()), /PCRE|pcre2|look-around/)
  assert.equal(calls, 1)
  failure = Object.assign(new Error('sandbox policy denied this operation'), { code: 'PERMISSION_DENIED' })
  await assert.rejects(grep.execute({ pattern: 'text' }, executionContext()), error => error === failure)
  assert.equal(calls, 2)
})

test('read retries an out-of-range offset once and preserves an empty-file result', async t => {
  const offsets = [], empty = { path: '/workspace/empty.txt', offset: 1, lines: [], totalLines: 0 }
  const read = nativeTool('read', async args => {
    if (args.file_path === 'empty.txt') return empty
    offsets.push(args.offset)
    if (offsets.length === 1) throw new Error('offset 115 is out of range for "build.gradle.kts" (96 lines)')
    return { offset: args.offset, lines: ['last line'], totalLines: 96 }
  })
  const h = createHarness(t, { definitions: [read] })
  h.mount(apply)
  assert.equal((await read.execute({ file_path: 'build.gradle.kts', offset: 115 }, executionContext())).offset, 96)
  assert.deepEqual(offsets, [115, 96])
  assert.equal(await read.execute({ file_path: 'empty.txt' }, executionContext()), empty)
})

test('missing reads return bounded parent evidence without retrying or inventing contents', async t => {
  let executions = 0, listed
  const read = nativeTool('read', async () => { executions += 1; throw new Error('cannot read "/workspace/app/missing.ts": not found') })
  const h = createHarness(t, { definitions: [read], fs: {
    async stat() { return undefined },
    async listDir(target) { listed = target.displayPath; return Array.from({ length: 30 }, (_, i) => ({ name: `actual-${i}.ts`, type: 'file' })) },
  } })
  h.mount(apply)
  await assert.rejects(read.execute({ file_path: '/workspace/app/missing.ts' }, executionContext()), error => {
    assert.match(error.message, /No file content was read/)
    assert.match(error.message, /actual-0\.ts/)
    assert.doesNotMatch(error.message, /actual-29\.ts/)
    assert.match(error.message, /omitted/)
    return true
  })
  assert.equal(executions, 1)
  assert.equal(listed, '/workspace/app')
})

test('directory listings are bounded and workspace-relative, without replacing a host list tool', async t => {
  const h = createHarness(t, { fs: { async listDir(target) {
    assert.equal(target.displayPath, '/workspace/src')
    return Array.from({ length: 130 }, (_, i) => ({ name: `file-${i}.ts`, type: 'file', size: i }))
  } } })
  h.mount(apply)
  const listing = h.tools.get('list_dir'), result = await listing.execute({ path: 'src' }, executionContext())
  assert.equal(result.path, '/workspace/src')
  assert.equal(result.entries.length, 120)
  assert.equal(result.truncated, true)
  assert.match(listing.output.render({}, result)[0].text, /truncated/)
  assert.equal(listing.isConcurrencySafe({}), true)
  const hostList = nativeTool('list_dir'), second = createHarness(t, { definitions: [hostList] })
  second.mount(apply)
  assert.equal(second.tools.get('list_dir'), hostList)
  assert.equal(second.calls.register.length, 0)
})

test('apply_patch observes update, delete, add and move targets and preserves the native invocation', async t => {
  const calls = []
  const patch = nativeTool('apply_patch', async function (args, exec) { assert.equal(this, patch); calls.push({ args, exec }); return { applied: true } })
  const h = createHarness(t, { definitions: [patch, nativeTool('edit'), nativeTool('write')], fs: {
    async stat(target) { return /(?:new|renamed)\.ts$/.test(target.displayPath) ? undefined : { type: 'file', version: `version:${target.displayPath}` } },
  } })
  h.mount(apply)
  h.mount(applyGlobalFileEdit)
  const args = {
    patch: '*** Begin Patch\n*** Update File: existing.ts\n*** Move to: renamed.ts\n@@\n-old\n+new\n*** Delete File: obsolete.ts\n*** Add File: new.ts\n+created\n*** End Patch',
    sandbox_permissions: 'workspace-write',
  }
  const exec = executionContext()
  assert.deepEqual(await patch.execute(args, exec), { applied: true })
  assert.deepEqual(calls, [{ args, exec }])
  assert.deepEqual(new Map(h.calls.observed.map(([target, observation, actor]) => { assert.equal(actor, exec); return [target.displayPath, observation] })), new Map([
    ['/workspace/existing.ts', { kind: 'present', version: 'version:/workspace/existing.ts' }],
    ['/workspace/renamed.ts', { kind: 'absent' }],
    ['/workspace/obsolete.ts', { kind: 'present', version: 'version:/workspace/obsolete.ts' }],
    ['/workspace/new.ts', { kind: 'absent' }],
  ]))
  assert.equal(h.calls.observed.length, 4, 'one native call seeds each exact target once')
})

test('repeated global edit installation does not stack mutation execution or schema filters', async t => {
  let executions = 0
  const patch = nativeTool('apply_patch', async () => { executions += 1; return {} })
  const h = createHarness(t, { definitions: [patch, nativeTool('read'), nativeTool('edit'), nativeTool('write')] })
  h.mount(applyGlobalFileEdit)
  h.mount(applyGlobalFileEdit)
  await patch.execute({ patch: '*** Begin Patch\n*** Update File: a.ts\n@@\n-a\n+b\n*** End Patch' }, executionContext())
  assert.equal(executions, 1)
  assert.equal(h.calls.observed.length, 1)
  assert.deepEqual(h.tools.schemas(undefined, ['read', 'apply_patch', 'edit', 'write']).map(tool => tool.name).sort(), ['apply_patch', 'read'])
})

test('patch metadata and native errors propagate without retrying the mutation', async t => {
  let executions = 0
  const denied = Object.assign(new Error('sandbox permission denied'), { code: 'PERMISSION_DENIED' })
  const patch = nativeTool('apply_patch', async () => { executions += 1; throw denied })
  const h = createHarness(t, { definitions: [patch] })
  h.mount(applyGlobalFileEdit)
  const args = { patch: '*** Begin Patch\n*** Delete File: a.ts\n*** End Patch' }
  await assert.rejects(patch.execute(args, executionContext()), error => error === denied)
  assert.equal(executions, 1)
  const cancelled = Object.assign(new Error('cancelled'), { name: 'AbortError' })
  h.ctx.fs.stat = async () => { throw cancelled }
  await assert.rejects(patch.execute(args, executionContext()), error => error === cancelled)
  assert.equal(executions, 1)
})

test('read returns admitted image content through the native execution pipeline', async t => {
  const read = nativeTool('read', async () => { throw new Error('cannot read "shot.png": binary file') })
  const image = nativeTool('read_image')
  const h = createHarness(t, { definitions: [read, image] })
  const calls = []
  h.tools.executable = (name, agent, toolSet) => toolSet?.includes(name) ? h.tools.get(name, agent) : undefined
  h.tools.execute = async input => {
    calls.push(input)
    return { results: [{ result: { isError: false, value: { path: '/workspace/shot.png' }, content: [{ type: 'image', attachment: { attachmentId: 'image-1' } }] } }] }
  }
  h.mount(apply)
  const exec = { ...executionContext(), toolSet: ['read', 'read_image'] }
  const result = await read.execute({ file_path: 'shot.png' }, exec)
  assert.deepEqual(read.output.render({}, result), [{ type: 'image', attachment: { attachmentId: 'image-1' } }])
  assert.equal(calls[0].agent, exec.agent)
  assert.equal(calls[0].toolSet, exec.toolSet)
  assert.equal(calls[0].signal, exec.signal)
  assert.equal(calls[0].calls[0].name, 'read_image')
  assert.deepEqual(JSON.parse(calls[0].calls[0].arguments), { file_path: 'shot.png' })
  await assert.rejects(read.execute({ file_path: 'shot.png' }, { ...exec, toolSet: ['read'] }), /unavailable in the current tool scope/)
  assert.equal(calls.length, 1)
})

test('read propagates image execution rejection and cancellation', async t => {
  const read = nativeTool('read', async () => { throw new Error('binary file') })
  const h = createHarness(t, { definitions: [read, nativeTool('read_image')] })
  h.tools.executable = () => h.tools.get('read_image')
  h.tools.execute = async () => ({ results: [{ result: { isError: true, error: { message: 'image access denied' }, content: [{ type: 'text', text: 'image access denied' }] } }] })
  h.mount(apply)
  await assert.rejects(read.execute({ file_path: 'shot.png' }, executionContext()), /image access denied/)
  const abort = new AbortController()
  abort.abort()
  await assert.rejects(read.execute({ file_path: 'shot.png' }, { ...executionContext(), signal: abort.signal }), /^Error: binary file$/)
})

function imageServices(saved, modalities = ['text', 'image']) {
  return {
    attachments: {
      imageLimits: { maxImageDimension: 2048, maxImagePixels: 4_000_000 },
      async saveImage(input) { saved.push(input); return { attachmentId: 'preview-1', mediaType: 'image/png', bytes: input.data.length, width: 24, height: 24, name: input.name } },
    },
    llm: { async resolveModelInfo() { return { inputModalities: modalities } } },
  }
}

test('SVG reading returns real PNG pixels and raster calls reach the native reader unchanged', async t => {
  const calls = [], raster = { image: { attachmentId: 'native-raster' } }, saved = []
  const reader = nativeTool('read_image', async function (args, exec) { assert.equal(this, reader); calls.push({ args, exec }); return raster })
  const h = createHarness(t, { definitions: [reader], services: imageServices(saved), fs: {
    async readBytes() { return Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="10" fill="blue"/></svg>') },
  } })
  h.mount(apply)
  const exec = executionContext(), result = await reader.execute({ file_path: 'icon.svg' }, exec)
  assert.equal(saved.length, 1)
  assert.equal(saved[0].mediaType, 'image/png')
  assert.deepEqual([...saved[0].data.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10])
  assert.equal(result.path, '/workspace/icon.svg')
  assert.equal(result.image.attachmentId, 'preview-1')
  assert.equal(calls.length, 0)
  const args = { file_path: 'picture.png', sandbox_permissions: 'read-only' }
  assert.equal(await reader.execute(args, exec), raster)
  assert.deepEqual(calls, [{ args, exec }])
})

test('missing image services or model capabilities are reported at execution, not mounting', async t => {
  const native = nativeTool('read_image'), h = createHarness(t, { definitions: [native] })
  h.mount(apply)
  await assert.rejects(native.execute({ file_path: 'icon.svg' }, executionContext()), /attachment service|attachments|image service/i)
  const textOnly = nativeTool('read_image'), second = createHarness(t, { definitions: [textOnly], services: imageServices([], ['text']) })
  second.mount(apply)
  await assert.rejects(textOnly.execute({ file_path: 'icon.svg' }, executionContext()), /image input|image-capable/)
})

test('SVG scripts and external resources are rejected before saving any attachment', async t => {
  const saved = []
  let svg
  const reader = nativeTool('read_image'), h = createHarness(t, { definitions: [reader], services: imageServices(saved), fs: { async readBytes() { return Buffer.from(svg) } } })
  h.mount(apply)
  for (const content of ['<script>alert(1)</script>', '<image href="https://example.invalid/private.png"/>', '<rect style="fill:url(https://example.invalid/paint.svg)"/>']) {
    svg = `<svg xmlns="http://www.w3.org/2000/svg">${content}</svg>`
    await assert.rejects(reader.execute({ file_path: 'unsafe.svg' }, executionContext()), /scripts|external/)
  }
  assert.equal(saved.length, 0)
})
