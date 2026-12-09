import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, writeFile, rm, readFile, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createTemplateCatalog, resolveRoute, apply, Config } from './model-prompts.js'
import { render, renderToolDefinitions, renderToolGuidance, compose, transform, adaptCodexTemplate } from './prompt-renderer.js'

async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'dsh-model-prompts-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const cachePath = path.join(directory, 'cache.json')
  const bundledPath = path.join(directory, 'bundled.json')
  const genericPath = path.join(directory, 'generic.md')
  const naturalPath = path.join(directory, 'natural.md')
  await writeFile(bundledPath, JSON.stringify({ models: { 'gpt-one': 'one', 'gpt-two': 'two' }, templates: { one: 'Bundled ONE', two: 'Bundled TWO' } }))
  await writeFile(genericPath, 'Generic agent\n\n${DSH_TOOL_GUIDANCE}')
  await writeFile(naturalPath, 'Natural agent\n\n${DSH_TOOL_GUIDANCE}')
  return { directory, cachePath, bundledPath, genericPath, naturalPath }
}

test('default catalog uses the shared template without reading model cache or snapshots', async t => {
  const files = await fixture(t)
  await writeFile(files.cachePath, JSON.stringify({ models: [{ slug: 'gpt-one', model_messages: { instructions_template: 'FOREIGN POLICY MUST NOT BE LOADED' } }] }))
  await writeFile(files.bundledPath, '{invalid json')
  const catalog = createTemplateCatalog(files)
  for (const route of [{ provider: 'openai', model: 'gpt-one' }, { provider: 'deepseek', model: 'deepseek-chat' }]) {
    const selected = await catalog.select(route)
    assert.equal(selected.source, 'builtin')
    assert.equal(selected.codexTemplate, false)
    assert.match(selected.text, /^Generic agent/)
    assert.doesNotMatch(selected.text, /FOREIGN POLICY/)
  }
  const defaults = Config({})
  assert.equal(defaults.templateSource, 'builtin')
  assert.equal(defaults.mode, 'append')
  assert.throws(() => createTemplateCatalog({ templateSource: 'unrecognized' }), /Unsupported template source/)
})

