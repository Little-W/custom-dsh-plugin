import z from '@deepseek-ai/schemastery'

export const MODES = ['strict', 'natural', 'docs']
export const DEFAULT_MODE = 'natural'
export const PROJECTION_KEY = 'codexPromptMode'

export function parseMode(input) {
  const text = typeof input === 'string' ? input.trim().toLowerCase() : ''
  return MODES.includes(text) ? text : undefined
}

const stateSchema = {
  parse(value) {
    if (!value || typeof value !== 'object' || !MODES.includes(value.mode)) throw new TypeError('invalid prompt mode state')
    if (value.pending !== null && !MODES.includes(value.pending)) throw new TypeError('invalid pending prompt mode')
    return value
  },
}

const viewSchema = {
  parse(value) {
    if (!value || typeof value !== 'object' || !MODES.includes(value.mode) || typeof value.pending !== 'boolean') throw new TypeError('invalid prompt mode view')
    return value
  },
}

export function foldMode(state, event, defaultMode = DEFAULT_MODE) {
  if (event?.type === 'command/run' && event.data?.name === 'prompt-mode') {
    const mode = parseMode(event.data.args ?? '')
    if (mode === undefined) return state
    return { ...state, pending: mode, commandId: event.data.commandId }
  }
  if (event?.type === 'command/done' && event.data?.commandId === state.commandId) {
    const mode = event.data.kind === 'success' && MODES.includes(state.pending) ? state.pending : state.mode
    return { ...state, mode, pending: null, commandId: null }
  }
  return state
}

export function projectionDefinition(defaultMode = DEFAULT_MODE) {
  const initial = { mode: parseMode(defaultMode) ?? DEFAULT_MODE, pending: null, commandId: null }
  return {
    key: PROJECTION_KEY,
    stateVersion: 1,
    stateSchema,
    init: () => initial,
    apply: (state, event) => foldMode(state, event, initial.mode),
    wire: {
      viewSchema,
      view: state => ({ mode: state.pending ?? state.mode, pending: state.pending !== null }),
    },
  }
}

export function createPromptModeService(defaultMode = DEFAULT_MODE) {
  const sessions = new WeakMap()
  let handle
  const service = {
    attach(nextHandle) { handle = nextHandle },
    modeFor(session) {
      if (session !== undefined && sessions.has(session)) return sessions.get(session)
      if (session !== undefined && handle) return handle.stateOf(session).mode
      return parseMode(defaultMode) ?? DEFAULT_MODE
    },
    select(session, mode) {
      const selected = parseMode(mode)
      if (selected === undefined) throw new TypeError(`unsupported prompt mode: ${String(mode)}`)
      if (session !== undefined) sessions.set(session, selected)
      return selected
    },
  }
  return service
}

export const Config = z.object({
  defaultMode: z.union(MODES).default(DEFAULT_MODE),
})

export const name = '@agent-studio/plugin-dsh-codex/prompt-mode'
export const inject = ['sessionProjections', 'commands']

export function apply(ctx, config = {}) {
  const defaultMode = parseMode(config.defaultMode) ?? DEFAULT_MODE
  const service = createPromptModeService(defaultMode)
  ctx.provide('studioPromptMode', service)
  const ready = Promise.resolve(ctx.sessionProjections.register(projectionDefinition(defaultMode)))
  ready.then(handle => service.attach(handle), error => ctx.logger?.error?.('dsh-codex: prompt mode projection failed: %o', error))
  ctx.commands.register({
    definitionId: '@agent-studio/plugin-dsh-codex/prompt-mode',
    name: 'prompt-mode',
    description: 'Switch between strict, natural, and document prompt styles',
    input: { hint: '[strict|natural|docs]' },
    handler: ({ agent, rawInput }) => {
      const requested = parseMode(rawInput)
      if (requested === undefined) {
        if (String(rawInput ?? '').trim() !== '') return { kind: 'error', text: `Usage: /prompt-mode [${MODES.join('|')}]` }
        const current = service.modeFor(agent?.session)
        return { kind: 'success', text: `Current prompt mode: ${current}` }
      }
      service.select(agent?.session, requested)
      return { kind: 'success', text: `Prompt mode set to ${requested}.` }
    },
  })
}

export default { name, inject, Config, apply }
