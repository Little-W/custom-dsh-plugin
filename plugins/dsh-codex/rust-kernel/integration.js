import { accessSync, constants } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { execFileSync } from 'node:child_process'
import { binaryPath, KernelManager } from './lib/kernel.js'

const shellOwners = new WeakMap()
const runtimes = new WeakMap()

function available(ctx, key) {
  try { return ctx.get?.(key) } catch { return undefined }
}

function kernelAvailable() {
  if (process.platform !== 'linux' || process.arch !== 'x64') return false
  try {
    accessSync(binaryPath, constants.X_OK)
    return execFileSync(binaryPath, ['version'], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() === 'dsh-codex-rust-kernel 1'
  } catch { return false }
}

export function installRustShell(shell, sandbox) {
  const target = shell?.[Symbol.for('cordis.original')] ?? shell
  sandbox = sandbox?.[Symbol.for('cordis.original')] ?? sandbox
  if (!target || !['LocalBashExecutor', 'SandboxBashExecutor'].includes(target.constructor?.name) || typeof target.executeArgv !== 'function') return () => {}
  let state = shellOwners.get(target)
  if (state) { state.owners++; return shellDisposer(target, state) }
  const originalExecute = target.executeArgv
  const originalConfine = target.confine
  const executeDescriptor = Object.getOwnPropertyDescriptor(target, 'executeArgv')
  const confineDescriptor = Object.getOwnPropertyDescriptor(target, 'confine')
  const execute = function (spec, argv, onStarted) {
    if (Array.isArray(argv) && argv.length === 3 && argv[0] === 'bash' && argv[1] === '-c') argv = [binaryPath, 'shell', argv[2]]
    return originalExecute.call(this, spec, argv, onStarted)
  }
  const confine = typeof originalConfine !== 'function' ? undefined : function (command, policy, signal) {
    return sandbox.confine([binaryPath, 'shell', command], policy, signal)
  }
  target.executeArgv = execute
  if (confine) target.confine = confine
  state = { owners: 1, originalExecute, originalConfine, executeDescriptor, confineDescriptor, execute, confine }
  shellOwners.set(target, state)
  return shellDisposer(target, state)
}

function shellDisposer(target, state) {
  let released = false
  return () => { if (!released) { released = true; releaseShell(target, state) } }
}

function releaseShell(target, state) {
  if (--state.owners) return
  if (target.executeArgv === state.execute) {
    if (state.executeDescriptor) Object.defineProperty(target, 'executeArgv', state.executeDescriptor)
    else delete target.executeArgv
  }
  if (state.confine && target.confine === state.confine) {
    if (state.confineDescriptor) Object.defineProperty(target, 'confine', state.confineDescriptor)
    else delete target.confine
  }
  shellOwners.delete(target)
}

class Runtime {
  constructor(ctx) {
    this.ctx = ctx
    this.subprocess = available(ctx, 'subprocess')
    this.sandbox = available(ctx, 'sandbox')
    this.policy = available(ctx, 'sandboxPolicy')
    this.manager = new KernelManager({ subprocess: this.subprocess })
    this.active = 0
  }
  dispose() { this.manager.dispose() }
  async begin(exec) {
    const session = exec.agent?.session?.id
    const agent = exec.agent?.id
    if (!session || !agent) throw new Error('An active DSH session and agent are required')
    if (this.active >= 32) throw new Error('Rust tool concurrency limit reached')
    const operation = randomUUID()
    const signal = AbortSignal.any([exec.signal, AbortSignal.timeout(30000)])
    let admitted = false
    this.active++
    try {
      await this.manager.call('agent.attach', { session, agent })
      for (;;) {
        signal.throwIfAborted()
        try { await this.manager.call('tool.begin', { session, agent, operation }); admitted = true; break }
        catch (error) {
          if (error?.message !== 'tool concurrency limit reached') throw error
          await delay(50, undefined, { signal })
        }
      }
    } catch (error) { this.active--; throw error }
    let released = false
    return async () => {
      if (released) return
      released = true
      this.active--
      if (admitted) await this.manager.call('tool.end', { session, agent, operation }).catch(() => {})
    }
  }
  async worker(request, exec, cwd, confine = true) {
    const session = exec.agent?.session
    const sessionId = session?.id
    const agentId = exec.agent?.id
    if (!sessionId || !agentId) throw new Error('An active DSH session and agent are required')
    if (this.active >= 32) throw new Error('Rust tool concurrency limit reached')
    const operation = randomUUID()
    const signal = AbortSignal.any([exec.signal, AbortSignal.timeout(30000)])
    let admitted = false
    this.active++
    try {
      await this.manager.call('agent.attach', { session: sessionId, agent: agentId })
      for (;;) {
        signal.throwIfAborted()
        try { await this.manager.call('tool.begin', { session: sessionId, agent: agentId, operation }); admitted = true; break }
        catch (error) {
          if (error?.message !== 'tool concurrency limit reached') throw error
          await delay(50, undefined, { signal })
        }
      }
      const argv = [binaryPath, 'worker']
      const policy = this.policy.resolve({ session })
      if (!policy || typeof policy.workspaceRoot !== 'string') throw new Error('Session sandbox policy is unavailable')
      const plan = !confine || policy.mode === 'danger-full-access' ? { argv } : await this.sandbox.confine(argv, policy, signal)
      const payload = JSON.stringify({ ...request, cwd })
      if (Buffer.byteLength(payload) > 131072) throw new Error('Rust tool request is too large')
      const child = this.subprocess.spawn({ argv: plan.argv, cwd, signal, graceMs: 1000, stdio: { stdin: { data: payload }, stdout: { maxBytes: 32000000 }, stderr: { maxBytes: 4096 } } })
      const outcome = await child.done
      signal.throwIfAborted()
      const data = child.collected.stdout?.readFrom(0)
      if (outcome.exitCode !== 0 || !data || data.lossy) throw new Error('Rust tool process failed')
      let response
      try { response = JSON.parse(data.text) } catch { throw new Error('Rust tool returned invalid output') }
      if (!response.ok) throw new Error(String(response.error || 'Rust tool failed'))
      return response.value
    } finally {
      this.active--
      if (admitted) await this.manager.call('tool.end', { session: sessionId, agent: agentId, operation }).catch(() => {})
    }
  }
}

export async function rustBash(ctx, args, exec, original) {
  const runtime = runtimes.get(ctx)
  if (!runtime || !exec.agent) return original()
  const release = await runtime.begin(exec)
  let deferred = false
  try {
    const value = await original()
    if ((value?.kind === 'background' || value?.kind === 'promoted') && typeof value.jobId === 'string') {
      const jobs = available(ctx, 'jobs')
      if (jobs) {
        let unsubscribe
        const finish = () => { unsubscribe?.(); void release() }
        try {
          unsubscribe = jobs.events.subscribe({ owner: exec.agent.id }, event => {
            if ((event.type === 'settled' || event.type === 'removed') && event.job.id === value.jobId) finish()
          })
          const current = jobs.get(value.jobId, exec.agent.id)
          deferred = true
          if (current.status !== 'running' && current.status !== 'stopping') finish()
        } catch { unsubscribe?.() }
      }
    }
    return value
  } finally { if (!deferred) await release() }
}

export function installRustKernel(ctx) {
  if (typeof ctx.inject !== 'function') return () => {}
  if (!kernelAvailable()) {
    if (process.platform === 'linux' && process.arch === 'x64') ctx.logger?.warn?.('Rust kernel is unavailable; DSH tools remain active')
    return () => {}
  }
  return ctx.inject(['shell', 'sandbox', 'sandboxPolicy', 'subprocess'], scope => {
    const runtime = new Runtime(scope)
    runtimes.set(ctx, runtime)
    const updateAgent = (method, agent) => {
      const session = agent?.session?.id
      const id = agent?.id
      if (typeof session === 'string' && typeof id === 'string') {
        void runtime.manager.call(method, { session, agent: id }).catch(error => scope.logger?.warn?.('Rust kernel agent update failed: %s', String(error)))
      }
    }
    scope.on?.('agent/created', ({ agent }) => updateAgent('agent.attach', agent))
    scope.on?.('agent/disposed', ({ agent }) => updateAgent('agent.detach', agent))
    scope.on?.('session/disposed', session => {
      if (typeof session?.id === 'string') void runtime.manager.call('session.close', { session: session.id }).catch(() => {})
    })
    for (const agent of available(scope, 'agents')?.list?.() ?? []) updateAgent('agent.attach', agent)
    scope.inject?.(['connection'], connectionScope => connectionScope.connection.fetch.register({
      path: '/api/dsh-rust-kernel/status', methods: ['GET'], requestBody: 'buffered',
      async fetch() {
        try { return Response.json({ version: 1, ...(await runtime.manager.call('stats')) }, { headers: { 'cache-control': 'no-store' } }) }
        catch { return new Response('Rust kernel unavailable', { status: 503 }) }
      },
    }))
    const removeShell = installRustShell(scope.shell, scope.sandbox)
    scope.effect(() => () => { removeShell(); runtime.dispose(); if (runtimes.get(ctx) === runtime) runtimes.delete(ctx) })
  })
}

export async function rustRead(ctx, args, exec, original) {
  const runtime = runtimes.get(ctx)
  if (!runtime || !exec.agent || typeof args?.file_path !== 'string') return original()
  if (Object.keys(args).some(key => !['file_path', 'offset', 'limit'].includes(key))) return original()
  if ((args.offset !== undefined && typeof args.offset !== 'number') || (args.limit !== undefined && typeof args.limit !== 'number')) return original()
  if (!args.file_path.trim()) throw new Error('file_path must be a non-empty string')
  const offset = args.offset ?? 1
  const limit = args.limit ?? 2000
  if (!Number.isSafeInteger(offset) || offset < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 2000) return original()
  const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
  const target = await ctx.fs.resolve(args.file_path, { cwd, signal: exec.signal })
  const info = await ctx.fs.stat(target, exec.signal)
  if (!info || info.type !== 'file') return original()
  const path = ctx.fs.processPath(target)
  let value
  try { value = await runtime.worker({ method: 'read_window', path, offset, limit }, exec, cwd) }
  catch (error) {
    const match = String(error?.message).match(/^offset (\d+) is out of range \((\d+) lines\)$/)
    if (match) throw new Error(`offset ${match[1]} is out of range for "${target.displayPath}" (${match[2]} lines)`)
    throw error
  }
  const after = await ctx.fs.stat(target, exec.signal)
  if (!after || JSON.stringify(after.version) !== JSON.stringify(info.version)) throw new Error(`file changed during read: ${target.displayPath}`)
  ctx.emit('fs/observed', target, { kind: 'present', version: info.version }, exec)
  return { path, offset, lines: value.lines, totalLines: value.totalLines }
}

export async function rustSearch(ctx, name, args, exec, original) {
  const runtime = runtimes.get(ctx)
  if (!runtime || !exec.agent) return original()
  const allowed = name === 'glob' ? ['pattern', 'path'] : ['pattern', 'path', 'include']
  if (!args || typeof args !== 'object' || Array.isArray(args) || typeof args.pattern !== 'string' || Object.keys(args).some(key => !allowed.includes(key)) || (args.path !== undefined && typeof args.path !== 'string') || (args.include !== undefined && typeof args.include !== 'string')) return original()
  let search
  try { search = await import('@deepseek-ai/dsh-tool-fs-search') } catch { return original() }
  const input = name === 'glob' ? search.parseGlobArgs(args) : search.parseGrepArgs(args)
  const argv = name === 'glob' ? search.buildGlobCommand(input) : search.buildGrepCommand(input)
  const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
  const rg = await runtime.subprocess.resolveExecutable(await search.resolveRgPath(), undefined, exec.signal)
  let value
  try { value = await runtime.worker({ method: `search_${name}`, rg, args: argv }, exec, cwd, false) }
  catch (error) {
    if (!exec.signal.aborted && String(error?.message).startsWith('search failed:')) return original()
    throw error
  }
  if (name === 'glob') return { root: input.path === undefined ? '.' : search.toWorkdirRelative(input.path, cwd), paths: value.results.map(path => search.toWorkdirRelative(path, cwd)) }
  return { matches: value.results.map(match => ({ ...match, path: search.toWorkdirRelative(match.path, cwd) })) }
}
