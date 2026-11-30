import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

const nativeID = /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/

/** Persist the mapping, rather than leaking DSH identifiers into native affinity headers. */
export function createNativeSessionStore(file, createID) {
  let loaded, writing = Promise.resolve()
  return async sessionID => {
    if (!sessionID) return createID()
    loaded ??= readFile(file, 'utf8').then(text => {
      const saved = JSON.parse(text)
      if (saved.version !== 1 || !saved.sessions || typeof saved.sessions !== 'object' || Array.isArray(saved.sessions) || Object.values(saved.sessions).some(id => !nativeID.test(id))) {
        throw new Error('OPENCODE_SESSION_MAP_INVALID: native session mapping is invalid')
      }
      return saved.sessions
    }, error => {
      if (error.code !== 'ENOENT') throw error
      return {}
    })
    const key = createHash('sha256').update(sessionID).digest('hex')
    const next = writing.then(async () => {
      const sessions = await loaded
      if (sessions[key]) return sessions[key]
      const id = createID()
      if (!nativeID.test(id)) throw new Error('OpenCode SessionID.create() returned an invalid session ID')
      const updated = { ...sessions, [key]: id }
      await mkdir(dirname(file), { recursive: true, mode: 0o700 })
      const temporary = `${file}.${randomUUID()}.tmp`
      try {
        await writeFile(temporary, JSON.stringify({ version: 1, sessions: updated }), { mode: 0o600 })
        await rename(temporary, file)
      } finally {
        await rm(temporary, { force: true })
      }
      Object.assign(sessions, updated)
      return id
    })
    writing = next.catch(() => {})
    return next
  }
}

export function dshSystemInstructions(options) {
  return [options.system, ...(options.messages ?? [])
    .filter(message => message.role === 'system' || message.role === 'developer')
    .map(message => message.content.filter(part => part.type === 'text').map(part => part.text).join('\n'))]
    .filter(Boolean).join('\n\n')
}

/** The native preparation pipeline never executes the DSH tools it advertises. */
export function dshExecutionBoundary(tools) {
  return `# DSH execution contract
This OpenCode model request is embedded in DSH. DSH owns tool execution, approvals, permission modes, sandboxing and workflow state.
Only the tools declared in this request are callable: ${JSON.stringify(tools.map(tool => tool.name))}.
Use each tool's declared schema. Do not assume native OpenCode tools, Code Mode execute, shell, edit or write exist unless declared.
Return tool calls to DSH; never bypass its executor or execute tools through the model transport.
The DSH instructions below define the active task, role and environment and take precedence over generic harness guidance.`
}

export function dshGenerationOptions(options, selected) {
  return {
    ...(selected.capabilities.temperature && options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.maxTokens ? { maxTokens: selected.limit.output > 0 ? Math.min(options.maxTokens, selected.limit.output) : options.maxTokens } : {}),
    ...(options.stop?.length ? { stop: options.stop } : {}),
  }
}
