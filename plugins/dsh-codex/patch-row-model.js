/** Browser-only projection: retain the persisted patch and delegate to native edit rows. */
function absolute(path) { return /^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(path) }
function normalized(path) {
  const parts = []
  for (const part of path.replaceAll('\\', '/').split('/')) {
    if (!part || part === '.') continue
    if (part === '..' && parts.length && parts.at(-1) !== '..') parts.pop()
    else parts.push(part)
  }
  return parts.join('/')
}
function identity(path, cwd) { return normalized(!absolute(path) && cwd ? `${cwd}/${path}` : path) }

function patchText(block) {
  for (const key of ['input', 'patch']) {
    const value = block.args?.text(key)
    if (typeof value === 'string') return value
  }
  try {
    const args = JSON.parse(('kind' in block ? block.call?.argsRaw : block.argsRaw) ?? '')
    return typeof args === 'string' ? args : args.input ?? args.patch ?? ''
  } catch { return '' }
}

/** A complete header is enough for a streaming path; incomplete headers stay hidden. */
function patchFiles(text) {
  if (typeof text === 'string') text = text.replaceAll('\r\n', '\n')
  if (typeof text !== 'string' || !text.startsWith('*** Begin Patch\n')) return []
  const files = []
  let current
  for (const line of text.split('\n').slice(1, -1)) {
    const header = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line)
    if (header) {
      current = { path: header[2].replace(/\r$/, ''), kind: header[1], added: [] }
      files.push(current)
    } else if (current && line.startsWith('*** Move to: ')) {
      current.source = current.path
      current.path = line.slice(13).replace(/\r$/, '')
    } else if (current?.kind === 'Add' && line.startsWith('+')) current.added.push(line.slice(1))
  }
  return files
}

function diffList(meta) {
  return Array.isArray(meta?.diffs) ? meta.diffs.filter(diff => diff && typeof diff.path === 'string'
    && (diff.oldText === null || typeof diff.oldText === 'string') && typeof diff.newText === 'string') : []
}

function fileArgs(args, path) {
  const target = args ?? {}
  return new Proxy({}, { get(_facade, key) {
    if (key === 'text') return (field, ...rest) => field === 'file_path' ? path : target.text?.(field, ...rest)
    if (key === 'has' || key === 'complete') return (field, ...rest) => field === 'file_path' || (target[key]?.(field, ...rest) ?? false)
    const value = Reflect.get(target, key)
    return typeof value === 'function' ? value.bind(target) : value
  } })
}

/**
 * One native row per affected file. Counts come from recorded applied diffs;
 * historical successful creations can recover their exact content from input.
 * Failed/stopped calls never turn requested edits into successful diff totals.
 */
export function patchRows(block, cwd) {
  const text = patchText(block)
  const files = patchFiles(text)
  const diffs = diffList(block.meta)
  const settled = 'kind' in block
  if (!files.length) {
    for (const diff of diffs) files.push({ path: diff.path })
  }
  const unique = [...new Map(files.map(file => [identity(file.path, cwd), file])).values()]
  if (!unique.length) return [{ key: 'patch', block, toolName: 'apply_patch' }]
  // Keep a single native error disclosure and the full diagnostic on refusals.
  const selected = block.isError || block.meta?.stopped ? unique.slice(0, 1) : unique
  return selected.map(file => {
    const key = identity(file.path, cwd)
    const applied = diffs.filter(diff => identity(diff.path, cwd) === key
      || file.source && identity(diff.path, cwd) === identity(file.source, cwd))
    if (!applied.length && settled && !block.isError && !block.meta?.stopped
      && file.kind === 'Add' && /\n\*\*\* End Patch\s*$/.test(text)) {
      applied.push({ path: file.path, oldText: null, newText: file.added.length ? `${file.added.join('\n')}\n` : '' })
    }
    const path = applied.find(diff => absolute(diff.path))?.path
      ?? (absolute(file.path) ? file.path : cwd ? `${cwd.replace(/[\\/]$/, '')}/${file.path}` : undefined)
    return { key, toolName: 'edit', block: { ...block,
      // The outer ToolCallTree retains the original parent/child relationship.
      // Render this atomic child's own diff through the root-only native card model.
      parentCallId: undefined, args: fileArgs(block.args, file.path),
      ...(settled ? { meta: { ...block.meta, diffs: applied, ...(path ? { path } : {}) } } : {}) } }
  })
}
