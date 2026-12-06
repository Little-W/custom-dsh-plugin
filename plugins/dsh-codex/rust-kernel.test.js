import test from 'node:test'
import assert from 'node:assert/strict'
import { installRustShell } from './rust-kernel/integration.js'
import { binaryPath } from './rust-kernel/lib/kernel.js'

test('Rust shell preserves the DSH execution and sandbox services across plugin lifetimes', async () => {
  const calls = []
  class SandboxBashExecutor {
    executeArgv(spec, argv, started) { calls.push({ spec, argv, started, receiver: this }); return 'process' }
    confine(command, policy, signal) { return { command, policy, signal } }
  }
  const shell = new SandboxBashExecutor()
  const originalExecute = shell.executeArgv
  const originalConfine = shell.confine
  const sandbox = { confine(argv, policy, signal) { return { argv, policy, signal } } }
  const disposeFirst = installRustShell(shell, sandbox)
  const disposeSecond = installRustShell(shell, sandbox)
  const spec = { workdir: '/tmp', timeoutMs: 1000 }
  const onStarted = () => {}
  assert.equal(shell.executeArgv(spec, ['bash', '-c', 'printf hello'], onStarted), 'process')
  assert.deepEqual(calls[0].argv, [binaryPath, 'shell', 'printf hello'])
  assert.equal(calls[0].receiver, shell)
  assert.equal(calls[0].started, onStarted)
  const direct = ['/bin/echo', 'hello']
  shell.executeArgv(spec, direct)
  assert.equal(calls[1].argv, direct)
  const signal = new AbortController().signal
  const policy = { mode: 'workspace-write' }
  assert.deepEqual(shell.confine('pwd', policy, signal), { argv: [binaryPath, 'shell', 'pwd'], policy, signal })
  disposeFirst()
  disposeFirst()
  assert.notEqual(shell.executeArgv, originalExecute)
  disposeSecond()
  assert.equal(shell.executeArgv, originalExecute)
  assert.equal(shell.confine, originalConfine)
})

test('Rust read preserves DSH file observations and bounded line windows', { skip: !process.env.DSH_RUST_HOST_DIR }, async t => {
  const { createRequire, registerHooks } = await import('node:module')
  const { pathToFileURL } = await import('node:url')
  const { mkdtemp, writeFile, stat, rm } = await import('node:fs/promises')
  const { join, resolve } = await import('node:path')
  const host = createRequire(join(process.env.DSH_RUST_HOST_DIR, 'package.json'))
  const load = async name => import(pathToFileURL(host.resolve(name)).href)
  const [{ Context }, { default: LocalSubprocess }, { default: LocalSandbox }, { installRustKernel, rustBash, rustRead, rustSearch }] = await Promise.all([
    load('@deepseek-ai/cordis'), load('@deepseek-ai/dsh-subprocess-local'), load('@deepseek-ai/dsh-sandbox-local'), import('./rust-kernel/integration.js'),
  ])
  const { tmpdir } = await import('node:os')
  const root = await mkdtemp(join(tmpdir(), 'rust-read-'))
  const provider = new Context()
  const subprocessFiber = await provider.plugin(LocalSubprocess)
  const sandboxFiber = await provider.plugin(LocalSandbox)
  const observations = []
  let cleanup = () => {}
  const shell = { executeArgv() {}, confine() {} }
  const services = { subprocess: provider.subprocess, sandbox: provider.sandbox, shell, sandboxPolicy: { resolve: () => ({ mode: 'workspace-write', workspaceRoot: root }) } }
  const scope = { ...services, get: key => services[key], effect: setup => { cleanup = setup() } }
  const ctx = {
    inject(_names, setup) { setup(scope); return () => cleanup() },
    get: key => services[key],
    workingDirectory: { ensure: async () => root },
    fs: {
      resolve: async file => ({ displayPath: resolve(root, file) }),
      stat: async target => { const value = await stat(target.displayPath); return { type: 'file', version: `${value.size}:${value.mtimeMs}` } },
      processPath: target => target.displayPath,
    },
    emit: (...args) => observations.push(args),
  }
  const dispose = installRustKernel(ctx)
  const hooks = registerHooks({ resolve(specifier, context, next) {
    try { return next(specifier, context) }
    catch (error) {
      if (specifier !== '@deepseek-ai/dsh-tool-fs-search' || error.code !== 'ERR_MODULE_NOT_FOUND') throw error
      return next(specifier, { ...context, parentURL: pathToFileURL(host.resolve(specifier)).href })
    }
  } })
  t.after(async () => { hooks.deregister(); dispose(); await sandboxFiber.dispose(); await subprocessFiber.dispose(); await rm(root, { recursive: true, force: true }) })
  const agent = { id: 'agent', session: { id: 'session' } }
  const exec = { agent, signal: new AbortController().signal }
  await writeFile(join(root, 'read.txt'), 'one\ntwo\nthree\n')
  const value = await rustRead(ctx, { file_path: 'read.txt', offset: 2, limit: 1 }, exec, () => { throw new Error('unexpected fallback') })
  assert.deepEqual(value, { path: join(root, 'read.txt'), offset: 2, lines: [{ number: 2, text: 'two' }], totalLines: 3 })
  assert.equal(observations.length, 1)
  assert.equal(observations[0][0], 'fs/observed')
  assert.equal(observations[0][2].kind, 'present')
  await assert.rejects(rustRead(ctx, { file_path: 'read.txt', offset: 10 }, exec, () => {}), /out of range/)
  const found = await rustSearch(ctx, 'glob', { pattern: '*.txt' }, exec, () => { throw new Error('unexpected fallback') })
  assert.deepEqual(found.paths, ['read.txt'])
  const matches = await rustSearch(ctx, 'grep', { pattern: 'two', path: 'read.txt' }, exec, () => { throw new Error('unexpected fallback') })
  assert.deepEqual(matches.matches, [{ path: 'read.txt', lineNumber: 2, line: 'two' }])
  const parallel = await Promise.all(Array.from({ length: 8 }, () => rustRead(ctx, { file_path: 'read.txt', limit: 1 }, exec, () => { throw new Error('unexpected fallback') })))
  assert.equal(parallel.length, 8)
  assert.ok(parallel.every(value => value.lines[0].text === 'one'))
  const observed = []
  services.jobs = {
    events: { subscribe(filter) { observed.push(filter); return () => observed.push('disposed') } },
    get(id, owner) { observed.push({ id, owner }); return { status: 'completed' } },
  }
  assert.deepEqual(await rustBash(ctx, {}, exec, async () => ({ kind: 'background', jobId: 'job-1' })), { kind: 'background', jobId: 'job-1' })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(observed, [{ owner: 'agent' }, { id: 'job-1', owner: 'agent' }, 'disposed'])
  let onJobEvent
  services.jobs = {
    events: { subscribe(_filter, listener) { onJobEvent = listener; return () => observed.push('settled-disposed') } },
    get() { return { status: 'running' } },
  }
  await rustBash(ctx, {}, exec, async () => ({ kind: 'promoted', jobId: 'job-2' }))
  onJobEvent({ type: 'settled', job: { id: 'job-2' } })
  assert.equal(observed.at(-1), 'settled-disposed')
})

