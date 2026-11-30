import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { apply, loadInstructions } from './agent-instructions.js'

const fs = {
  async resolve(file) { return { displayPath: file } },
  async stat(target) {
    try { const s = await stat(target.displayPath); return { type: s.isDirectory() ? 'directory' : 'file', size: s.size } }
    catch (error) { if (error.code === 'ENOENT') return undefined; throw error }
  },
  async readBytes(target, signal, maxBytes) {
    const bytes = await readFile(target.displayPath, { signal })
    if (bytes.length > maxBytes) throw new Error('file too large')
    return bytes
  },
}

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-instructions-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const home = path.join(root, 'home'), project = path.join(root, 'project'), child = path.join(project, 'src', 'nested')
  await Promise.all([mkdir(path.join(home, '.git'), { recursive: true }), mkdir(path.join(project, '.git'), { recursive: true }), mkdir(child, { recursive: true })])
  return { root, home, project, child }
}

test('loads global and project AGENT.md files in directory order and updates them', async t => {
  const { home, project, child } = await fixture(t)
  await writeFile(path.join(home, 'AGENT.md'), 'global instructions')
  await writeFile(path.join(project, 'AGENT.md'), 'project instructions')
  await writeFile(path.join(project, 'src', 'AGENT.md'), 'source instructions')
  await writeFile(path.join(child, 'AGENT.md'), 'nested instructions')
  const load = () => loadInstructions(fs, path.join(project, 'src'), home, [child])
  assert.deepEqual((await load()).map(file => file.text), ['global instructions', 'project instructions', 'source instructions', 'nested instructions'])
  await writeFile(path.join(home, 'AGENT.md'), 'updated instructions')
  await rm(path.join(child, 'AGENT.md'))
  assert.deepEqual((await load()).map(file => file.text), ['updated instructions', 'project instructions', 'source instructions'])
  assert.deepEqual(await loadInstructions(fs, home, home, [project]), [{ path: path.join(home, 'AGENT.md'), text: 'updated instructions' }])
})

test('assembles independent scoped context and discovers instructions after reading a child file', async t => {
  const { home, project, child } = await fixture(t)
  await writeFile(path.join(home, 'AGENT.md'), 'global policy')
  await writeFile(path.join(project, 'AGENT.md'), 'project policy')
  await writeFile(path.join(child, 'AGENT.md'), 'nested policy')
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  t.after(() => { if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous })
  const handlers = new Map(), cwdBySession = new Map()
  const ctx = { fs, systemPrompt: { context() {} }, workingDirectory: { get: session => cwdBySession.get(session), ensure: async agent => cwdBySession.get(agent.session) }, on(event, fn) { handlers.set(event, fn) } }
  apply(ctx)
  const first = { session: {} }, second = { session: {} }
  cwdBySession.set(first.session, project); cwdBySession.set(second.session, home)
  const assemble = agent => handlers.get('system-prompt/assemble')({}, { agent }, async () => ({ sections: [{ name: 'host-policy', text: 'host' }], contexts: [] }))
  let result = await assemble(first)
  assert.match(result.contexts.at(-1).text, /global policy[\s\S]*project policy/)
  assert.doesNotMatch(result.contexts.at(-1).text, /nested policy/)
  handlers.get('tools/result')({ name: 'read', agent: first, arguments: { file_path: 'src/nested/source.js' } }, { isError: false })
  result = await assemble(first)
  assert.match(result.contexts.at(-1).text, /nested policy/)
  assert.doesNotMatch((await assemble(second)).contexts.at(-1).text, /project policy|nested policy/)
  cwdBySession.set(first.session, home)
  assert.doesNotMatch((await assemble(first)).contexts.at(-1).text, /project policy|nested policy/)
})

test('reports unreadable and oversized instruction files and honors cancellation', async t => {
  const { home, project } = await fixture(t)
  await writeFile(path.join(home, 'AGENT.md'), 'x'.repeat(65537))
  await assert.rejects(loadInstructions(fs, project, home), /exceeds.*limit/)
  const controller = new AbortController(); controller.abort(new Error('cancelled'))
  await assert.rejects(loadInstructions(fs, project, home, [], controller.signal), /cancelled/)
})
