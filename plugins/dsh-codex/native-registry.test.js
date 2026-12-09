import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import sharp from 'sharp'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import * as enhancement from './index.js'
import * as editing from './global-file-edit.js'
import * as behavior from './global-behavior.js'
import * as renderer from './prompt-renderer.js'
import * as modelPrompts from './model-prompts.js'

// Optional fixture: ordinary `npm test` does not install a second DSH runtime.
// Once installed, broken/incompatible host imports are failures, not skips.
const desktopEntry = process.env.DSH_WORKFLOW_TEST_ENTRY
const hostInstalled = Boolean(desktopEntry) || existsSync(new URL('./tests/host/node_modules/@deepseek-ai/dsh-tools/package.json', import.meta.url))
if (desktopEntry) {
  const resources = desktopEntry.slice(0, desktopEntry.indexOf('/app.asar/'))
  const { registerHostModuleFallback } = await import(pathToFileURL(resources + '/host-module-fallback.mjs').href)
  registerHostModuleFallback(desktopEntry)
}
const hostRequire = createRequire(desktopEntry ?? new URL('./tests/host/package.json', import.meta.url))
const loadHost = name => import(pathToFileURL(hostRequire.resolve(name)).href)
const host = hostInstalled ? await Promise.all([
  loadHost('@deepseek-ai/cordis'),
  loadHost('@deepseek-ai/dsh-system-prompt'),
  loadHost('@deepseek-ai/dsh-tools'),
  loadHost('@deepseek-ai/dsh-scope'),
  loadHost('@deepseek-ai/dsh-tool-executor-native'),
  loadHost('@deepseek-ai/dsh-tool-fs'),
]) : undefined

