const CAPABILITIES = [
  ['shell', ['bash', 'pwsh', 'shell', 'exec_command']],
  ['job output', ['job_output', 'write_stdin']],
  ['job cancellation', ['job_kill']],
  ['file reading', ['read', 'read_file']],
  ['directory listing', ['list_dir']],
  ['file discovery', ['glob']],
  ['content search', ['grep']],
  ['text patches', ['apply_patch']],
  ['image inspection', ['read_image', 'view_image']],
  ['task tracking', ['update_todo', 'todo', 'todo_write', 'todowrite', 'update_plan']],
  ['user questions', ['ask_user_question', 'ask_user', 'request_user_input']],
  ['web search', ['web_search']],
  ['web fetching', ['web_fetch']],
  ['skills', ['skill', 'read_skill', 'list_skills']],
]

const LEGACY_MUTATIONS = new Set(['edit', 'write'])

function admittedTools(tools = []) {
  return [...new Map(tools.filter(tool => typeof tool?.name === 'string' && !LEGACY_MUTATIONS.has(tool.name)).map(tool => [tool.name, tool])).values()]
}

function parameterNames(tool) {
  const schema = tool.parameters ?? {}
  return Object.keys(schema.type === 'object' ? schema.properties ?? {} : schema)
    .filter(key => !['$schema', '$defs', 'additionalProperties'].includes(key))
}

// Explicit diagnostic/export API. The executor already supplies schemas, so
// normal prompt assembly does not duplicate this potentially large JSON block.
export function renderToolDefinitions({ tools = [], ptc = false } = {}) {
  const definitions = admittedTools(tools).map(({ name, description, parameters }) => ({ name, description, parameters }))
  if (!definitions.length) return ''
  return [
    ptc ? '### Native capability definitions for the PTC SDK' : '### Native DSH tool definitions',
    ptc
      ? 'These are admitted SDK capabilities, not additional direct-call declarations. Use the signatures supplied by the current SDK.'
      : 'These are the current admitted tool schemas. Preserve their exact names, descriptions, arguments, and permission contracts.',
    '```json',
    JSON.stringify(definitions, null, 2),
    '```',
  ].join('\n')
}

export function renderToolGuidance({ tools = [], ptc = false, includeDefinitions = false, promptMode = 'strict' } = {}) {
  const admitted = admittedTools(tools)
  const byName = new Map(admitted.map(tool => [tool.name, tool]))
  const natural = promptMode === 'natural' || promptMode === 'docs'
  const lines = natural ? [
    '## Tools in this session',
    'Use these tools when they help. The active role, plan limits, permissions, cancellation, and goals still apply.',
    ptc
      ? 'Code runs through run_code. Other capabilities are available through the supplied code interface.'
      : 'Call the tools declared for this session.',
  ] : [
    '## DSH execution contract',
    'Use the current executor declarations and their exact schemas. Current role, plan/read-only restrictions, permissions, cancellation, and goal lifecycle instructions remain authoritative. This plugin adds capabilities, not a separate assistant role or an authorization grant.',
    ptc
      ? 'Only run_code is directly callable in this PTC executor. Access the admitted capabilities through the supplied SDK and its actual language, signatures, and parallel-call semantics.'
      : 'Call the tools declared by the current executor. Use its supported parallel interface for independent operations; keep dependent operations sequential.',
  ]
  const described = new Set()
  for (const [label, names] of CAPABILITIES) {
    const tool = names.map(name => byName.get(name)).find(Boolean)
    if (!tool) continue
    described.add(tool.name)
    const parameters = parameterNames(tool)
    lines.push(`- ${label}: ${tool.name}${parameters.length ? ` (arguments: ${parameters.join(', ')})` : ''}${ptc ? (natural ? ' through the supplied code interface' : ' through the supplied SDK') : ''}.`)
  }
  const otherNames = admitted.filter(tool => !described.has(tool.name) && tool.name !== 'run_code').map(tool => tool.name)
  if (otherNames.length) lines.push(`- Other admitted capabilities${ptc && !natural ? ' through the supplied SDK' : ''}: ${otherNames.join(', ')}. ${natural ? 'Follow their declared schemas.' : 'Follow their executor-provided schemas.'}`)
  if (['bash', 'pwsh', 'shell', 'exec_command'].some(name => byName.has(name))) {
    lines.push(natural
      ? 'Use the available shell for execution and discovery. Quote command data safely and check the exit status.'
      : 'Use the available shell for execution and broader discovery. If installed, rg and rg --files support bounded searches. Quote command data safely, check exit status, and follow the native job protocol using only returned identifiers.')
  }
  if (byName.has('apply_patch')) {
    lines.push(natural
      ? `For hand-written text changes, use apply_patch${ptc ? ' through the supplied code interface' : ''} when it is available. Build, test, and formatting tools can create their usual outputs.`
      : `For manual source and text-file edits, use apply_patch${ptc ? ' through the supplied SDK' : ''}. Follow the global editing policy. Build, test, formatting, and media tools may produce their normal artifacts within the same execution restrictions.`)
  } else {
    lines.push(natural
      ? 'No tool here can change text files. Keep working with the tools you have and explain the limit when it matters.'
      : 'No text-patch capability is admitted in this step. Continue permitted inspection or explanation; do not invent an editing API or bypass the current tool restrictions with shell writes.')
  }
  if (includeDefinitions) {
    const definitions = renderToolDefinitions({ tools: admitted, ptc })
    if (definitions) lines.push('', definitions)
  }
  return lines.join('\n')
}

