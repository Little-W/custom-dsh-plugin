import assert from 'node:assert/strict'
import { access, readFile } from 'node:fs/promises'
import test from 'node:test'
import { apply, inject, GLOBAL_AGENT_RULES } from './global-behavior.js'

const POLICY_NAME = 'studio:dsh-codex:global-behavior'

function mountPolicy() {
  const sections = new Map()
  let assemble
  apply({
    systemPrompt: { section: section => sections.set(section.name, section) },
    on(event, listener) {
      assert.equal(event, 'system-prompt/assemble')
      assemble = listener
    },
  })
  return { sections, assemble }
}

test('global behavior mounts without shell, filesystem, or a preset-specific service', () => {
  assert.deepEqual(inject, { systemPrompt: { required: true }, studioPromptMode: { required: false } })
  const { sections } = mountPolicy()
  assert.equal(sections.size, 1)
  const policy = sections.get(POLICY_NAME)
  assert.equal(policy.text, GLOBAL_AGENT_RULES)
  assert.equal(policy.interpolate, false)
})

test('global policy distinguishes source edits, generated output, failures, and host stops', () => {
  assert.match(GLOBAL_AGENT_RULES, /human-authored source text changes, use apply_patch when it is admitted/)
  assert.match(GLOBAL_AGENT_RULES, /Build, test, formatter, and artifact-generation tools may produce their normal outputs/)
  assert.match(GLOBAL_AGENT_RULES, /tool-local ABORTED result.*not by itself a user cancellation/)
  assert.match(GLOBAL_AGENT_RULES, /Never blindly replay a command/)
  assert.match(GLOBAL_AGENT_RULES, /Never restart a cancelled turn, automatically resume a paused goal/)
  assert.match(GLOBAL_AGENT_RULES, /permission or approval denial/)
  assert.doesNotMatch(GLOBAL_AGENT_RULES, /You are (?:Codex|a coding agent)|Discover plugin_preview|Chrome DevTools|shell.*remains available/)
})

test('delegation guidance groups substantial work and reuses existing children while preserving required roles', () => {
  assert.match(GLOBAL_AGENT_RULES, /Treat delegation as an optional resource choice unless the user, assigned role, or workflow requires it/)
  assert.match(GLOBAL_AGENT_RULES, /Group related discovery, implementation, and relevant verification into one coherent assignment/)
  assert.match(GLOBAL_AGENT_RULES, /Reuse an appropriate continuable child for related follow-up work/)
  assert.match(GLOBAL_AGENT_RULES, /avoid duplicate overlapping assignments/i)
  assert.match(GLOBAL_AGENT_RULES, /Preserve workflow node ownership, required specialist reviews, explicit user requests/)
})

test('assembly preserves host personas, native tool instructions, contracts, and policy contexts', async () => {
  const { assemble } = mountPolicy()
  const assembly = Object.freeze({
    sections: Object.freeze([
      Object.freeze({ name: 'harness:identity', text: 'You are an RTL verification specialist.' }),
      Object.freeze({ name: 'deployment:persona-prefix', text: 'Follow the verification team role.' }),
      Object.freeze({ name: 'tool:bash', text: 'Check exit codes. Native sandbox escalation requires approval.', interpolate: false }),
      Object.freeze({ name: 'tool:pwsh', text: 'PowerShell native instructions.' }),
      Object.freeze({ name: 'tool:grep', text: 'Call grep with pattern and path.' }),
      Object.freeze({ name: 'tool:glob', text: 'Call glob with a pattern.' }),
      Object.freeze({ name: 'tool:goal', text: 'Goal updates follow the host lifecycle.' }),
      Object.freeze({ name: 'plan:policy', text: 'Read-only plan mode.' }),
      Object.freeze({ name: 'tools:ptc-only', text: 'Use run_code and the SDK only.' }),
      Object.freeze({ name: 'toString', text: 'Unrelated section.' }),
    ]),
    contexts: Object.freeze([{ name: 'sandbox:policy', text: 'workspace-write; approval never' }]),
    variables: Object.freeze({ model: 'test-model' }),
    tools: Object.freeze([{ name: 'bash', description: 'Native shell', parameters: { sandbox_permissions: { type: 'string' } } }]),
  })
  let nextCalls = 0
  const result = await assemble(assembly, {}, async () => { nextCalls += 1; return assembly })
  assert.equal(nextCalls, 1)
  assert.equal(result.sections.length, assembly.sections.length + 1)
  for (const [index, section] of assembly.sections.entries()) assert.equal(result.sections[index], section)
  for (const field of ['contexts', 'variables', 'tools']) assert.equal(result[field], assembly[field])
  assert.equal(await assemble(result, {}, async () => result), result, 'reassembly must not accumulate instructions')
})