test('Rust-backed shell retains streaming, cancellation and timeout', { skip: !process.env.DSH_RUST_HOST_DIR }, async t => {
  const { createRequire } = await import('node:module')
  const { pathToFileURL } = await import('node:url')
  const { join } = await import('node:path')
  const host = createRequire(join(process.env.DSH_RUST_HOST_DIR, 'package.json'))
  const load = async name => import(pathToFileURL(host.resolve(name)).href)
  const [{ Context }, { default: LocalSubprocess }, { default: LocalBash }] = await Promise.all([
    load('@deepseek-ai/cordis'), load('@deepseek-ai/dsh-subprocess-local'), load('@deepseek-ai/dsh-bash-local'),
  ])
  const ctx = new Context()
  const subprocessFiber = await ctx.plugin(LocalSubprocess)
  const bashFiber = await ctx.plugin(LocalBash, { cwd: process.cwd(), graceMs: 100 })
  const service = ctx.shell[Symbol.for('cordis.original')] ?? ctx.shell
  const originalExecuteArgv = service.executeArgv
  const dispose = installRustShell(ctx.shell)
  assert.notEqual(service.executeArgv, originalExecuteArgv)
  t.after(async () => { dispose(); await bashFiber.dispose(); await subprocessFiber.dispose() })
  const first = await ctx.shell.execute(ctx.shell.resolve({ command: 'printf before; sleep 1; printf after', onExpiry: 'none' }))
  await new Promise(resolve => setTimeout(resolve, 300))
  assert.match(first.readOutput().delta, /before/)
  assert.equal((await first.result()).stdout.text, 'beforeafter')
  const second = await ctx.shell.execute(ctx.shell.resolve({ command: 'sleep 30', timeoutMs: 250 }))
  assert.equal((await second.result()).timedOut, true)
  const controller = new AbortController()
  const third = await ctx.shell.execute(ctx.shell.resolve({ command: 'sleep 30', signal: controller.signal }))
  controller.abort()
  assert.equal((await third.result()).aborted, true)
  const signalled = await ctx.shell.execute(ctx.shell.resolve({ command: 'kill -TERM $$' }))
  assert.equal((await signalled.result()).signal, 'SIGTERM')
})