const FILE_LINK_POLICY = `## Local file links
When linking a local file, use its confirmed absolute filesystem path. An optional DSH single-line fragment uses this format: [file.ext](/absolute/path/file.ext#L24). Do not invent a path or line number, use a line range, or substitute an editor URI.`

const NATURAL_WRITING_GUIDANCE = `## Wording for clarity
Use one main term for each idea. Give the full name and, when helpful, the abbreviation on first use, then keep the same wording. Prefer established standard terms over paraphrases, and use common words and full forms; explain a technical term briefly when it first appears. When editing text, keep data, formulas, results, and source details unchanged. Adjust wording to its context, and keep headings, table labels, figure captions, and references consistent. When evidence is insufficient, keep the original wording and mark it as "to be confirmed".

## Clear, natural writing
State the specific point directly. Replace empty transitions, repetitive conclusions, inflated claims, formulaic contrasts, and vague abstract expressions with the actual action, subject, and result when appropriate. Avoid unnecessary praise, invented abbreviations, forced parallel sentences, excessive quotation marks, and needless dashes. Use a tone suited to the audience: formal documents should remain formal and precise; conversation may be warmer. For targeted editing, preserve unaffected passages and the author's intended meaning. Do not add invented measurements, examples, or claims while making prose more concrete.`

// Imported model templates are style inputs, not a second execution policy.
// Explicit Codex imports admit only known style sections. Unknown headings and
// unheaded prose never become instructions in the assembled prompt.
const IMPORTED_POLICY_HEADINGS = /^(?:tools?|tool guidelines|shell commands|`?(?:apply_patch|update_plan)`?|using skills|skills(?: and project instructions)?|plugins and apps|connected capabilities|when to ask the user for permission|autonomy and persistence|working with the user|rules for getting work done|file editing constraints|destructive actions|intermediate commentary|final answer|formatting rules|visualizations|dsh execution contract|local file links)$/i
const STYLE_HEADINGS = /^(?:personality|writing style|technical communication|writing pr descriptions|pr descriptions)$/i

function extractStyleSections(template) {
  const retained = []
  let active = false
  for (const line of template.split('\n')) {
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (heading) active = STYLE_HEADINGS.test(heading[2])
    if (active) retained.push(line)
  }
  return retained.join('\n')
}

function removePolicySections(text) {
  const lines = text.split('\n')
  const retained = []
  let excludedLevel
  for (const line of lines) {
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (heading && excludedLevel !== undefined && heading[1].length <= excludedLevel) excludedLevel = undefined
    if (excludedLevel !== undefined) continue
    if (heading && IMPORTED_POLICY_HEADINGS.test(heading[2])) {
      excludedLevel = heading[1].length
      continue
    }
    retained.push(line)
  }
  return retained.join('\n')
}

