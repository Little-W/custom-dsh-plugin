import { pathToFileURL } from 'node:url'

/** Collect installed tool schemas for connectivity tests; none of their executors are called. */
export async function probeDshTools(resources) {
  const definitions = [], instructions = []
  const ctx = {
    tools: { register(tool) { definitions.push(tool); return () => {} } },
    systemPrompt: { section(section) { if (typeof section.text === 'string') instructions.push(section.text) }, getSectionOrder() { return 1 } },
    get() {}, inject() {}, effect() {}, on() { return () => {} }, fs: {}, shell: {}, logger: { warn() {} },
  }
  for (const [name, options] of [
    ['dsh-tool-fs', { read: true, readImage: false, write: false, edit: false, applyPatch: false }],
    ['dsh-tool-fs-search', { sampleOverCapGlobResults: true, globMaxResults: 300, grepMaxMatches: 200, grepMaxLineBytes: 2000, searchMetaMaxBytes: 262144, rawOutputMaxBytes: 8388608, graceMs: 200, stderrMaxBytes: 4096, timeoutMs: 15000 }],
    ['dsh-tool-bash', {}],
  ]) {
    const plugin = await import(pathToFileURL(`${resources}/app.asar/node_modules/@deepseek-ai/${name}/lib/index.js`).href)
    await plugin.apply(ctx, plugin.Config(options))
  }
  return { tools: definitions.map(({ name, description, parameters }) => ({ name, description, parameters })), instructions }
}
