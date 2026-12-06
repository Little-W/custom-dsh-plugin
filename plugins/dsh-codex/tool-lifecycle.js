import { codeToolChanges } from './command-tools.js'

// Decorate existing tools while preserving scoped admission, approval, and execution.
const registries = new WeakMap()

// Cordis returns a distinct traced service proxy for each consuming context.
// Share lifecycle bookkeeping by the underlying service, while every method
// invocation continues to use its original receiver and scope arguments.
export function registryIdentity(tools) {
  return tools[Symbol.for('cordis.original')] ?? tools
}

function replaceValue(object, key, value) {
  const previous = Object.getOwnPropertyDescriptor(object, key)
  if (previous && (!('value' in previous) || (!previous.configurable && !previous.writable))) return undefined
  if (!previous && !Object.isExtensible(object)) return undefined
  Object.defineProperty(object, key, previous
    ? { ...previous, value }
    : { value, writable: true, configurable: true, enumerable: true })
  return () => {
    if (Object.getOwnPropertyDescriptor(object, key)?.value !== value) return
    if (previous) Object.defineProperty(object, key, previous)
    else delete object[key]
  }
}

function replaceWeakValue(object, key, value) {
  const previous = Object.getOwnPropertyDescriptor(object, key)
  if (previous && (!('value' in previous) || (!previous.configurable && !previous.writable))) return undefined
  if (!previous && !Object.isExtensible(object)) return undefined
  Object.defineProperty(object, key, previous ? { ...previous, value } : { value, writable:true, configurable:true, enumerable:true })
  const target = new WeakRef(object), installed = new WeakRef(value)
  return () => {
    const current = target.deref(), expected = installed.deref()
    if (!current || !expected || Object.getOwnPropertyDescriptor(current, key)?.value !== expected) return
    if (previous) Object.defineProperty(current, key, previous)
    else delete current[key]
  }
}

function createRegistry(tools) {
  const state = { observers: new Map(), filters: new Map(), restores: [], active: true, executors: new WeakSet() }
  const visit = tool => {
    if (!state.active || !tool || typeof tool !== 'object') return
    for (const observer of state.observers.values()) observer.visit(tool)
  }
  const visitExecutor = executor => {
    if (!state.active || !executor || typeof executor.requirePtcTransport !== 'function' || state.executors.has(executor)) return
    state.executors.add(executor)
    const original = executor.requirePtcTransport
    let previousTool, facade
    const wrapped = function (...args) {
      const tool = original.apply(this, args)
      if (tool !== previousTool) {
        previousTool = tool
        facade = new Proxy(tool, { get(target, key, receiver) {
          const changes = codeToolChanges(target)
          return changes && Object.hasOwn(changes, key) ? changes[key] : Reflect.get(target, key, receiver)
        } })
      }
      return facade
    }
    const restore = replaceWeakValue(executor, 'requirePtcTransport', wrapped)
    if (restore) state.restores.push(restore)
    if (typeof executor.renderSdk === 'function') {
      const render = executor.renderSdk
      const restoreSdk = replaceWeakValue(executor, 'renderSdk', function (...args) {
        const text = render.apply(this, args)
        return typeof text === 'string'
          ? text.replace(/(`run_code` takes )two required arguments: (`code`, [^\n]*?), and `description`, a short summary of what the program does\./g, '$1$2.')
            .replace(/, description: "Show current directory"(?=\s*\})/g, '')
          : text
      })
      if (restoreSdk) state.restores.push(restoreSdk)
    }
  }
  for (const method of ['setExecutor', 'selectExecutor']) {
    const original = tools[method]
    if (typeof original !== 'function') continue
    const wrapped = function (...args) {
      if (method === 'setExecutor') visitExecutor(args[0])
      const value = original.apply(this, args)
      if (method === 'selectExecutor') visitExecutor(value)
      return value
    }
    const restore = replaceValue(tools, method, wrapped)
    if (restore) state.restores.push(restore)
  }
  for (const method of ['get', 'register', 'executable', 'definitions', 'schemas']) {
    const original = tools[method]
    if (typeof original !== 'function') continue
    const wrapped = method === 'get' || method === 'executable'
      ? function (...args) {
        const tool = original.apply(this, args)
        visit(tool)
        return tool
      }
      : method === 'register' ? function (...args) {
        // Decorate before the native registry copies or freezes a definition.
        // Forward this, arguments, return value, and registration failures intact.
        visit(args[0])
        return original.apply(this, args)
      } : function (...args) {
        let result = original.apply(this, args)
        if (!Array.isArray(result) || !state.active) return result
        if (method === 'definitions') for (const tool of result) visit(tool)
        for (const filter of state.filters.values()) result = result.filter(filter.predicate)
        return result
      }
    const restore = replaceValue(tools, method, wrapped)
    if (restore) state.restores.push(restore)
  }
  registries.set(tools, state)
  return state
}