const FOREIGN_INTERFACE = /\b(?:functions\.[a-z_][a-z0-9_.]*|multi_tool_use\.[a-z_]+|skills\.(?:list|read)|ALL_TOOLS|spawn_teammate|Agent Teams API|list_mcp_resources|list_mcp_resource_templates|read_mcp_resource)\b/i
const IMPORTED_OPERATION = /\b(?:apply_patch|exec_command|write_stdin|view_image|update_plan|request_user_input(?:_async)?|subagent_fork|plugin_preview|create_goal|update_goal|list_agents|send_message)\b|\b(?:call|use|prefer|invoke)\s+`?(?:edit|write)`?\b/i
const IMPORTED_POLICY = /(?:\b(?:do not|never)\s+(?:add|write|run).*\btests?\b|\b(?:must|always)\b.*\b(?:permission|approval|confirm)\b|\bask for (?:permission|approval|confirmation)\b|\b(?:30|60)\s*(?:seconds?|s)\b|\b(?:4,?000|6,?000)\b.*\bwords?\b|\b(?:Formatting commands|bulk mechanical rewrites)\b)/i
const IMPORTED_IDENTITY = /^\s*(?:As (?:Codex|ChatGPT),|You are (?:Codex\b|ChatGPT\b|GPT[-\s]?\d|an? (?:AI )?(?:coding|software engineer) (?:agent|assistant)\b))/i
const IMPORTED_LINK = /(?:clickable file links?|file links? should|when (?:referencing|linking) (?:a |an )?(?:real )?local file|line-number ranges?|#L\d+(?:-L\d+)?|(?:file|vscode):\/\/|absolute target.*link|link.*relative path|relative path.*link|relative target|\[[^\]]+\]\([^)]+:\d+\))/i
// A style section can itself contain operational instructions. Importing is
// deliberately lossy: reject those paragraphs, even when their heading is
// allowed, rather than trying to override them later with opposite guidance.
const STYLE_CONTROL_LANGUAGE = /\b(?:bash|pwsh|powershell|run_code|grep|glob|tools?|SDK|APIs?|execut(?:e|or|ion)|commands?|sandbox(?:ing)?|permissions?|approvals?|authori[sz](?:ation|ed)|plan[- ]mode|read[- ]only|tests?|testing|verification)\b|\b(?:use|call|invoke)\s+`?(?:read|edit|write)`?\b|\b(?:always|must|never)\b[^.!?\n]*\bconfirm\b|\$\{(?:OPENCODE|DSH)_TOOL_GUIDANCE\}/i

export function adaptCodexTemplate(template, { codex = false } = {}) {
  const source = String(template ?? '')
  const text = removePolicySections(codex ? extractStyleSections(source) : source)
  const paragraphs = text.split(/\n\s*\n/).map(paragraph => {
    // Preserve a heading when an imported identity is its following first line.
    const lines = paragraph.split('\n').filter(line => !IMPORTED_IDENTITY.test(line) && !IMPORTED_LINK.test(line))
    const body = lines.join('\n').trim()
    if (!body || FOREIGN_INTERFACE.test(body) || IMPORTED_OPERATION.test(body) || IMPORTED_POLICY.test(body)) return ''
    if (codex && (STYLE_CONTROL_LANGUAGE.test(body) || /\b(?:Codex|ChatGPT|GPT[-\s]?\d)\b/i.test(body) || /^\s*(?:You are|Act as|Your role is|Your name is)\b/im.test(body))) return ''
    return body
  }).filter(Boolean)
  const seen = new Set()
  return paragraphs.filter(paragraph => !seen.has(paragraph) && seen.add(paragraph)).join('\n\n').trim()
}

export function render(template, options = {}) {
  const guidance = renderToolGuidance(options)
  let text = adaptCodexTemplate(template, options)
  let inserted = false
  text = text.replace(/\$\{(?:OPENCODE|DSH)_TOOL_GUIDANCE\}/g, () => {
    if (inserted) return ''
    inserted = true
    return guidance
  })
  for (const key of ['model', 'provider']) if (typeof options[key] === 'string') text = text.replaceAll(`{{${key}}}`, options[key])
  if (!inserted) text = [text, guidance].filter(Boolean).join('\n\n')
  return ['natural', 'docs'].includes(options.promptMode) ? `${text.trim()}\n\n${NATURAL_WRITING_GUIDANCE}` : `${text.trim()}\n\n${FILE_LINK_POLICY}`
}

export function compose(original, rendered, mode = 'append') {
  if (!['override', 'replace', 'append'].includes(mode)) throw new Error(`Unsupported prompt composition mode: ${mode}`)
  return mode === 'append' && original.trim() ? `${original}\n\n${rendered}` : rendered
}

export function transform(assembly, { text, mode = 'append', replaceNames = [], sectionName = 'studio:dsh-codex:model-base' }) {
  compose('', '', mode)
  const replaced = new Set(replaceNames)
  const sections = assembly.sections.filter(section => section.name !== sectionName)
  if (mode === 'append') return { ...assembly, sections: [...sections, { name: sectionName, text, interpolate: false }] }
  const first = sections.findIndex(section => replaced.has(section.name))
  const retained = sections.filter(section => !replaced.has(section.name))
  const insertion = first < 0 ? 0 : sections.slice(0, first).filter(section => !replaced.has(section.name)).length
  retained.splice(insertion, 0, { name: sectionName, text, interpolate: false })
  return { ...assembly, sections: retained }
}

export const name = '全局提示词渲染'
export function apply(ctx) {
  ctx.provide('studioPromptRenderer', { render, definitions: renderToolDefinitions, compose, transform })
}
export default { name, apply }
