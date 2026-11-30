import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import * as instructions from './agent-instructions.js'

const entry = process.env.DSH_WORKFLOW_TEST_ENTRY
if (entry) {
  const resources = entry.slice(0, entry.indexOf('/app.asar/'))
  const { registerHostModuleFallback } = await import(pathToFileURL(resources + '/host-module-fallback.mjs').href)
  registerHostModuleFallback(entry)
}

test('Desktop prompt assembly retains instruction context in restricted modes', { skip: !entry }, async t => {
  const require = createRequire(entry)
  const [{ Context }, { default: SystemPrompt }] = await Promise.all(['@deepseek-ai/cordis', '@deepseek-ai/dsh-system-prompt'].map(name => import(pathToFileURL(require.resolve(name)).href)))
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-instructions-native-'))
  const home = path.join(root, 'home'), project = path.join(root, 'project')
  await mkdir(home); await mkdir(path.join(project, '.git'), { recursive: true })
  await writeFile(path.join(home, 'AGENT.md'), 'Global native instruction')
  await writeFile(path.join(project, 'AGENT.md'), 'Project native instruction')
  const oldHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const ctx = new Context()
  const removeFs = ctx.provide('fs', {
    async resolve(file) { return { displayPath: file } },
    async stat(target) { try { const info = await stat(target.displayPath); return { type: info.isDirectory() ? 'directory' : 'file', size: info.size } } catch (error) { if (error.code === 'ENOENT') return undefined; throw error } },
    async readBytes(target, signal) { return readFile(target.displayPath, { signal }) },
  })
  const removeWorking = ctx.provide('workingDirectory', { async ensure() { return project }, get() { return project } })
  const system = await ctx.plugin(SystemPrompt)
  const plugin = await ctx.plugin(instructions)
  t.after(async () => {
    await plugin.dispose(); await system.dispose(); removeWorking(); removeFs()
    if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome
    await rm(root, { recursive: true, force: true })
  })
  const agent = { session: {} }
  let assembly = await ctx.systemPrompt.assemble({ agent })
  assert.match(assembly.contexts.find(x => x.name === 'studio:dsh-codex:agent-instructions').text, /Global native instruction[\s\S]*Project native instruction/)
  const removeComplete = ctx.systemPrompt.section({ name: 'complete-test', order: 100, text: 'Restricted role', complete: true })
  assembly = await ctx.systemPrompt.assemble({ agent })
  assert.equal(assembly.sections[0].text, 'Restricted role')
  assert.match(assembly.contexts.find(x => x.name === 'studio:dsh-codex:agent-instructions').text, /Project native instruction/)
  removeComplete()
})