function releaseRegistry(tools, state) {
  if (state.observers.size || state.filters.size) return
  state.active = false
  for (const restore of state.restores.reverse()) restore()
  registries.delete(tools)
}

/** Narrow both native-executor definitions and public schema projections. */
export function filterTools(ctx, key, predicate) {
  const tools = registryIdentity(ctx.tools)
  const state = registries.get(tools) ?? createRegistry(tools)
  const filter = state.filters.get(key) ?? { predicate, count: 0 }
  filter.count += 1
  state.filters.set(key, filter)
  let released = false
  return () => {
    if (released) return
    released = true
    if (--filter.count === 0) state.filters.delete(key)
    releaseRegistry(tools, state)
  }
}

/**
 * Watch both existing and subsequently registered scoped tools. The decorator
 * receives a context accessor so a surviving mount never captures an unloaded
 * owner's context. Only writable definition properties are modified.
 */
export function observeTools(ctx, key, names, decorate) {
  const tools = registryIdentity(ctx.tools)
  const state = registries.get(tools) ?? createRegistry(tools)
  let observer = state.observers.get(key)
  if (!observer) {
    const owners = new Map()
    const seen = new WeakSet()
    const restores = []
    const accepted = new Set(names)
    const context = () => [...owners.keys()].at(-1)
    observer = {
      owners, restores,
      visit(tool) {
        if (!accepted.has(tool.name) || seen.has(tool)) return
        seen.add(tool)
        const changes = decorate(tool, context)
        if (!changes || !Object.keys(changes).length) return
        const entries = Object.entries(changes)
        const mutable = entries.every(([property]) => {
          const descriptor = Object.getOwnPropertyDescriptor(tool, property)
          return descriptor ? 'value' in descriptor && (descriptor.configurable || descriptor.writable) : Object.isExtensible(tool)
        })
        if (!mutable) {
          context()?.logger?.warn?.(`[dsh-codex] ${tool.name} is immutable; retaining the native tool unchanged`)
          return
        }
        const applied = []
        try {
          for (const [property, value] of entries) {
            const restore = replaceValue(tool, property, value)
            if (!restore) throw new Error(`cannot decorate ${property}`)
            applied.push(restore)
          }
          restores.push(...applied)
        } catch (error) {
          for (const restore of applied.reverse()) restore()
          context()?.logger?.warn?.(`[dsh-codex] could not decorate ${tool.name}: ${String(error)}`)
        }
      },
    }
    state.observers.set(key, observer)
  }
  observer.owners.set(ctx, (observer.owners.get(ctx) ?? 0) + 1)
  for (const name of names) ctx.tools.get(name)
  if (names.includes('run_code') && typeof ctx.tools.selectExecutor === 'function') {
    try { ctx.tools.selectExecutor() } catch (error) { if (error?.name !== 'ToolExecutorUnavailableError') throw error }
  }
  let released = false
  return () => {
    if (released) return
    released = true
    const count = observer.owners.get(ctx) ?? 0
    if (count > 1) observer.owners.set(ctx, count - 1)
    else observer.owners.delete(ctx)
    if (observer.owners.size) return
    for (const restore of observer.restores.reverse()) restore()
    state.observers.delete(key)
    releaseRegistry(tools, state)
  }
}

/** Tie teardown to Cordis and also return it for explicit embedding/tests. */
export function withDisposal(ctx, cleanup) {
  let disposed = false
  let removeListener
  const dispose = () => {
    if (disposed) return
    disposed = true
    if (typeof removeListener === 'function') removeListener()
    cleanup()
  }
  // Cordis owns resources through effects; a generic `dispose` event is not
  // emitted when a real plugin fiber unloads.
  if (typeof ctx.effect === 'function') return ctx.effect(() => dispose, 'dsh-codex tool lifecycle')
  removeListener = ctx.on?.('dispose', dispose)
  return dispose
}

export function appendGuidance(original, supplement) {
  return original?.includes(supplement) ? original : [original, supplement].filter(Boolean).join('\n')
}
