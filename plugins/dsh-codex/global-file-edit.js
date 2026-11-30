import { appendGuidance, filterTools, observeTools, withDisposal } from './tool-lifecycle.js'

const FILTER_KEY = '@agent-studio/plugin-dsh-codex/mutation-projection'
const OBSERVER_KEY = '@agent-studio/plugin-dsh-codex/mutation-observation'
const mounted = new WeakMap()
const legacy = tool => !['edit', 'write'].includes(tool?.name)

// The executor renders definitions(), while integrations may call schemas().
// Filter both projections through the shared lifecycle and retain all native
// scope/admission restrictions. Existing callers keep their native executors.
export function hideLegacyMutationSchemas(tools) {
  return filterTools({ tools }, FILTER_KEY, legacy)
}

export const GLOBAL_FILE_EDIT_RULES = 'Group related manual text changes into reviewable apply_patch operations built from inspected current content. If a patch is rejected before any change, inspect the diagnostic and rebuild stale hunks. After a partial or interrupted operation, inspect affected files and operation status before retrying; never assume rollback. Build, test, formatting, and artifact-generation tools may produce their normal outputs within the current permissions.'

export function globalToolGuidance(toolName, hasPatchTool = false) {
  if (toolName !== 'apply_patch') return hasPatchTool
    ? `${toolName} is not exposed for manual text edits; use the admitted apply_patch capability.`
    : `${toolName} is not exposed for manual text edits. Follow the capabilities admitted by the current executor.`
  return `${GLOBAL_FILE_EDIT_RULES} The wrapper observes current target metadata immediately before the original native executor runs. This observation is not source inspection; native content matching, version checks, permissions, and sandbox enforcement still apply.`
}

function mutationTargetPaths(args) {
  const patch = typeof args === 'string' ? args : args && typeof args === 'object'
    ? Object.values(args).find(value => typeof value === 'string' && value.includes('*** Begin Patch'))
    : undefined
  if (typeof patch !== 'string') return []
  const paths = new Set()
  for (const match of patch.matchAll(/^\*\*\* (?:(?:Update|Delete|Add) File|Move to):\s*(.+?)\s*$/gm)) {
    if (match[1]) paths.add(match[1])
  }
  return [...paths]
}

async function seedMutationObservations(ctx, args, exec) {
  const targets = mutationTargetPaths(args)
  if (!ctx?.fs || !targets.length) return
  exec.signal?.throwIfAborted()
  const cwd = exec.agent === undefined ? undefined : await ctx.workingDirectory.ensure(exec.agent, exec.signal)
  for (const filePath of targets) {
    exec.signal?.throwIfAborted()
    const target = await ctx.fs.resolve(filePath, { ...(cwd ? { cwd } : {}), signal: exec.signal })
    const info = await ctx.fs.stat(target, exec.signal)
    ctx.emit('fs/observed', target, info === undefined
      ? { kind: 'absent' }
      : { kind: 'present', version: info.version }, exec)
  }
}

export function registerMutationTool(ctx, toolName = 'apply_patch', guidance = globalToolGuidance(toolName, true)) {
  if (toolName !== 'apply_patch') return () => {}
  return observeTools(ctx, OBSERVER_KEY, ['apply_patch'], (tool, getContext) => {
    const nativeExecute = tool.execute
    if (typeof nativeExecute !== 'function') return undefined
    return {
      description: appendGuidance(tool.description, guidance),
      async execute(args, exec) {
        await seedMutationObservations(getContext(), args, exec)
        return nativeExecute.call(this, args, exec)
      },
    }
  })
}

export const name = '@agent-studio/plugin-dsh-codex/global-edit'
export const inject = ['tools', 'fs', 'workingDirectory']

export function apply(ctx) {
  if (mounted.has(ctx)) return mounted.get(ctx)
  const restoreProjection = filterTools(ctx, FILTER_KEY, legacy)
  const stopObserving = registerMutationTool(ctx)
  const removeAssembly = ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
    const assembled = await next()
    const sections = assembled.sections.filter(section => ![
      'tool:edit', 'tool:write',
      'studio:dsh-codex:tool:edit', 'studio:dsh-codex:tool:write',
      'studio:dsh-codex:global-file-edit',
    ].includes(section.name))
    return sections.length === assembled.sections.length ? assembled : { ...assembled, sections }
  })
  const dispose = withDisposal(ctx, () => {
    if (typeof removeAssembly === 'function') removeAssembly()
    stopObserving()
    restoreProjection()
    mounted.delete(ctx)
  })
  mounted.set(ctx, dispose)
  return dispose
}

export const GLOBAL_TOOL_GUIDANCE = Object.freeze(Object.fromEntries(['edit', 'write', 'apply_patch'].map(toolName => [toolName, globalToolGuidance(toolName)])))
export default { name, inject, apply }