test('PTC-only and tool-free assemblies retain their available interfaces without fabricated tools', async () => {
  const { assemble } = mountPolicy()
  for (const tools of [[], [{ name: 'run_code', parameters: { code: { type: 'string' } } }]]) {
    const assembly = {
      sections: [{ name: 'tools:ptc-only', text: 'Call run_code using the supplied SDK when it is enabled.' }],
      tools,
      contexts: [{ name: 'sandbox:policy', text: 'read-only' }],
    }
    const result = await assemble(assembly, {}, async () => assembly)
    assert.equal(result.tools, assembly.tools)
    assert.equal(result.contexts, assembly.contexts)
    assert.equal(result.sections[0], assembly.sections[0])
    assert.equal(result.sections.at(-1).text, GLOBAL_AGENT_RULES)
    assert.equal(result.sections.filter(section => section.name.startsWith('tool:')).length, 0)
  }
})

test('duplicate or stale plugin policy is normalized once without touching host sections', async () => {
  const { assemble } = mountPolicy()
  const role = Object.freeze({ name: 'harness:identity', text: 'Custom role.' })
  const assembly = {
    sections: [role, { name: POLICY_NAME, text: 'Old plugin policy.' }, { name: POLICY_NAME, text: GLOBAL_AGENT_RULES }],
    contexts: [], tools: [],
  }
  const result = await assemble(assembly, {}, async () => assembly)
  assert.equal(result.sections.length, 2)
  assert.equal(result.sections[0], role)
  assert.equal(result.sections[1].text, GLOBAL_AGENT_RULES)
  assert.equal(result.sections[1].interpolate, false)
  assert.equal(await assemble(result, {}, async () => result), result)
})

test('global policy is restored after a downstream role filter without restoring discarded persona prose', async () => {
  const { assemble } = mountPolicy()
  const original = { sections: [{ name: 'harness:identity', text: 'Previous role.' }] }
  const replacement = {
    sections: [{ name: 'workflow:role', text: 'Current role.' }, { name: 'tool:bash', text: 'Native Bash job and approval rules.' }],
    tools: [{ name: 'bash' }], contexts: [{ name: 'sandbox:policy', text: 'Read-only.' }],
  }
  const result = await assemble(original, {}, async () => replacement)
  for (const [index, section] of replacement.sections.entries()) assert.equal(result.sections[index], section)
  assert.equal(result.tools, replacement.tools)
  assert.equal(result.contexts, replacement.contexts)
  assert.ok(!result.sections.some(section => section.name === 'harness:identity'))
  assert.equal(result.sections.at(-1).name, POLICY_NAME)
})

test('external workflow role filters preserve policy in both assembly orders', async t => {
  const workflowModule = new URL('../visual-workflow/lib/agent/prompt-setup.js', import.meta.url)
  try {
    await access(workflowModule)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    t.skip('External visual-workflow integration is not included in this standalone plugin package.')
    return
  }
  const { createChildPromptSetup } = await import(workflowModule.href)
  const setup = createChildPromptSetup()
  let filter
  setup.registerGlobalAssemblyHook({ on(_name, listener) { filter = listener; return () => {} } })
  const { assemble } = mountPolicy()
  const input = {
    sections: [
      { name: 'harness:identity', text: 'Persona.' },
      { name: POLICY_NAME, text: GLOBAL_AGENT_RULES },
      { name: 'studio:plugin-preview:guidance', text: 'Inspect the actual preview.' },
      { name: 'tools:ptc-only', text: 'Use run_code.' },
    ],
    tools: [{ name: 'run_code' }], contexts: [],
  }
  await setup.withPending({ systemPrompt: 'UI engineer', injectSystemPrompt: false, injectToolSections: false }, async () => {
    for (const result of [
      await assemble(input, {}, () => filter(input, {}, async () => input)),
      await filter(input, {}, () => assemble(input, {}, async () => input)),
    ]) {
      assert.equal(result.tools, input.tools)
      assert.ok(result.sections.some(section => section.name === POLICY_NAME))
      assert.ok(result.sections.some(section => section.name === 'studio:plugin-preview:guidance'))
      assert.ok(result.sections.some(section => section.name === 'tools:ptc-only'))
      assert.ok(!result.sections.some(section => section.name === 'harness:identity'))
    }
  })
})

test('generic template remains a neutral identity plus the current execution guidance', async () => {
  const generic = await readFile(new URL('./prompts/generic.md', import.meta.url), 'utf8')
  assert.match(generic, /assigned role/)
  assert.equal((generic.match(/\$\{DSH_TOOL_GUIDANCE\}/g) ?? []).length, 1)
  assert.doesNotMatch(generic, /Codex|coding agent|apply_patch|permissions|##/)
})

test('the shipped bundle mounts global behavior without a separate Codex preset', async () => {
  const [patch, pkg] = await Promise.all([
    readFile(new URL('./cordis.patch.yml', import.meta.url), 'utf8'),
    readFile(new URL('./package.json', import.meta.url), 'utf8').then(JSON.parse),
  ])
  assert.match(patch, /id: studio-dsh-codex-global-behavior/)
  assert.doesNotMatch(patch, /id:\s*preset-codex\b|name:\s*Codex 编程助手/)
  assert.equal(pkg.exports['./global-behavior'], './global-behavior.js')
  assert.ok(pkg.files.includes('global-behavior.js'))
  const exported = await import(pkg.exports['./global-behavior'])
  assert.equal(exported.apply, apply)
})
