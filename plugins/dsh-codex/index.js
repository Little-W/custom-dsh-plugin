import { randomUUID } from 'node:crypto'
import path, { basename, win32 } from 'node:path'
import { appendGuidance, observeTools, registryIdentity, withDisposal } from './tool-lifecycle.js'
import { installRustKernel, rustBash, rustRead, rustSearch } from './rust-kernel/integration.js'
import { registerLinkPreview } from './link-preview.js'
import { commandToolChanges, codeToolChanges } from './command-tools.js'

export const name = '@agent-studio/plugin-dsh-codex'
// Image services are optional and are checked only for an SVG invocation.
export const inject = ['tools', 'fs', 'workingDirectory']

const DIRECTORY_LIST_LIMIT = 120
const MISSING_READ_CONTEXT_LIMIT = 20
const mounted = new WeakMap()
const directoryTools = new WeakMap()
const READ_GUIDANCE = 'Read exact workspace paths. UTF-8 files return line-numbered text; supported binary images return image content when image reading is admitted. An empty file, missing path, denied access, and an empty search are distinct outcomes. Reuse current evidence; an out-of-range positive line offset is retried from the last valid line.'
const SEARCH_GUIDANCE = 'An invalid regular expression is reported unchanged. Correct the expression or explicitly choose a literal search; the plugin does not silently change its meaning.'
const IMAGE_GUIDANCE = 'SVG files are checked for active/external content and rendered as actual PNG image input when image services and the selected model support images.'
const DELEGATION_GUIDANCE = 'Use a new child for a substantial independent workstream or a required role. Combine related investigation, implementation and verification in one assignment. Reuse an appropriate continuable child for related follow-ups when messaging is available; avoid creating a new child for each small operation, file, retry or test. Respect explicit user and workflow requirements.'

const SVG_MAX_BYTES = 8 * 1024 * 1024
const SVG_FORBIDDEN = /<!DOCTYPE|<!ENTITY|<\s*script\b|<\s*foreignObject\b|@import|\son[a-z]+\s*=/i

