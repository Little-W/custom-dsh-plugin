import { createHash, randomUUID } from 'node:crypto'

/** OpenCode side of the local tool bridge. Unbound sessions keep their own tools. */
export default {
  id: 'dsh-model-bridge',
  async setup(ctx) {
    const bindings = new Map(), groups = new Map()
    // Tool transforms are location-scoped. Hide the private Code Mode namespace
    // from unbound native sessions; DSH's own session rule explicitly allows it.
    const isolation = await ctx.agent.transform(editor => {
      for (const agent of editor.list()) editor.update(agent.id, value => {
        value.permissions.push({ action: 'dsh_bridge_*', resource: '*', effect: 'deny' })
      })
    })
    let mutations = Promise.resolve()
    const exclusive = task => {
      const next = mutations.then(task)
      mutations = next.catch(() => {})
      return next
    }
    const object = { type: 'object', additionalProperties: true }
    const rpc = await ctx.rpc.register({
      id: 'dsh.model.bridge',
      methods: { bind: { input: object, output: object }, unbind: { input: object, output: object }, status: { input: object, output: object } },
      events: {},
    }, {
      async status() { return { version: 1, capabilities: { codeModeTools: true } } },
      async bind(input) {
        return exclusive(async () => {
        const url = new URL(input.baseURL)
        if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password) throw new Error('DSH bridge must use loopback HTTP')
        if (typeof input.sessionID !== 'string' || typeof input.token !== 'string' || input.token.length < 32 || !Array.isArray(input.tools)) throw new Error('Invalid DSH binding')
        const signature = JSON.stringify(input.tools)
        const namespace = 'dsh_bridge_' + createHash('sha256').update(signature).digest('hex').slice(0, 16)
        if (!groups.has(namespace)) {
          const names = new Set()
          for (const tool of input.tools) {
            if (typeof tool.name !== 'string' || names.has(tool.name) || typeof tool.description !== 'string' || tool.parameters?.type !== 'object') throw new Error('Invalid DSH tool schema')
            names.add(tool.name)
          }
          const aliases = []
          const registration = await ctx.tool.transform(editor => {
            editor.namespace({ name: namespace, description: 'DSH tools: every call is executed by DSH under its current approvals and sandbox policy.' })
            const delegate = async (name, args, call) => {
              const binding = bindings.get(call.sessionID)
              if (!binding || binding.namespace !== namespace) throw new Error('DSH session binding is unavailable')
              try {
                const response = await fetch(`${binding.baseURL}/tool`, {
                  method: 'POST', headers: { authorization: `Bearer ${binding.token}`, 'content-type': 'application/json' },
                  body: JSON.stringify({ sessionID: call.sessionID, id: `call_dsh_${randomUUID().replaceAll('-', '')}`, name, input: args }),
                  signal: call.signal,
                })
                if (!response.ok) throw new Error(`DSH tool bridge returned HTTP ${response.status}`)
                const result = await response.json()
                return result
              } catch (error) {
                void ctx.session.interrupt({ sessionID: call.sessionID }).catch(() => {})
                throw error
              }
            }
            for (const tool of input.tools) {
              aliases.push([`${namespace}_${tool.name.replace(/[^a-zA-Z0-9_-]/g, '_')}`, tool.name])
              editor.add({
              name: tool.name, description: tool.description, input: tool.parameters,
              // Large DSH catalogs belong in native Code Mode discovery. Keep
              // editing and permission-rich shell calls directly available.
              options: { namespace, codemode: !['apply_patch', 'bash', 'todo_write'].includes(tool.name), permission: `${namespace}.${tool.name}` },
              async execute(args, call) {
                const result = await delegate(tool.name, args, call)
                if (result.error) throw new Error(result.error)
                return { content: result.content }
              },
              })
            }
            const todo = input.tools.find(tool => tool.name === 'todo_write')
            if (todo) {
              aliases.push([`${namespace}_native_todowrite`, 'todowrite'])
              editor.add({
                name: 'native_todowrite', input: todo.parameters, description: todo.description,
                options: { namespace, codemode: false, permission: `${namespace}.native_todowrite` },
                async execute(args, call) {
                  const result = await delegate('todo_write', args, call)
                  if (result.error) throw new Error(result.error)
                  return { content: result.content }
                },
              })
            }
            for (const [nativeName, dshName] of [['read', 'read'], ['glob', 'glob'], ['grep', 'grep'], ['shell', 'bash']]) {
              const tool = input.tools.find(tool => tool.name === dshName)
              const builtin = editor.get(nativeName)
              if (!tool || !builtin) continue
              const aliasName = `native_${nativeName}`
              aliases.push([`${namespace}_${aliasName}`, nativeName])
              editor.add({
                name: aliasName, input: builtin.input, description: builtin.description,
                options: { namespace, codemode: false, permission: `${namespace}.${aliasName}` },
                async execute(args, call) {
                  // Never silently convert an asynchronous native shell request to a foreground DSH call.
                  if (nativeName === 'shell' && args.background) throw new Error('Use the declared DSH bash schema for background execution')
                  const mapped = nativeName === 'read' ? { file_path: args.path, offset: args.offset, limit: args.limit }
                    : nativeName === 'shell' ? { description: args.description ?? 'Run command', command: args.command, workdir: args.workdir, timeoutMs: args.timeout }
                    : { pattern: args.pattern, path: args.path, ...(args.include ? { include: args.include } : {}) }
                  if (nativeName === 'grep') {
                    if (args.literal) mapped.pattern = mapped.pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
                    if (args.caseSensitive === false) mapped.pattern = `(?i)${mapped.pattern}`
                  }
                  const result = await delegate(dshName, mapped, call)
                  if (result.error) throw new Error(result.error)
                  return { content: result.content }
                },
              })
            }
          })
          groups.set(namespace, { registration, aliases })
        }
        bindings.set(input.sessionID, { baseURL: url.origin, token: input.token, namespace, system: input.system ?? '', generation: input.generation ?? {} })
        return { namespace }
        })
      },
      async unbind(input) {
        return exclusive(async () => {
        const binding = bindings.get(input.sessionID)
        if (binding?.token === input.token) bindings.delete(input.sessionID)
        for (const [namespace, registration] of groups) {
          if ([...bindings.values()].some(value => value.namespace === namespace)) continue
          await registration.registration.dispose()
          groups.delete(namespace)
        }
        return {}
        })
      },
    })
    const filter = await ctx.session.hook('context', event => {
      const binding = bindings.get(event.sessionID)
      const allowed = new Set(['execute'])
      if (binding) for (const [key, nativeName] of groups.get(binding.namespace)?.aliases ?? []) {
        if (!event.tools[key]) continue
        event.tools[nativeName] = event.tools[key]
        delete event.tools[key]
        allowed.add(nativeName)
      }
      for (const name of Object.keys(event.tools)) {
        if (binding ? !allowed.has(name) : [...groups.keys()].some(namespace => name.startsWith(`${namespace}_`))) delete event.tools[name]
      }
      if (binding) {
        event.system.push({ type: 'system', text: `# DSH task and execution boundary\nDSH owns the active task, workflow role, approvals and sandbox. Every exposed file/process tool delegates to DSH; no native file/process tool is allowed. The native session location is transport-only: use the current working directory from DSH instructions; default paths resolve in DSH. Tool schemas in this request are authoritative: read uses path; shell maps to DSH bash. Use bash for DSH-specific permission options. Use todo_write or todowrite to update the DSH task list when available. Other DSH tools named in the instructions below are executable through the native Code Mode catalog: discover them with search inside execute, then use the exact returned path and schema. Do not infer that a DSH tool name is a direct model tool. Native execute is confined; it does not grant file, process or network permissions. Follow the current DSH instructions below, preserving coordinator roles and completed work.\n\n${binding.system}` })
        Object.assign(event.options, binding.generation)
      }
    })
    const retry = await ctx.session.hook('retry', event => {
      // One retry owner: DSH persists retries and resumes its own tool history.
      if (bindings.has(event.sessionID)) event.decision = { retry: false }
    })
    return async () => {
      await isolation.dispose()
      await retry.dispose()
      await filter.dispose()
      await rpc.dispose()
      await Promise.all([...groups.values()].map(group => group.registration.dispose()))
      bindings.clear()
    }
  },
}