test('DSH background jobs retain streaming and timeout promotion with the Rust shell', { skip: !process.env.DSH_RUST_HOST_DIR }, async t => {
  const { createRequire } = await import('node:module')
  const { pathToFileURL } = await import('node:url')
  const { join } = await import('node:path')
  const host = createRequire(join(process.env.DSH_RUST_HOST_DIR, 'package.json'))
  const load = async name => import(pathToFileURL(host.resolve(name)).href)
  const [{ Context }, { default: LocalSubprocess }, { default: LocalBash }, { default: SystemPrompt }, { default: Tools }, { default: Jobs }, BashTool] = await Promise.all([
    load('@deepseek-ai/cordis'), load('@deepseek-ai/dsh-subprocess-local'), load('@deepseek-ai/dsh-bash-local'),
    load('@deepseek-ai/dsh-system-prompt'), load('@deepseek-ai/dsh-tools'), load('@deepseek-ai/dsh-jobs-local'), load('@deepseek-ai/dsh-tool-bash'),
  ])
  const ctx = new Context()
  const fibers = []
  for (const [plugin, config] of [[SystemPrompt], [Tools], [LocalSubprocess], [LocalBash, { cwd: process.cwd(), graceMs: 100 }], [Jobs, { pumpPollMs: 20 }]]) fibers.push(await ctx.plugin(plugin, config))
  const removeEnv = ctx.provide('shellEnv', { collect: () => ({}) })
  const removeCwd = ctx.provide('workingDirectory', { ensure: async () => process.cwd() })
  const removeController = ctx.jobs.attachController('test')
  const dispose = installRustShell(ctx.shell)
  fibers.push(await ctx.plugin(BashTool))
  t.after(async () => { dispose(); removeController(); removeEnv(); removeCwd(); for (const fiber of fibers.reverse()) await fiber.dispose() })
  const tool = ctx.tools.get('bash')
  const exec = { signal: new AbortController().signal, callId: 'call', rootCallId: 'call' }
  const background = await tool.execute({ description: 'Run background test command', command: 'printf ready; sleep 0.2; printf done', run_in_background: true }, exec)
  assert.equal(background.kind, 'background')
  assert.equal((await ctx.jobs.wait(background.jobId, 5000)).status, 'completed')
  assert.match(ctx.jobs.read(background.jobId).chunks.map(chunk => chunk.text).join(''), /readydone/)
  const promoted = await tool.execute({ description: 'Run command with timeout', command: 'sleep 0.5; printf finished', timeoutMs: 80 }, exec)
  assert.equal(promoted.kind, 'promoted')
  assert.equal((await ctx.jobs.wait(promoted.jobId, 5000)).status, 'completed')
  assert.match(ctx.jobs.read(promoted.jobId).chunks.map(chunk => chunk.text).join(''), /finished/)
})

test('Rust shell preserves read-only sandbox enforcement', { skip: !process.env.DSH_RUST_HOST_DIR }, async t => {
  const { createRequire } = await import('node:module')
  const { pathToFileURL } = await import('node:url')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const { mkdtemp, readFile, rm } = await import('node:fs/promises')
  const host = createRequire(join(process.env.DSH_RUST_HOST_DIR, 'package.json'))
  const load = async name => import(pathToFileURL(host.resolve(name)).href)
  const [{ Context }, { default: LocalSubprocess }, { default: LocalSandbox }, { default: SandboxBash }] = await Promise.all([
    load('@deepseek-ai/cordis'), load('@deepseek-ai/dsh-subprocess-local'), load('@deepseek-ai/dsh-sandbox-local'), load('@deepseek-ai/dsh-bash-sandbox'),
  ])
  const root = await mkdtemp(join(tmpdir(), 'rust-shell-sandbox-'))
  const ctx = new Context()
  const subprocessFiber = await ctx.plugin(LocalSubprocess)
  const sandboxFiber = await ctx.plugin(LocalSandbox)
  const policy = { mode: 'read-only', workspaceRoot: root }
  const removePolicy = ctx.provide('sandboxPolicy', { defaultMode: 'read-only', resolve: () => policy })
  const bashFiber = await ctx.plugin(SandboxBash, { cwd: root, graceMs: 100 })
  const service = ctx.shell[Symbol.for('cordis.original')] ?? ctx.shell
  const originalConfine = service.confine
  const dispose = installRustShell(ctx.shell, ctx.sandbox)
  assert.notEqual(service.confine, originalConfine)
  t.after(async () => { dispose(); await bashFiber.dispose(); removePolicy(); await sandboxFiber.dispose(); await subprocessFiber.dispose(); await rm(root, { recursive: true, force: true }) })
  const run = await ctx.shell.execute(ctx.shell.resolve({ command: 'printf forbidden > denied', sandboxPolicy: policy }))
  const result = await run.result()
  assert.notEqual(result.exitCode, 0)
  await assert.rejects(readFile(join(root, 'denied')))
})