function definition(name, execute = async args => args) {
  return {
    name,
    description: `Native ${name}; original host contract.`,
    parameters: { file_path: { type: 'string' }, offset: { type: 'integer' }, patch: { type: 'string' } },
    output: { schema: {}, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    isConcurrencySafe: () => false,
    execute,
  }
}

async function disposeFiber(fiber) {
  await fiber.dispose()
  while (fiber.inertia !== undefined) await fiber.inertia
}

async function fixture(t) {
  const [{ Context }, { default: SystemPrompt }, { default: Tools }, { createScope }, Native] = host
  const ctx = new Context()
  const fibers = [], scopes = [], registered = [], observed = [], hostErrors = []
  const removeLogger = ctx.logger.exporter({ export(message) {
    if (message.type === 'error') hostErrors.push(message.args.map(value => String(value)).join(' '))
  } })
  const provideFs = ctx.provide('fs', {
    async resolve(filePath, options = {}) { return { displayPath: path.resolve(options.cwd ?? '/workspace', filePath) } },
    async stat() { return { type: 'file', version: 'native-fixture-v1' } },
    async listDir() { return [{ name: 'actual.txt', type: 'file', size: 4 }] },
    processPath(target) { return target.displayPath },
  })
  const provideWorkingDirectory = ctx.provide('workingDirectory', { async ensure() { return '/workspace' } })
  const removeObservation = ctx.on('fs/observed', (...args) => observed.push(args))
  async function mount(plugin, config) {
    const fiber = await ctx.plugin(plugin, config)
    fibers.push(fiber)
    return fiber
  }
  t.after(async () => {
    for (const scope of scopes.reverse()) await scope.dispose()
    for (const fiber of fibers.reverse()) await disposeFiber(fiber)
    for (const unregister of registered.reverse()) unregister()
    removeObservation()
    provideWorkingDirectory()
    provideFs()
    await removeLogger()
    assert.deepEqual(hostErrors, [], 'the real host must not swallow startup or disposal errors')
  })
  await mount(SystemPrompt)
  await mount(Tools)
  await mount(Native)
  const scopeOwner = await mount({ name: 'native-registry-fixture-scope-owner', inject: ['tools', 'systemPrompt'], apply() {} })
  return {
    ctx, observed, mount,
    register(tool, options) {
      const unregister = ctx.tools.register(tool, options)
      registered.push(unregister)
      return unregister
    },
    scope(key = {}, options) {
      const scope = createScope(scopeOwner.ctx, key, options)
      scopes.push(scope)
      return { ...scope, key }
    },
    async call(name, args, agent, toolSet) {
      return ctx.tools.execute({
        calls: [{ type: 'tool-call', id: 'native-fixture-call', name, arguments: JSON.stringify(args) }],
        signal: new AbortController().signal,
        ...(agent === undefined ? {} : { agent }),
        ...(toolSet === undefined ? {} : { toolSet }),
      })
    },
  }
}

test('real DSH registry and native executor integration', {
  skip: hostInstalled ? false : 'Optional host fixture is absent; run npm ci --prefix tests/host, then node --test native-registry.test.js.',
}, async t => {
  await t.test('prompt mode service can be supplied after the prompt plugins start', async t => {
    const h = await fixture(t)
    await h.mount(renderer)
    await h.mount(modelPrompts)
    await h.mount(behavior)
    await h.ctx.systemPrompt.assemble()
    let mode = 'natural'
    const removeMode = h.ctx.provide('studioPromptMode', { modeFor: () => mode })
    t.after(removeMode)
    const natural = await h.ctx.systemPrompt.assemble()
    assert.ok(!natural.sections.some(section => section.text === behavior.GLOBAL_AGENT_RULES))
    mode = 'docs'
    const docs = await h.ctx.systemPrompt.assemble()
    assert.ok(!docs.sections.some(section => section.text === behavior.GLOBAL_AGENT_RULES))
    assert.ok(docs.sections.some(section => section.text.includes('## Document work')))
    mode = 'strict'
    const strict = await h.ctx.systemPrompt.assemble()
    assert.ok(strict.sections.some(section => section.text === behavior.GLOBAL_AGENT_RULES))
  })

  await t.test('delegation descriptions are visible only where the original tools are admitted', async t => {
    const h = await fixture(t)
    const agent = h.scope()
    const child = definition('subagent'), teammate = definition('spawn_teammate')
    h.register(child)
    agent.ctx.tools.register(teammate)
    await h.mount(enhancement)
    const ordinary = await h.ctx.systemPrompt.assemble()
    assert.match(ordinary.tools.find(tool => tool.name === 'subagent').description, /substantial independent workstream/)
    assert.ok(!ordinary.tools.some(tool => tool.name === 'spawn_teammate'))
    const team = await h.ctx.systemPrompt.assemble({ scope: agent.key })
    assert.match(team.tools.find(tool => tool.name === 'spawn_teammate').description, /Reuse an appropriate continuable child/)
    agent.ctx.tools.restrict({ allow: ['list_dir'] })
    const restricted = await h.ctx.systemPrompt.assemble({ scope: agent.key })
    assert.ok(!restricted.tools.some(tool => tool.name === 'subagent'))
    assert.ok(restricted.tools.some(tool => tool.name === 'spawn_teammate'))
  })

  await t.test('native filesystem tools read an actual PNG through read', async t => {
    const h = await fixture(t)
    const temp = await mkdtemp(path.join(os.tmpdir(), 'dsh-unified-read-'))
    t.after(() => rm(temp, { recursive: true, force: true }))
    const imagePath = path.join(temp, 'image.png')
    const png = await sharp({ create: { width: 3, height: 2, channels: 3, background: '#3480c2' } }).png().toBuffer()
    await writeFile(imagePath, png)
    h.ctx.fs.stat = async target => ({ type: 'file', version: 'v1', size: (await stat(target.displayPath)).size })
    h.ctx.fs.readText = async target => {
      const bytes = await readFile(target.displayPath)
      if (bytes.includes(0)) throw new Error(`cannot read "${target.displayPath}": binary file`)
      return bytes.toString('utf8')
    }
    h.ctx.fs.readBytes = async target => readFile(target.displayPath)
    const saved = []
    const removeAttachments = h.ctx.provide('attachments', {
      imageLimits: { mediaTypes: ['image/png'], maxImageBytes: 1024 * 1024, maxMessageImageBytes: 1024 * 1024 },
      async saveImage(input) { saved.push(input); return { attachmentId: 'real-png', mediaType: input.mediaType, bytes: input.data.length, width: 3, height: 2, name: input.name } },
    })
    const removeLlm = h.ctx.provide('llm', { async resolveModelInfo() { return { inputModalities: ['text', 'image'] } } })
    t.after(() => { removeLlm(); removeAttachments() })
    await h.mount(host[5], { read: true, readImage: true, write: false, edit: false, applyPatch: false, readLimit: 100, readMaxLineLength: 1000, readMaxBytes: 10000, readStreamMinSize: 10000 })
    await h.mount(enhancement)
    const agent = h.scope({ session: { requestHeader: () => ({ config: { provider: 'test', model: 'vision' } }) }, options: {} })
    const output = await h.call('read', { file_path: imagePath }, agent.key)
    assert.equal(output.results[0].result.isError, false, JSON.stringify(output.results[0].result))
    assert.equal(output.results[0].result.content[1].attachment.attachmentId, 'real-png')
    assert.deepEqual(saved[0].data, png)
    assert.equal(saved[0].mediaType, 'image/png')
    const disposeGuard = h.ctx.on('tools/pre-execute', async exec => exec.name === 'read_image' ? { kind: 'deny', reason: 'image access denied by policy' } : { kind: 'allow' })
    t.after(disposeGuard)
    const denied = await h.call('read', { file_path: imagePath }, agent.key)
    assert.equal(denied.results[0].result.isError, true)
    assert.match(denied.results[0].result.content[0].text, /image access denied by policy/)
    assert.equal(saved.length, 1)
  })

  await t.test('read returns image blocks through the native executor and honors tool admission', async t => {
    const h = await fixture(t)
    const read = definition('read', async args => {
      if (args.file_path.endsWith('.png')) throw new Error(`cannot read "${args.file_path}": binary file`)
      return { path: args.file_path, text: 'file content' }
    })
    read.output.schema = { type: 'object', additionalProperties: false, required: ['path', 'text'], properties: { path: { type: 'string' }, text: { type: 'string' } } }
    let imageCalls = 0
    const image = definition('read_image', async args => { imageCalls++; return { path: args.file_path } })
    image.output.schema = { type: 'object', required: ['path'], properties: { path: { type: 'string' } } }
    image.output.render = () => [{ type: 'text', text: 'image content' }, { type: 'image', attachment: { attachmentId: 'image-1', mediaType: 'image/png', bytes: 10, width: 1, height: 1 } }]
    h.register(read)
    h.register(image)
    await h.mount(enhancement)
    const agent = h.scope()
    const text = await h.call('read', { file_path: 'example.txt' }, agent.key)
    assert.equal(text.results[0].result.isError, false)
    assert.match(text.results[0].result.content[0].text, /file content/)
    const output = await h.call('read', { file_path: 'shot.png' }, agent.key)
    assert.equal(output.results[0].result.isError, false, JSON.stringify(output.results[0].result))
    assert.equal(output.results[0].result.content[1].type, 'image')
    assert.equal(output.results[0].result.content[1].attachment.attachmentId, 'image-1')
    assert.equal(imageCalls, 1)
    agent.ctx.tools.restrict({ allow: ['read'] })
    const denied = await h.call('read', { file_path: 'shot.png' }, agent.key)
    assert.equal(denied.results[0].result.isError, true)
    assert.match(denied.results[0].result.content[0].text, /unavailable in the current tool scope/)
    assert.equal(imageCalls, 1)
  })

  await t.test('global mount decorates existing tools and executes through the native pipeline', async t => {
    const h = await fixture(t)
    const attempts = []
    const read = definition('read', async args => {
      attempts.push(args.offset)
      if (args.offset > 2) throw new Error(`offset ${args.offset} is out of range for actual.txt (2 lines)`)
      return { source: 'native read', offset: args.offset }
    })
    const originalExecute = read.execute
    h.register(read)
    await h.mount(enhancement)
    assert.equal(h.ctx.tools.get('read'), read)
    assert.notEqual(read.execute, originalExecute)
    const assembly = await h.ctx.systemPrompt.assemble()
    assert.deepEqual(assembly.tools.map(tool => tool.name).sort(), ['list_dir', 'read'])
    const output = await h.call('read', { file_path: 'actual.txt', offset: 9 })
    assert.equal(output.results.length, 1)
    assert.equal(output.results[0].result.isError, false)
    assert.deepEqual(attempts, [9, 2])
    assert.match(output.results[0].result.content[0].text, /native read/)
    const directory = await h.call('list_dir', {})
    assert.equal(directory.results[0].result.isError, false)
    assert.match(directory.results[0].result.content[0].text, /actual\.txt/)
  })

  await t.test('real scoped shadowing and restrictions survive global and late decoration', async t => {
    const h = await fixture(t)
    const globalRead = definition('read', async () => ({ owner: 'global' }))
    h.register(globalRead)
    h.register(definition('grep'))
    const left = h.scope(), right = h.scope()
    const localRead = definition('read', async args => ({ owner: 'left', offset: args.offset }))
    const localExecute = localRead.execute
    left.ctx.tools.register(localRead)
    await h.mount(enhancement)
    assert.equal(h.ctx.tools.executable('read', left.key), localRead)
    assert.notEqual(localRead.execute, localExecute, 'pre-existing scoped tools must be decorated at dispatch too')
    assert.equal(h.ctx.tools.get('read', right.key), globalRead)
    assert.equal(h.ctx.tools.get('read'), globalRead)
    const lateRead = definition('read', async () => ({ owner: 'right' }))
    const lateExecute = lateRead.execute
    right.ctx.tools.register(lateRead)
    assert.equal(h.ctx.tools.executable('read', right.key), lateRead)
    assert.notEqual(lateRead.execute, lateExecute)
    left.ctx.tools.restrict({ allow: ['read'] })
    const leftAssembly = await h.ctx.systemPrompt.assemble({ scope: left.key })
    const rightAssembly = await h.ctx.systemPrompt.assemble({ scope: right.key })
    assert.deepEqual(leftAssembly.tools.map(tool => tool.name), ['read'])
    assert.deepEqual(rightAssembly.tools.map(tool => tool.name).sort(), ['grep', 'list_dir', 'read'])
    assert.equal(h.ctx.tools.executable('list_dir', left.key), undefined)
    assert.equal(h.ctx.tools.get('grep', left.key), undefined)
    const output = await h.call('read', {}, right.key)
    assert.equal(output.results[0].result.isError, false)
    assert.match(output.results[0].result.content[0].text, /right/)
  })

  await t.test('native executor projection hides legacy mutations and honors step admission', async t => {
    const h = await fixture(t)
    for (const name of ['read', 'edit', 'write', 'apply_patch']) h.register(definition(name))
    const agent = h.scope()
    h.register(definition('conditional'), { when: ({ modelSelection }) => modelSelection.model === 'enabled' })
    await h.mount(editing)
    const disabled = await h.ctx.tools.resolve({ agent: agent.key, modelSelection: { provider: 'fixture', model: 'disabled' }, signal: new AbortController().signal })
    t.after(() => disabled.dispose())
    const declared = await h.ctx.systemPrompt.assemble({ scope: agent.key, toolSet: disabled })
    assert.deepEqual(declared.tools.map(tool => tool.name).sort(), ['apply_patch', 'read'])
    assert.deepEqual(h.ctx.tools.definitions(agent.key, disabled).map(tool => tool.name).sort(), ['apply_patch', 'read'])
    assert.deepEqual(h.ctx.tools.schemas(agent.key, disabled).map(tool => tool.name).sort(), ['apply_patch', 'read'])
    assert.equal(h.ctx.tools.executable('conditional', agent.key, disabled), undefined)
    assert.equal(h.ctx.tools.executable('conditional', agent.key), undefined)
    assert.equal(h.ctx.tools.executable('read', {}, disabled), undefined, 'a step must not leak admission into another scope')
    agent.ctx.tools.restrict({ allow: ['read'] })
    const restricted = await h.ctx.systemPrompt.assemble({ scope: agent.key, toolSet: disabled })
    assert.deepEqual(restricted.tools.map(tool => tool.name), ['read'])
    assert.equal(h.ctx.tools.executable('apply_patch', agent.key, disabled), undefined)
  })

  await t.test('late patch tools use original execution, native observations and unload cleanly', async t => {
    const h = await fixture(t)
    h.register(definition('edit'))
    h.register(definition('write'))
    const editingFiber = await h.mount(editing)
    const agent = h.scope()
    let called = 0
    const patch = definition('apply_patch', async args => { called += 1; return { applied: args.patch } })
    const original = patch.execute
    agent.ctx.tools.register(patch)
    assert.equal(h.ctx.tools.get('apply_patch'), undefined, 'scoped patch must not leak into the global view')
    assert.equal(h.ctx.tools.executable('apply_patch', agent.key), patch)
    assert.notEqual(patch.execute, original)
    const patchText = '*** Begin Patch\n*** Update File: actual.txt\n@@\n-old\n+new\n*** End Patch'
    const result = await h.call('apply_patch', { patch: patchText }, agent.key)
    assert.equal(result.results[0].result.isError, false)
    assert.equal(called, 1)
    assert.equal(h.observed.length, 1)
    assert.equal(h.observed[0][0].displayPath, '/workspace/actual.txt')
    assert.deepEqual(h.observed[0][1], { kind: 'present', version: 'native-fixture-v1' })
    await disposeFiber(editingFiber)
    assert.equal(patch.execute, original)
    const restored = await h.ctx.systemPrompt.assemble({ scope: agent.key })
    assert.deepEqual(restored.tools.map(tool => tool.name).sort(), ['apply_patch', 'edit', 'write'])
  })

  await t.test('plugin disposal restores definitions and leaves independent scopes and restrictions intact', async t => {
    const h = await fixture(t)
    const read = definition('read')
    const original = read.execute
    h.register(read)
    for (const name of ['edit', 'write', 'apply_patch']) h.register(definition(name))
    const runtimeFiber = await h.mount(enhancement)
    const editFiber = await h.mount(editing)
    const agent = h.scope()
    agent.ctx.tools.restrict({ allow: ['read'] })
    const local = definition('local_only')
    agent.ctx.tools.register(local)
    await disposeFiber(runtimeFiber)
    await disposeFiber(editFiber)
    assert.equal(read.execute, original)
    assert.equal(h.ctx.tools.get('list_dir'), undefined)
    assert.equal(h.ctx.tools.get('local_only', agent.key), local)
    assert.equal(h.ctx.tools.get('local_only'), undefined)
    assert.deepEqual((await h.ctx.systemPrompt.assemble()).tools.map(tool => tool.name).sort(), ['apply_patch', 'edit', 'read', 'write'])
    assert.deepEqual((await h.ctx.systemPrompt.assemble({ scope: agent.key })).tools.map(tool => tool.name).sort(), ['local_only', 'read'])
    const after = definition('read')
    const afterExecute = after.execute
    agent.ctx.tools.register(after)
    assert.equal(h.ctx.tools.executable('read', agent.key).execute, afterExecute, 'unloaded plugin must not decorate future tools')
  })

  await t.test('multiple global owners retain enhancements until the last actual Cordis fiber unloads', async t => {
    const h = await fixture(t)
    const read = definition('read')
    const original = read.execute
    h.register(read)
    const first = await h.mount(enhancement)
    const second = await h.mount(enhancement)
    await disposeFiber(first)
    assert.notEqual(read.execute, original, 'the surviving owner must retain read enhancement')
    assert.ok(h.ctx.tools.get('list_dir'), 'a surviving owner must retain directory access')
    const listing = await h.call('list_dir', {})
    assert.equal(listing.results[0].result.isError, false)
    await disposeFiber(second)
    assert.equal(read.execute, original)
    assert.equal(h.ctx.tools.get('list_dir'), undefined)
  })

  await t.test('native complete persona remains authoritative with all global prompt components', async t => {
    const h = await fixture(t)
    h.register(definition('read'))
    await h.mount(renderer)
    await h.mount(modelPrompts)
    await h.mount(behavior)
    const role = h.scope()
    role.ctx.systemPrompt.section({ name: 'reviewer:complete', order: 0, complete: true, text: 'Only review RTL. Do not implement changes.' })
    const assembly = await h.ctx.systemPrompt.assemble({ scope: role.key })
    assert.deepEqual(assembly.sections, [{ name: 'reviewer:complete', text: 'Only review RTL. Do not implement changes.' }])
    assert.deepEqual(assembly.tools.map(tool => tool.name), ['read'])
  })
})