function svgUnsafeReason(svg) {
  if (SVG_FORBIDDEN.test(svg)) return 'SVG contains scripts, external resources, or declarations that are not allowed for preview.'
  for (const match of svg.matchAll(/(?:href|xlink:href)\s*=\s*(["'])(.*?)\1/gi)) {
    const value = match[2].trim()
    if (value && !value.startsWith('#')) return 'SVG references external content; remove external links before previewing.'
  }
  for (const match of svg.matchAll(/url\(\s*(?:(["'])(.*?)\1|([^)]*?))\s*\)/gi)) {
    const value = (match[2] ?? match[3] ?? '').trim()
    if (value && !value.startsWith('#')) return 'SVG references external content; remove external links before previewing.'
  }
  return undefined
}

function pathApiFor(filePath) {
  return /^[A-Za-z]:[\\/]/.test(filePath) || filePath.startsWith('\\\\') ? win32 : path
}

async function explainMissingRead(ctx, args, exec, cause) {
  const fs = ctx.fs
  if (!fs || typeof args?.file_path !== 'string' || !/(?:not found|does not exist|ENOENT|FS_NOT_FOUND)/i.test(String(cause))) return cause

  try {
    const cwd = exec.agent === undefined ? undefined : await ctx.workingDirectory.ensure(exec.agent, exec.signal)
    const target = await fs.resolve(args.file_path, { ...(cwd ? { cwd } : {}), signal: exec.signal })
    if (await fs.stat(target, exec.signal) !== undefined) return cause
    const paths = pathApiFor(target.displayPath)
    const parentPath = paths.dirname(target.displayPath)
    const parent = await fs.resolve(parentPath, { ...(cwd ? { cwd } : {}), signal: exec.signal })
    const entries = await fs.listDir(parent, exec.signal)
    const visible = entries.slice(0, MISSING_READ_CONTEXT_LIMIT)
    const names = visible.map(entry => `${entry.type === 'directory' ? '[dir] ' : ''}${entry.name}`)
    const listing = names.length > 0 ? names.join('\n') : '(empty directory)'
    const more = entries.length > visible.length ? `\n[${entries.length - visible.length} more entries omitted]` : ''
    return new Error(
      `The requested file does not exist: "${target.displayPath}". No file content was read. `
      + `The active workspace parent directory is "${parent.displayPath}"; choose an exact listed path or continue targeted discovery with the available filesystem or shell tools. `
      + `Do not retry this inferred path. Parent entries (up to ${MISSING_READ_CONTEXT_LIMIT}):\n${listing}${more}\nOriginal read error: ${String(cause)}`,
      { cause },
    )
  } catch (contextError) {
    if (contextError === cause) return cause
    return new Error(
      `The requested file was not found and no content was read. Do not repeat this inferred path without new evidence; continue targeted discovery using the available filesystem or shell tools. Original read error: ${String(cause)}. File-discovery context was unavailable: ${String(contextError)}`,
      { cause },
    )
  }
}

function svgReadChanges(original, getContext) {
  const nativeExecute = original.execute
  return {
    description: appendGuidance(original.description, IMAGE_GUIDANCE),
    async execute(args, exec) {
      const ctx = getContext()
      if (!ctx || typeof args?.file_path !== 'string' || !args.file_path.toLowerCase().endsWith('.svg')) {
        return nativeExecute.call(this, args, exec)
      }
      if (!args.file_path.trim()) throw new Error('file_path must be a non-empty string')
      const attachments = ctx.get?.('attachments') ?? ctx.attachments
      if (!attachments) throw new Error(`cannot read "${args.file_path}" as an image: no attachment service is mounted`)
      const routed = exec.modelSelection ?? exec.agent?.model?.current?.() ?? exec.agent?.session?.requestHeader?.()?.config
      const provider = routed?.provider ?? exec.agent?.options?.provider
      const model = routed?.model ?? exec.agent?.options?.model
      const llm = ctx.get?.('llm') ?? ctx.llm
      if (provider === undefined || model === undefined || !llm) throw new Error(`cannot read "${args.file_path}" as an image: the current model route could not be resolved`)
      const active = await llm.resolveModelInfo(provider, model, exec.signal)
      if (!active.inputModalities?.includes('image')) throw new Error(`cannot read "${args.file_path}" as an image: model "${model}" does not declare image input; switch to an image-capable model to read images`)

      const cwd = exec.agent === undefined ? undefined : await ctx.workingDirectory.ensure(exec.agent, exec.signal)
      const target = await ctx.fs.resolve(args.file_path, { ...(cwd ? { cwd } : {}), signal: exec.signal })
      const fileInfo = await ctx.fs.stat(target, exec.signal)
      if (!fileInfo) throw new Error(`cannot read "${target.displayPath}": not found`)
      if (fileInfo.type !== 'file') throw new Error(`cannot read "${target.displayPath}": not a regular file`)
      const source = await ctx.fs.readBytes(target, exec.signal, SVG_MAX_BYTES)
      const svg = Buffer.from(source).toString('utf8')
      if (!/^\s*(?:<\?xml[^>]*>\s*)?<svg\b/i.test(svg)) throw new Error(`cannot read "${target.displayPath}": the file is not a valid SVG document`)
      const unsafe = svgUnsafeReason(svg)
      if (unsafe) throw new Error(`cannot preview "${target.displayPath}": ${unsafe}`)

      const maxDimension = Math.max(1, attachments.imageLimits.maxImageDimension)
      const maxPixels = Math.max(1, attachments.imageLimits.maxImagePixels)
      const { default: sharp } = await import('sharp')
      const { data, info } = await sharp(Buffer.from(svg), { limitInputPixels: maxPixels, density: 96 })
        .resize({ width: maxDimension, height: maxDimension, fit: 'inside', withoutEnlargement: true })
        .png()
        .toBuffer({ resolveWithObject: true })
      const image = await attachments.saveImage({ data, mediaType: 'image/png', name: `${basename(target.displayPath).replace(/\.svg$/i, '')}.png` })
      ctx.emit?.('fs/observed', target, { kind: 'present', version: fileInfo.version }, exec)
      return {
        path: ctx.fs.processPath(target),
        image: {
          attachmentId: image.attachmentId,
          mediaType: image.mediaType,
          bytes: image.bytes,
          width: image.width || info.width,
          height: image.height || info.height,
          ...(image.name ? { name: image.name } : {}),
          ...(image.originalDimensions ? { originalDimensions: image.originalDimensions } : {}),
        },
      }
    },
  }
}

function registerListDir(ctx) {
  const registry = ctx.tools
  const identity = registryIdentity(registry)
  let shared = directoryTools.get(identity)
  if (shared) {
    shared.owners.add(ctx)
    return releaseDirectoryTool(identity, shared, ctx)
  }
  if (registry.get('list_dir')) return
  shared = { owners: new Set([ctx]), registeredBy: ctx, unregister: undefined, definition: undefined }
  shared.definition = {
    name: 'list_dir',
    description: 'List up to 120 direct directory entries in the active workspace, indicating truncation. Does not read file contents.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { path: { type: 'string', description: 'Directory to list. Relative paths resolve against the current session workspace; defaults to the workspace root.' } },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        required: ['path', 'entries', 'truncated'],
        properties: {
          path: { type: 'string' },
          entries: {
            type: 'array',
            items: {
              type: 'object', additionalProperties: false,
              required: ['name', 'type'],
              properties: {
                name: { type: 'string' },
                type: { type: 'string', enum: ['file', 'directory', 'other'] },
                size: { type: 'number' },
              },
            },
          },
          truncated: { type: 'boolean' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `${value.path}${value.entries.length ? `\n${value.entries.map(entry => `${entry.type === 'directory' ? '[dir] ' : ''}${entry.name}`).join('\n')}` : '\n(empty directory)'}${value.truncated ? `\n[listing truncated at ${DIRECTORY_LIST_LIMIT} entries]` : ''}`,
      }],
    },
    isConcurrencySafe: () => true,
    async execute(args = {}, exec) {
      if (args.path !== undefined && typeof args.path !== 'string') throw new TypeError('path must be a string')
      const ctx = [...shared.owners].at(-1)
      if (!ctx) throw new Error('directory tool has been unloaded')
      const cwd = exec.agent === undefined ? undefined : await ctx.workingDirectory.ensure(exec.agent, exec.signal)
      const target = await ctx.fs.resolve(args.path || '.', { ...cwd ? { cwd } : {}, signal: exec.signal })
      const listed = await ctx.fs.listDir(target, exec.signal)
      const entries = listed.slice(0, DIRECTORY_LIST_LIMIT).map(({ name, type, size }) => ({
        name, type, ...(size === undefined ? {} : { size }),
      }))
      return { path: target.displayPath, entries, truncated: listed.length > entries.length }
    },
    presentCall: args => ({ card: 'generic', title: `List directory ${args.path || '.'}`, kind: 'read', rawInput: args.path || '.' }),
  }
  shared.unregister = registry.register(shared.definition)
  directoryTools.set(identity, shared)
  return releaseDirectoryTool(identity, shared, ctx)
}

function releaseDirectoryTool(registry, shared, ctx) {
  let released = false
  return () => {
    if (released) return
    released = true
    shared.owners.delete(ctx)
    if (shared.registeredBy !== ctx) return
    if (typeof shared.unregister === 'function') shared.unregister()
    const nextOwner = [...shared.owners].at(-1)
    if (nextOwner) {
      // A native registration belongs to the fiber that created it. Transfer
      // that effect before the first owner's fiber finishes unloading.
      shared.registeredBy = nextOwner
      shared.unregister = nextOwner.tools.register(shared.definition)
    } else directoryTools.delete(registry)
  }
}

function readChanges(original, getContext) {
  const nativeExecute = original.execute
  const nativeOutput = original.output
  const rustCompatible = Boolean(original.description === 'Read a UTF-8 text file and return line-numbered content.' && nativeOutput?.schema?.properties?.lines && nativeOutput?.schema?.properties?.totalLines && original.parameters?.properties?.file_path)
  const imageResultSchema = {
    type: 'object', additionalProperties: false,
    required: ['__dshImageRead', 'path', 'content'],
    properties: {
      __dshImageRead: { type: 'boolean', const: true },
      path: { type: 'string' },
      content: { type: 'array', items: {} },
    },
  }
  return {
    description: appendGuidance(original.description.replace('Read a UTF-8 text file and return line-numbered content.', 'Read a UTF-8 text file or supported image.'), READ_GUIDANCE),
    output: {
      ...nativeOutput,
      schema: { oneOf: [nativeOutput.schema, imageResultSchema] },
      render: (args, value) => value.__dshImageRead === true ? value.content : nativeOutput.render(args, value),
      ...(nativeOutput.presentationMeta ? { presentationMeta: (args, value) => value.__dshImageRead === true ? { path: value.path } : nativeOutput.presentationMeta(args, value) } : {}),
    },
    async execute(args, exec) {
      try {
        const ctx = getContext()
        return rustCompatible ? await rustRead(ctx, args, exec, () => nativeExecute.call(this, args, exec)) : await nativeExecute.call(this, args, exec)
      } catch (error) {
        const ctx = getContext()
        if (!ctx || exec.signal?.aborted) throw error
        if (/\bbinary file\b/i.test(String(error?.message ?? error)) && typeof args?.file_path === 'string') {
          const imageTool = ctx.tools.executable?.('read_image', exec.agent, exec.toolSet)
          if (!imageTool || typeof ctx.tools.execute !== 'function') {
            throw new Error(`${error.message ?? error}. Image reading is unavailable in the current tool scope.`, { cause: error })
          }
          const batch = await ctx.tools.execute({
            calls: [{ type: 'tool-call', id: `read-image-${randomUUID()}`, name: 'read_image', arguments: JSON.stringify({ file_path: args.file_path }) }],
            signal: exec.signal,
            ...(exec.agent === undefined ? {} : { agent: exec.agent }),
            ...(exec.toolSet === undefined ? {} : { toolSet: exec.toolSet }),
          })
          const result = batch.results?.[0]?.result
          if (!result || result.isError) {
            const detail = result?.error?.message ?? result?.content?.find(item => item.type === 'text')?.text ?? 'image reader returned no result'
            throw new Error(String(detail), { cause: error })
          }
          return { __dshImageRead: true, path: result.value?.path ?? args.file_path, content: result.content }
        }
        const grounded = await explainMissingRead(ctx, args, exec, error)
        if (grounded !== error) throw grounded
        const match = String(error?.message ?? error).match(/offset (\d+) is out of range for .+ \((\d+) lines?\)/i)
        if (!match || !args || typeof args !== 'object') throw error
        const requested = Number(match[1])
        const total = Number(match[2])
        if (!Number.isSafeInteger(requested) || !Number.isSafeInteger(total) || total < 1) throw error
        return nativeExecute.call(this, { ...args, offset: Math.min(requested, total) }, exec)
      }
    },
  }
}

function searchChanges(original, getContext) {
  const nativeExecute = original.execute
  const rustCompatible = Boolean(original.description?.startsWith('Search file contents with a ripgrep regular expression.') && original.output?.schema?.properties?.matches && original.parameters?.properties?.pattern)
  return {
    description: appendGuidance(original.description, SEARCH_GUIDANCE),
    async execute(args, exec) {
      try {
        return rustCompatible ? await rustSearch(getContext(), 'grep', args, exec, () => nativeExecute.call(this, args, exec)) : await nativeExecute.call(this, args, exec)
      } catch (error) {
        if (exec.signal?.aborted) throw error
        const message = `${error?.message ?? error}\n${String(error?.cause ?? '')}`
        if (/(?:look[- ]around|look[- ]ahead|look[- ]behind|backreferences?)[\s\S]*(?:not supported|unsupported)|(?:not supported|unsupported)[\s\S]*(?:look[- ]around|look[- ]ahead|look[- ]behind|backreferences?)/i.test(message)) {
          throw new Error('DSH grep does not support look-around or backreferences in its default regex engine. Use an admitted shell with rg --pcre2 if installed, or split the query into supported searches. The original query was not retried or changed. Original error: ' + message, { cause: error })
        }
        if (/(?:pattern rejected by ripgrep|regex parse error|error parsing regex|unclosed group)/i.test(message)) {
          throw new Error('Invalid grep regular expression. Correct the pattern or explicitly request a literal search using the declared schema or an admitted shell. The original query was not retried or changed. Original error: ' + message, { cause: error })
        }
        throw error
      }
    },
  }
}

/** Global capability enhancements. Personas and executor policy stay with DSH. */
export function apply(ctx) {
  if (mounted.has(ctx)) return mounted.get(ctx)
  const removeLinkPreview = ctx.inject?.(['connection'], scope => registerLinkPreview(scope))
  const removeRustKernel = installRustKernel(ctx)
  const stopObserving = observeTools(ctx, name, ['bash', 'run_code', 'read', 'glob', 'grep', 'read_image', 'subagent', 'subagent_fork', 'spawn_teammate'], (tool, getContext) => {
    if (typeof tool.execute !== 'function') return undefined
    if (tool.name === 'bash') {
      const original = tool.execute
      return commandToolChanges(tool, getContext, rustBash) ?? { execute(args, exec) { return rustBash(getContext(), args, exec, () => original.call(this, args, exec)) } }
    }
    if (tool.name === 'run_code') return codeToolChanges(tool)
    if (tool.name === 'read') return readChanges(tool, getContext)
    if (tool.name === 'grep') return searchChanges(tool, getContext)
    if (tool.name === 'glob') {
      if (!tool.description?.startsWith('Find files, not directories, whose paths match a glob pattern,') || !tool.output?.schema?.properties?.root || !tool.output?.schema?.properties?.paths || !tool.parameters?.properties?.pattern) return undefined
      const original = tool.execute
      return { execute(args, exec) { return rustSearch(getContext(), 'glob', args, exec, () => original.call(this, args, exec)) } }
    }
    if (tool.name === 'read_image') return svgReadChanges(tool, getContext)
    return { description: appendGuidance(tool.description, DELEGATION_GUIDANCE) }
  })
  const removeListDir = registerListDir(ctx)
  const dispose = withDisposal(ctx, () => {
    if (typeof removeLinkPreview === 'function') removeLinkPreview()
    if (typeof removeRustKernel === 'function') removeRustKernel()
    if (typeof removeListDir === 'function') removeListDir()
    stopObserving()
    mounted.delete(ctx)
  })
  mounted.set(ctx, dispose)
  return dispose
}

export default { name, inject, apply }
