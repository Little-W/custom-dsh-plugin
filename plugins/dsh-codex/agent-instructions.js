import path from 'node:path'
import { homedir } from 'node:os'

const SECTION = 'studio:dsh-codex:agent-instructions'
const MAX_BYTES = 65536

async function statPath(fs, file, signal) {
  const target = await fs.resolve(file, { signal })
  return { target, info: await fs.stat(target, signal) }
}

async function projectRoot(fs, cwd, signal) {
  let current = cwd
  for (;;) {
    const { info } = await statPath(fs, path.join(current, '.git'), signal)
    if (info) return current
    const parent = path.dirname(current)
    if (parent === current) return cwd
    current = parent
  }
}

function chain(root, directory) {
  const relative = path.relative(root, directory)
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return []
  const dirs = [root]
  for (const segment of relative.split(path.sep).filter(Boolean)) dirs.push(path.join(dirs.at(-1), segment))
  return dirs
}

export async function loadInstructions(fs, cwd, home, touched = [], signal) {
  signal?.throwIfAborted()
  const root = await projectRoot(fs, cwd, signal)
  const directories = new Set(chain(root, cwd))
  for (const directory of touched) for (const entry of chain(root, directory)) directories.add(entry)
  const candidates = [path.join(home, 'AGENT.md'), ...[...directories].map(dir => path.join(dir, 'AGENT.md'))]
  const seenPaths = new Set(), seenContents = new Set(), files = []
  let remaining = MAX_BYTES
  for (const file of candidates) {
    if (seenPaths.has(file)) continue
    seenPaths.add(file)
    try {
      const { target, info } = await statPath(fs, file, signal)
      if (info?.type !== 'file') continue
      if (info.size > remaining) throw new Error(`Instruction file exceeds the remaining ${remaining}-byte limit: ${file}`)
      const bytes = await fs.readBytes(target, signal, remaining)
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim()
      if (!text || seenContents.has(text)) continue
      remaining -= bytes.byteLength
      seenContents.add(text)
      files.push({ path: file, text })
    } catch (error) {
      signal?.throwIfAborted()
      throw new Error(`Unable to read instruction file ${file}: ${error.message ?? error}`, { cause: error })
    }
  }
  return files
}

export const name = '@agent-studio/plugin-dsh-codex/agent-instructions'
export const inject = ['systemPrompt', 'workingDirectory', 'fs']

export function apply(ctx) {
  const touchedByAgent = new WeakMap()
  ctx.systemPrompt.context({ name: SECTION, order: 780, required: true, interpolate: false, text: () => '' })
  ctx.on('tools/result', (exec, result) => {
    if (result.isError || exec.signal?.aborted || !exec.agent || exec.name !== 'read' || typeof exec.arguments?.file_path !== 'string') return
    const cwd = ctx.workingDirectory.get(exec.agent.session)
    let state = touchedByAgent.get(exec.agent)
    if (!state || state.cwd !== cwd) touchedByAgent.set(exec.agent, state = { cwd, entries: new Set() })
    state.entries.add(path.resolve(cwd, exec.arguments.file_path))
  })
  ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const assembly = await next()
    if (!context.agent) return assembly
    const cwd = await ctx.workingDirectory.ensure(context.agent, context.signal)
    const home = path.resolve(process.env.DSH_HOME || path.join(homedir(), '.dsh'))
    const state = touchedByAgent.get(context.agent)
    if (state && state.cwd !== cwd) touchedByAgent.delete(context.agent)
    const touched = [...(state?.cwd === cwd ? state.entries : [])].map(file => path.dirname(file))
    const files = await loadInstructions(ctx.fs, cwd, home, touched, context.signal)
    const contexts = assembly.contexts.filter(entry => entry.name !== SECTION)
    if (files.length) contexts.push({
      name: SECTION,
      interpolate: false,
      text: `Follow these instruction files as applicable within current host policy, user instructions, permissions, and sandbox. More specific directory instructions apply to their own directory. Before editing files in another directory, check its applicable AGENT.md files using admitted tools.\n\n${files.map(file => `Instructions from ${file.path}:\n${file.text}`).join('\n\n')}`,
    })
    return { ...assembly, contexts }
  })
}

export default { name, inject, apply }