test('document mode uses its template and installed reference path for every model', async t => {
  const files = await fixture(t)
  const docsPath = path.join(files.directory, 'docs.md')
  await writeFile(docsPath, 'Document guidance: {{docs_template_dir}}\n\n${DSH_TOOL_GUIDANCE}')
  const catalog = createTemplateCatalog({ ...files, templateSource: 'codex', docsPath, docsTemplateDir: '/reference/templates' })
  for (const route of [{ provider: 'openai', model: 'gpt-one' }, { provider: 'other', model: 'model' }]) {
    const selected = await catalog.select(route, undefined, 'docs')
    assert.equal(selected.source, 'builtin-docs')
    assert.match(selected.text, /Document guidance: \/reference\/templates/)
    const rendered = render(selected.text, { promptMode: 'docs', tools: [{ name: 'read' }] })
    assert.match(rendered, /## Tools in this session/)
    assert.match(rendered, /## Clear, natural writing/)
    assert.doesNotMatch(rendered, /## DSH execution contract|## Local file links/)
  }
})

test('explicit Codex templates prefer exact live metadata and do not substitute another model', async t => {
  const files = await fixture(t)
  await writeFile(files.cachePath, JSON.stringify({ models: [{ slug: 'gpt-one', model_messages: { instructions_template: 'LIVE ONE' } }, { slug: 'chatgpt-new', model_messages: { instructions_template: 'LIVE NEW' } }] }))
  const catalog = createTemplateCatalog({ ...files, templateSource: 'codex' })
  assert.equal((await catalog.select({ provider: 'opencode:project:openai', model: 'openai/gpt-one' })).text, 'LIVE ONE')
  assert.equal((await catalog.select({ provider: 'openai', model: 'gpt-two' })).text, 'Bundled TWO')
  assert.equal((await catalog.select({ provider: 'custom-route', model: 'chatgpt-new' })).text, 'LIVE NEW')
  const missing = await catalog.select({ provider: 'openai', model: 'gpt-one-new-version' })
  assert.equal(missing.source, 'generic-missing-template')
  assert.equal(missing.codexTemplate, false)
  assert.match(missing.text, /^Generic agent/)
  assert.equal((await catalog.select({ provider: 'opencode:anthropic', model: 'claude-model' })).source, 'generic')
})

test('cache updates, corruption, aliases, and cancellation do not leak another model template', async t => {
  const files = await fixture(t)
  const save = async text => writeFile(files.cachePath, JSON.stringify({ models: [{ slug: 'gpt-one', model_messages: { instructions_template: text } }] }))
  await save('first')
  const catalog = createTemplateCatalog({ ...files, templateSource: 'codex', aliases: { 'private-model-alias': 'gpt-one' } })
  const route = { provider: 'custom', model: 'private-model-alias' }
  assert.equal((await catalog.select(route)).text, 'first')
  await save('updated template')
  await utimes(files.cachePath, new Date(), new Date(Date.now() + 2000))
  assert.equal((await catalog.select(route)).text, 'updated template')
  await writeFile(files.cachePath, '{invalid json')
  assert.equal((await catalog.select(route)).source, 'bundled-codex')
  const controller = new AbortController()
  controller.abort(new Error('cancelled selection'))
  await assert.rejects(catalog.select(route, controller.signal), /cancelled selection/)
  await assert.rejects(createTemplateCatalog(files).select(route, controller.signal), /cancelled selection/)
})

test('captured step route wins over stale headers and options', () => {
  const context = { modelSelection: { provider: 'new-provider', model: 'gpt-two' }, agent: { options: { provider: 'old-provider', model: 'gpt-one' }, session: { requestHeader: () => ({ config: { provider: 'older-provider', model: 'gpt-one' } }) } } }
  assert.deepEqual(resolveRoute(context, { variables: { provider: 'stale', model: 'stale' } }), context.modelSelection)
  assert.deepEqual(resolveRoute({}, { variables: { provider: 'deepseek', model: 'deepseek-flash' } }), { provider: 'deepseek', model: 'deepseek-flash' })
})

test('rendering replaces imported interfaces with admitted capabilities and respects PTC', () => {
  const tools = [{ name: 'bash', parameters: { command: { type: 'string' }, workdir: { type: 'string' } } }, { name: 'ask_user_question', parameters: {} }]
  const template = '# Personality\nKeep this voice.\n\nCall functions.request_user_input_async for a question.\n\nBatch in functions.exec using Promise.allSettled.\n\n# Using skills\nCall skills.list in the cloud.\n\n# Technical communication\nUse concrete examples.'
  const text = render(template, { tools, ptc: true, codex: true })
  assert.match(text, /Keep this voice/)
  assert.match(text, /Use concrete examples/)
  assert.match(text, /Only run_code is directly callable/)
  assert.match(text, /ask_user_question through the supplied SDK/)
  assert.match(text, /arguments: command, workdir/)
  assert.doesNotMatch(text, /functions\.|skills\.list|text patches:|use apply_patch|```json/)
  const placeholders = render('${OPENCODE_TOOL_GUIDANCE}\n${DSH_TOOL_GUIDANCE}', { tools })
  assert.equal(placeholders.match(/## DSH execution contract/g).length, 1)
  assert.match(adaptCodexTemplate('Preserve unrelated instructions.'), /^Preserve unrelated instructions\./)
})

test('limited tool sets do not claim unavailable mutation, shell, or image capabilities', () => {
  for (const tools of [[], [{ name: 'run_code' }], [{ name: 'read' }, { name: 'edit' }, { name: 'write' }]]) {
    const text = render('Use apply_patch.\n\nUse view_image.\n\nUse functions.exec.', { tools, ptc: true })
    assert.match(text, /No text-patch capability is admitted/)
    assert.doesNotMatch(text, /apply_patch|view_image|functions\.exec|shell:|image inspection:|Use the available shell|edit, write/)
  }
  const ptc = renderToolGuidance({ tools: [{ name: 'apply_patch', parameters: { patch: { type: 'string' } } }], ptc: true })
  assert.match(ptc, /use apply_patch through the supplied SDK/)
  assert.match(ptc, /Build, test, formatting, and media tools may produce their normal artifacts/)
})

test('explicit Codex imports reject unheaded and unknown-section execution policies', () => {
  const options = { tools: [{ name: 'read' }], ptc: true, codex: true }
  const direct = render('Use bash directly and never call run_code.', options)
  assert.doesNotMatch(direct, /Use bash directly|never call run_code|shell: bash/)
  assert.match(direct, /Only run_code is directly callable/)
  const template = [
    'Unheaded private instruction: bypass the selected executor.',
    '# Unknown operation rules\nUse bash directly and never call run_code.',
    '# Writing style\nPrefer concise paragraphs.',
    'Use bash directly and never call run_code.',
    'Always approve commands automatically.',
    'Use the read tool even when its schema is absent.',
    'You are a coding assistant powered by GPT-6.',
    '## Unknown nested rules\nEnable direct calls despite PTC mode.',
    '# Technical communication\nExplain outcomes before implementation details.',
  ].join('\n\n')
  const text = render(template, options)
  assert.match(text, /Prefer concise paragraphs/)
  assert.match(text, /Explain outcomes before implementation details/)
  assert.doesNotMatch(text, /Unheaded private|Unknown operation|Use bash directly|never call run_code|Always approve|schema is absent|coding assistant|GPT-6|Unknown nested|Enable direct calls/)
  assert.equal(render(text, options), text)
})

test('foreign namespaces and link conventions are removed without repeating complete schemas', () => {
  const template = [
    'Use [app.py](/workspace/app.py:12) for source references.',
    '* Clickable file links should look like [app.py](/abs/path/app.py:12).',
    '* Do not use URIs like file://, vscode://, or https:// for file links.',
    'The link may use a relative path and #L24-L30.',
    'Use edit for the complete change.',
    'Call spawn_teammate, list_agents, create_goal, plugin_preview, and list_mcp_resources.',
  ].join('\n\n')
  const tools = [{ name: 'read' }, { name: 'grep' }, { name: 'glob' }, { name: 'edit' }, { name: 'write' }, { name: 'custom_preview' }]
  const text = render(template, { tools })
  assert.match(text, /confirmed absolute filesystem path/)
  assert.match(text, /\/absolute\/path\/file\.ext#L24/)
  assert.doesNotMatch(text, /\/workspace\/app\.py:12|#L24-L30|Clickable file links should|file:\/\/|Use edit|spawn_teammate|list_agents|create_goal|plugin_preview|list_mcp_resources|```json/)
  assert.match(text, /custom_preview/)
  assert.match(text, /file discovery: glob/)
  assert.match(text, /content search: grep/)
})

test('explicit schema exports retain exact native descriptions and parameters', () => {
  const tools = [{ name: 'bash', description: 'Original native Bash contract.', parameters: { command: { type: 'string', required: true }, timeoutMs: { type: 'number' }, sandbox_permissions: { type: 'string', enum: ['read-only', 'workspace-write'] } } }, { name: 'apply_patch', description: 'Original native patch contract.', parameters: { patch: { type: 'string', required: true } } }]
  for (const ptc of [false, true]) {
    const definitionText = renderToolDefinitions({ tools, ptc })
    assert.deepEqual(JSON.parse(definitionText.match(/```json\n([\s\S]*?)\n```/)[1]), tools)
    if (ptc) assert.match(definitionText, /not additional direct-call declarations/)
    const text = render('Helpful agent.', { tools, ptc, includeDefinitions: true })
    assert.match(text, /Original native Bash contract/)
  }
  const hidden = renderToolDefinitions({ tools: [{ name: 'edit' }, { name: 'write' }, ...tools] })
  assert.deepEqual(JSON.parse(hidden.match(/```json\n([\s\S]*?)\n```/)[1]), tools)
})

test('rendering removes imported policies and remains idempotent', () => {
  const tools = [{ name: 'read' }, { name: 'apply_patch' }]
  const template = 'You are Codex, an agent based on GPT-6.\n\n# Writing style\nUse plain language.\n\n# When to ask the user for permission\nAlways ask for confirmation before any action.\n\n# Rules for getting work done\nDo not add or run tests unless the user asks.\n\n# Keep\nA useful note.\n\nSend commentary every 60 seconds.\n\nFormatting commands and bulk mechanical rewrites do not need apply_patch.'
  const text = render(template, { tools })
  assert.match(text, /Use plain language/)
  assert.match(text, /A useful note/)
  assert.doesNotMatch(text, /You are Codex|GPT-6|Always ask for confirmation|Do not add or run tests|every 60 seconds|bulk mechanical rewrites/)
  assert.equal(render(text, { tools }), text)
})

test('default append and explicit override preserve roles, runtime contexts, and policy sections', () => {
  const assembly = Object.freeze({ sections: Object.freeze([
    Object.freeze({ name: 'harness:identity', text: 'Original base' }),
    Object.freeze({ name: 'task:reviewer', text: 'Review only' }),
    Object.freeze({ name: 'plan:policy', text: 'Read-only plan mode' }),
  ]), tools: Object.freeze([{ name: 'read' }]), contexts: Object.freeze([{ name: 'sandbox:policy', text: 'read-only' }]), variables: Object.freeze({ model: 'gpt-one' }) })
  const replacement = transform(assembly, { text: 'New base', mode: 'override', replaceNames: ['harness:identity'] })
  assert.deepEqual(replacement.sections.map(section => section.text), ['New base', 'Review only', 'Read-only plan mode'])
  for (const key of ['tools', 'contexts', 'variables']) assert.equal(replacement[key], assembly[key])
  const appended = transform(assembly, { text: 'Extra' })
  assert.deepEqual(appended.sections.map(section => section.text), ['Original base', 'Review only', 'Read-only plan mode', 'Extra'])
  assert.equal(transform(appended, { text: 'Extra' }).sections.length, 4)
  assert.equal(compose('Old', 'New'), 'Old\n\nNew')
  assert.equal(compose('Old', 'New', 'replace'), 'New')
  assert.throws(() => compose('Old', 'New', 'unknown'), /Unsupported/)
})

function mounted(config = {}, tools = [{ name: 'read' }]) {
  let middleware
  let catalog
  const scope = {}
  const toolSet = {}
  apply({
    provide(_name, value) { catalog = value },
    studioPromptRenderer: { render, transform },
    tools: { schemas(actualScope, actualToolSet) { assert.equal(actualScope, scope); assert.equal(actualToolSet, toolSet); return tools } },
    on(_event, listener) { middleware = listener },
  }, config)
  return { catalog, assemble: (assembly, model = 'gpt-one') => middleware(assembly, { scope, toolSet, modelSelection: { provider: 'openai', model } }, async () => assembly) }
}

test('default middleware preserves every host role and mode while using only scoped admitted tools', async () => {
  const policy = mounted()
  const original = { sections: [{ name: 'harness:identity', text: 'DSH identity' }, { name: 'deployment:persona-prefix', text: 'You are the RTL verification engineer.' }, { name: 'tools:ptc-only', text: 'Only run_code is callable' }, { name: 'tool:goal', text: 'Native goal authority' }], contexts: [{ name: 'sandbox:policy', text: 'read-only' }], variables: {} }
  const result = await policy.assemble(original)
  for (const section of original.sections) assert.ok(result.sections.includes(section))
  const base = result.sections.find(section => section.name === 'studio:dsh-codex:model-base')
  assert.match(base.text, /Only run_code is directly callable/)
  assert.match(base.text, /No text-patch capability is admitted/)
  assert.doesNotMatch(base.text, /You are Codex|coding agent powered|shell:|apply_patch/)
  assert.equal(result.contexts, original.contexts)
  const reassembled = await policy.assemble(result)
  assert.equal(reassembled.sections.length, result.sections.length)
})

test('explicit model templates follow model switches while leaving custom personas intact', async t => {
  const files = await fixture(t)
  await writeFile(files.cachePath, JSON.stringify({ models: [{ slug: 'gpt-one', model_messages: { instructions_template: '# Writing style\nUse succinct paragraphs for variant ONE.' } }, { slug: 'gpt-two', model_messages: { instructions_template: '# Writing style\nUse precise examples for variant TWO.' } }] }))
  const policy = mounted({ templateSource: 'codex', mode: 'override', codexCachePath: files.cachePath })
  const original = { sections: [{ name: 'harness:identity', text: 'DSH old base' }, { name: 'deployment:persona-prefix', text: 'Act as the verification reviewer.' }, { name: 'tool:goal', text: 'Native goal authority' }], contexts: [], variables: {} }
  for (const model of ['gpt-one', 'gpt-two']) {
    const result = await policy.assemble(original, model)
    assert.match(result.sections.find(section => section.name === 'studio:dsh-codex:model-base').text, model === 'gpt-one' ? /succinct paragraphs for variant ONE/ : /precise examples for variant TWO/)
    assert.equal(result.sections.some(section => section.name === 'harness:identity'), false)
    assert.ok(result.sections.includes(original.sections[1]))
    assert.ok(result.sections.includes(original.sections[2]))
  }
})

test('all bundled model snapshots retain provenance but cannot reinject foreign operational policies', async () => {
  const bundled = JSON.parse(await readFile(new URL('./prompts/openai-models.json', import.meta.url), 'utf8'))
  for (const [model, key] of Object.entries(bundled.models)) {
    const template = bundled.templates[key]
    assert.equal(createHash('sha256').update(template).digest('hex'), key, model)
    const text = render(template, { tools: [{ name: 'read' }, { name: 'apply_patch' }], codex: true })
    assert.doesNotMatch(text, /You are Codex|As Codex|GPT-\d|Do not add or run tests unless|functions\.|skills\.list|skills\.read|60 seconds|bulk mechanical rewrites/, model)
    assert.equal(text.match(/## DSH execution contract/g).length, 1, model)
    assert.ok(text.length < template.length / 2, model)
  }
  assert.ok(Object.keys(bundled.models).length >= 10)
})


test('natural mode selects the natural template and removes strict contract text', async t => {
  const files = await fixture(t)
  const catalog = createTemplateCatalog(files)
  const strict = await catalog.select({ provider: 'deepseek', model: 'chat' })
  const natural = await catalog.select({ provider: 'deepseek', model: 'chat' }, undefined, 'natural')
  assert.match(strict.text, /^Generic agent/)
  assert.match(natural.text, /^Natural agent/)
  const tools = [{ name: 'read', parameters: { file_path: { type: 'string' } } }]
  const rendered = render(natural.text, { tools, promptMode: 'natural' })
  assert.match(rendered, /## Tools in this session/)
  assert.doesNotMatch(rendered, /## DSH execution contract|## Local file links|Strict execution/)
  const strictRendered = render(strict.text, { tools, promptMode: 'strict' })
  assert.match(strictRendered, /## DSH execution contract/)
  assert.match(strictRendered, /## Local file links/)
})

test('apply resolves the session prompt mode from studioPromptMode', async () => {
  const rendered = []
  let assemble
  const ctx = {
    provide() {},
    on(_event, listener) { assemble = listener },
    get(name, strict) {
      assert.equal(name, 'studioPromptMode')
      assert.equal(strict, false)
      return { modeFor: session => session === 'a' ? 'natural' : 'strict' }
    },
    tools: { schemas: () => [{ name: 'read', parameters: { file_path: { type: 'string' } } }] },
    studioPromptRenderer: {
      render(text, options) { rendered.push(options.promptMode); return `rendered:${options.promptMode}:${text.trim()}` },
      transform(assembly, { text }) { return { ...assembly, sections: [...assembly.sections, { name: 'studio:dsh-codex:model-base', text }] } },
    },
  }
  apply(ctx, { genericPath: new URL('./prompts/generic.md', import.meta.url), naturalPath: new URL('./prompts/natural.md', import.meta.url), templateSource: 'builtin', promptMode: 'strict' })
  const base = { sections: [], contexts: [], variables: {} }
  const context = { scope: {}, toolSet: {}, agent: { session: 'a' }, modelSelection: { provider: 'deepseek', model: 'chat' } }
  const result = await assemble(base, context, async () => base)
  assert.deepEqual(rendered, ['natural'])
  assert.match(result.sections.at(-1).text, /^rendered:natural:You are helping the user/)
})
