/** Run with Desktop's Electron Node runtime; no production session or tools execute. */
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

const input = JSON.parse(process.argv[2] || '{}')
if (!input.dshEntryPath?.includes('/app.asar/') || !input.dshHome || !input.pluginEntry) {
  throw new Error('Use node scripts/test-opencode-free-models.mjs from the repository.')
}
const resources = input.dshEntryPath.slice(0, input.dshEntryPath.indexOf('/app.asar/'))
const { registerHostModuleFallback } = await import(pathToFileURL(`${resources}/host-module-fallback.mjs`).href)
registerHostModuleFallback(input.dshEntryPath)
const plugin = await import(pathToFileURL(input.pluginEntry).href)
const cleanup = []
let adapter, result, fixtureDirectory, phase = 'connectivity'
const registry = { registerAdapter(_routes, value) {
  adapter = value
  return Object.assign(() => {}, { replace() {} })
} }
const ctx = {
  get: name => name === 'llm' ? registry : undefined,
  provide() {}, inject() {}, effect: factory => cleanup.push(factory()),
  logger: { warn(message) { process.stderr.write(`${message}\n`) } },
}

try {
  await plugin.apply(ctx, { dataDir: input.dshHome })
  if (!adapter) throw new Error('OpenCode adapter did not register.')
  const host = await adapter.core.host()
  const catalog = await host.api.model.list({ location: { directory: host.directory } })
  const published = new Set((await adapter.listModels('opencode:opencode')).map(model => model.id))
  const models = catalog.data.filter(model => model.providerID === 'opencode' && published.has(model.id)
    && model.enabled !== false && model.status !== 'deprecated' && Array.isArray(model.cost) && model.cost.length
    && model.cost.every(cost => cost.input === 0 && cost.output === 0))
  const model = input.model ? models.find(model => model.id === input.model)
    : models.find(model => model.id === 'big-pickle') ?? models[0]
  if (!model) throw new Error('Requested model is not a published zero-price OpenCode model; no paid model will be used.')
  const toolContract = input.withDshTools || input.exerciseTools ? await (await import('./probe-dsh-tools.mjs')).probeDshTools(resources) : { tools: [], instructions: [] }
  const options = {
    provider: 'opencode:opencode', model: model.id,
    system: ['This is a connectivity test in DSH. Respect DSH permission and sandbox decisions. Be concise.', ...toolContract.instructions].join('\n\n'),
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply with OK only. Do not invoke tools or perform any other task.' }] }],
    tools: toolContract.tools, maxTokens: 1024, sessionId: `dsh-free-probe-${randomUUID()}`,
    signal: AbortSignal.timeout(45000),
  }
  if (input.savedSession) {
    if (!/^session-[a-f0-9-]+$/.test(input.savedSession)) throw new Error('Invalid saved session ID')
    const root = join(input.dshHome, 'sessions')
    let file
    for (const workspace of await readdir(root)) {
      const candidate = join(root, workspace, input.savedSession, 'session.v4.jsonl.zstd')
      if (await readFile(candidate).then(() => true, () => false)) { file = candidate; break }
    }
    if (!file) throw new Error('Saved session not found')
    const rows = execFileSync('zstd', ['-dc', file], { maxBuffer: 128 * 1024 * 1024 }).toString('utf8').trim().split('\n').map(line => JSON.parse(line))
    const headerRow = rows.findLast(row => row.type === 'request/header')
    if (!headerRow || headerRow.data.header.config.provider !== options.provider || headerRow.data.header.config.model !== options.model) throw new Error('Saved request must use the explicitly selected free model')
    const header = headerRow.data.header
    if (rows.some(row => row.seq < headerRow.seq && row.type === 'assistant/message')) throw new Error('Saved replay currently supports first-turn failures only; do not guess compacted conversation state')
    const system = rows.findLast(row => row.seq < headerRow.seq && row.type === 'system/message')?.data.message
    options.system = system?.content.filter(part => part.type === 'text').map(part => part.text).join('\n') ?? ''
    options.messages = rows.filter(row => row.seq < headerRow.seq && row.type === 'user/message').map(row => row.data)
    options.tools = header.tools
    Object.assign(options, header.config, { sessionId: `dsh-saved-replay-${randomUUID()}` })
  }
  let text = '', finish
  for await (const chunk of adapter.stream(options)) {
    if (chunk.type === 'text-delta') text += chunk.text
    if (chunk.type === 'finish') finish = chunk.reason
  }
  result = { ok: finish?.kind === 'stop' && text.trim().length > 0,
    model: model.id, availableFreeModels: models.length, ...(input.savedSession ? { savedSession: input.savedSession, declaredToolCount: options.tools.length, systemCharacters: options.system.length } : { declaredTools: toolContract.tools.map(tool => tool.name) }), ...(text ? { text: text.slice(0, 200) } : {}),
    ...(finish?.kind === 'error' ? { failure: finish.failure } : { finish: finish?.kind ?? 'missing' }) }
  if (result.ok && input.exerciseTools) {
    fixtureDirectory = await mkdtemp(join(tmpdir(), 'dsh-model-bridge-probe-'))
    const fixture = join(fixtureDirectory, 'fixture.txt'), expected = `bridge-${randomUUID()}`
    await writeFile(fixture, expected + '\n')
    const source = { provider: options.provider, model: options.model }
    const run = async messages => {
      const blocks = []; let output = '', reason
      for await (const event of adapter.stream({ ...options, messages, maxTokens: 4096, signal: AbortSignal.timeout(60000) })) {
        if (event.type === 'block-end') blocks.push(event.block)
        if (event.type === 'text-delta') output += event.text
        if (event.type === 'finish') reason = event.reason
      }
      if (reason?.kind === 'error') throw Object.assign(new Error(reason.failure.message), { failure: reason.failure })
      return { blocks, output, reason }
    }
    const user = { role: 'user', content: [{ type: 'text', text: `Use read to inspect exactly ${fixture}. It contains an unpredictable token. Report that token after the tool result. Do not use shell or other tools.` }] }
    phase = 'tool-handoff'
    const callStep = await run([user])
    const call = callStep.blocks.find(block => block.type === 'tool-call')
    if (callStep.reason?.kind !== 'tool-calls' || call?.name !== 'read' || JSON.parse(call.arguments).file_path !== fixture) throw new Error('Model did not hand the expected read call back to DSH')
    // The transport never executes tools. This test runner explicitly reads only its own fixture.
    const outcome = await readFile(fixture, 'utf8')
    const transcript = [user, { role: 'assistant', source, content: callStep.blocks }]
    phase = 'tool-result-continuation'
    const answered = await run([...transcript, { role: 'tool', toolCallId: call.id, content: [{ type: 'text', text: outcome }] }])
    if (!answered.output.includes(expected) || answered.reason?.kind !== 'stop') throw new Error('Model did not continue from the actual tool result')
    phase = 'permission-denied-continuation'
    const denied = await run([...transcript, { role: 'tool', toolCallId: call.id, isError: true, content: [{ type: 'text', text: 'DSH permission denied. Do not retry or use another tool. State that access was denied.' }] }])
    if (denied.reason?.kind !== 'stop' || denied.blocks.some(block => block.type === 'tool-call') || !denied.output.trim()) throw new Error('Permission-denied outcome did not return control to the model safely')
    const controller = new AbortController(); controller.abort(new Error('probe cancellation'))
    let cancelled = false
    try { for await (const _event of adapter.stream({ ...options, signal: controller.signal })) {} } catch (error) { cancelled = error === controller.signal.reason }
    if (!cancelled) throw new Error('Explicit DSH cancellation was not preserved')
    result.toolRoundtrip = { handoff: call.name, actualResultUsed: true, deniedResultHandled: true, cancellationPreserved: true }
    if (options.tools.some(tool => tool.name === 'wf_org_catalog')) {
      phase = 'code-mode-tool-handoff'
      const discovered = await run([{ role: 'user', content: [{ type: 'text', text: 'Discover the workflow catalog tool and invoke wf_org_catalog with {"templateQuery":"Mobile-DSH"}. Do not use other DSH tools. Wait for its actual result before answering.' }] }])
      const call = discovered.blocks.find(block => block.type === 'tool-call')
      if (discovered.reason?.kind !== 'tool-calls' || call?.name !== 'wf_org_catalog' || JSON.parse(call.arguments).templateQuery !== 'Mobile-DSH') throw new Error('Code Mode discovery did not hand the real workflow tool call back to DSH')
      result.toolRoundtrip.codeModeHandoff = call.name
    }
  }
} catch (error) {
  result = { ok: false, phase, failure: error.failure ?? { message: error.message ?? String(error) } }
} finally {
  for (const dispose of cleanup.reverse()) await dispose?.()
  if (fixtureDirectory) await rm(fixtureDirectory, { recursive: true, force: true })
}
process.stdout.write(`${JSON.stringify(result)}\n`)
if (!result.ok) process.exitCode = 2
