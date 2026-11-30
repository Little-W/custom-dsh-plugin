import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createNativeSessionStore, dshGenerationOptions, dshSystemInstructions } from './native-request.js'
import { nativeSessionHistory, nativeSessionInfo } from './native-session-history.js'
import { discoverNativeService } from './native-service.js'

const denyAll = [{ action: '*', resource: '*', effect: 'deny' }]
const bridgeID = 'dsh-model-bridge'

async function installBridge() {
  const directory = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'opencode', 'plugins', bridgeID)
  const source = await readFile(new URL('./native-session-plugin.js', import.meta.url), 'utf8')
  const target = join(directory, 'server.js')
  if (await readFile(target, 'utf8').catch(() => '') === source) return
  await mkdir(directory, { recursive: true, mode: 0o700 })
  // Atomic replacement lets the native plugin watcher see one complete module.
  const temporary = join(directory, `server.${randomBytes(8).toString('hex')}.tmp`)
  try {
    await writeFile(temporary, source, { mode: 0o600 })
    await writeFile(join(directory, 'package.json'), JSON.stringify({ name: bridgeID, private: true, type: 'module', exports: { './server': './server.js' } }), { mode: 0o600 })
    await rename(temporary, target)
  } finally { await rm(temporary, { force: true }) }
}

function queue() {
  const values = []
  let wake
  return {
    push(value) { values.push(value); wake?.(); wake = undefined },
    async next(signal) {
      while (!values.length) {
        signal.throwIfAborted()
        await new Promise((resolve, reject) => {
          const abort = () => { wake = undefined; reject(signal.reason) }
          signal.addEventListener('abort', abort, { once: true })
          wake = () => { signal.removeEventListener('abort', abort); resolve() }
          if (signal.aborted) { signal.removeEventListener('abort', abort); abort() }
        })
      }
      return values.shift()
    },
    drain() { return values.splice(0) },
  }
}

/** SSE payload parser is independent of HTTP chunk boundaries and CRLF framing. */
export async function* nativeEvents(body) {
  const reader = body.getReader(), decoder = new TextDecoder()
  let pending = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      pending += decoder.decode(value, { stream: true })
      let match
      while ((match = /\r?\n\r?\n/.exec(pending))) {
        const frame = pending.slice(0, match.index)
        pending = pending.slice(match.index + match[0].length)
        const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
        if (data) yield JSON.parse(data)
      }
      if (pending.length > 4 * 1024 * 1024) throw new Error('OpenCode SSE frame exceeded 4 MiB')
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
}

/** Native engine owns model IO only. DSH owns every real file/process/tool operation. */
export function createNativeSessionClient({ root, directory, createID, connection = discoverNativeService, install = installBridge }) {
  const anchorID = createNativeSessionStore(join(root, 'dsh-native-engine-sessions.json'), createID)
  const active = new Set(), calls = new Map()
  let ready, serviceKey, server, baseURL, closing = false
  const initialize = async service => {
    if (closing) throw new Error('OpenCode model bridge is closed')
    const urlFor = path => {
      const url = new URL(path, service.origin)
      url.searchParams.set('location[directory]', directory)
      return url
    }
    const request = async (path, method = 'GET', body, signal) => {
      const response = await fetch(urlFor(path), { method, headers: { authorization: service.authorization, 'content-type': 'application/json' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.any([AbortSignal.timeout(20000), ...(signal ? [signal] : [])]) })
      if (!response.ok) {
        const error = new Error(`OpenCode native API HTTP ${response.status} (${path.split('?')[0]}): ${(await response.text()).slice(0, 600)}`)
        error.status = response.status
        throw error
      }
      return response.status === 204 ? undefined : response.json()
    }
    await install()
    for (let attempt = 0; ; attempt++) {
      const plugins = (await request('/api/plugin')).data
      if (plugins.some(plugin => plugin.id === bridgeID && plugin.state.status === 'active')) {
        const status = await request('/api/rpc/dsh.model.bridge/status', 'POST', { input: {} }).catch(() => undefined)
        if (status?.output?.version === 1 && status.output.capabilities?.codeModeTools) break
      }
      if (attempt >= 59) throw new Error('OPENCODE_BRIDGE_UNAVAILABLE: OpenCode 原生工具桥未加载，请检查 OpenCode 插件状态。')
      await delay(250)
    }
    if (closing) throw new Error('OpenCode model bridge is closed')
    if (!server) {
      server = createServer(async (req, res) => {
      try {
        if (req.method !== 'POST' || req.url !== '/tool') { res.writeHead(404).end(); return }
        const chunks = []
        let size = 0
        for await (const chunk of req) {
          size += chunk.length
          if (size > 4 * 1024 * 1024) { res.writeHead(413).end(); return }
          chunks.push(chunk)
        }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        const state = calls.get(body.sessionID)
        const supplied = Buffer.from(req.headers.authorization || ''), expected = Buffer.from(`Bearer ${state?.token ?? ''}`)
        if (!state || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) { res.writeHead(403).end(); return }
        if (!state.names.has(body.name) || typeof body.id !== 'string' || !body.input || typeof body.input !== 'object' || Array.isArray(body.input)) { res.writeHead(400).end(); return }
        if (!state.accepting) { res.writeHead(409).end(); return }
        state.pending.add(res)
        res.on('close', () => state.pending.delete(res))
        state.events.push({ type: 'dsh.tool', data: body })
        // No fabricated result: leave the callback pending until native interruption.
        // DSH's real runner receives and executes the call after this model step ends.
      } catch { if (!res.headersSent) res.writeHead(400).end() }
      })
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
      server.unref()
      baseURL = `http://127.0.0.1:${server.address().port}`
    }
    return { request, urlFor, authorization: service.authorization }
  }
  const get = async signal => {
    // Service restarts may change its port and password. Rediscover between DSH steps.
    const service = await connection(signal), key = service.origin + '\n' + service.authorization
    if (!ready || serviceKey !== key) {
      serviceKey = key
      const next = initialize(service).catch(error => { if (ready === next) ready = undefined; throw error })
      ready = next
    }
    return ready
  }

  return {
    async *stream(options, selected, messages) {
      if (closing) throw new Error('OpenCode model bridge is closed')
      const control = new AbortController()
      active.add(control)
      const signal = AbortSignal.any([control.signal, ...(options.signal ? [options.signal] : [])])
      let client, childID, token, pump
      const events = queue(), sse = new AbortController()
      try {
        signal.throwIfAborted()
        client = await get(signal)
        signal.throwIfAborted()
        const catalog = (await client.request('/api/model', 'GET', undefined, signal)).data
        const live = catalog.find(model => model.providerID === selected.ref.providerID && model.id === selected.ref.id)
        if (!live || live.enabled === false || live.status === 'deprecated' || !live.cost?.length || !live.cost.every(cost => cost.input === 0 && cost.output === 0)) {
          throw new Error('OPENCODE_FREE_MODEL_UNAVAILABLE: 原生目录没有确认此模型免费且可用；不会自动改用付费模型。')
        }
        const parentID = await anchorID(options.sessionId)
        // An archived, inactive parent supplies affinity without retaining stale DSH context.
        await client.request('/api/session', 'POST', { id: parentID, title: 'DSH model transport', location: { directory }, permissions: denyAll }, signal)
        await client.request(`/api/session/${parentID}`, 'PATCH', { archived: true }, signal)
        childID = createID()
        const model = { providerID: selected.ref.providerID, id: selected.ref.id, ...(selected.ref.variant ? { variant: selected.ref.variant } : {}) }
        await client.request('/api/experimental/session/import', 'POST', {
          info: nativeSessionInfo(childID, parentID, directory, model),
          messages: nativeSessionHistory(messages, model, options.tools ?? []), location: { directory },
        }, signal)
        token = randomBytes(32).toString('hex')
        const state = { token, names: new Set((options.tools ?? []).map(tool => tool.name)), events, pending: new Set(), accepting: true }
        calls.set(childID, state)
        const binding = (await client.request('/api/rpc/dsh.model.bridge/bind', 'POST', { input: { sessionID: childID, token, baseURL, tools: options.tools ?? [],
          system: dshSystemInstructions(options), generation: dshGenerationOptions(options, selected) } }, signal)).output
        await client.request(`/api/session/${childID}`, 'PATCH', { permissions: [...denyAll,
          { action: `${binding.namespace}.*`, resource: '*', effect: 'allow' }, { action: 'execute', resource: '*', effect: 'allow' }] }, signal)
        const eventResponse = await fetch(client.urlFor('/api/event'), { headers: { authorization: client.authorization }, signal: AbortSignal.any([signal, sse.signal]) })
        if (!eventResponse.ok || !eventResponse.body) throw new Error(`OpenCode event stream HTTP ${eventResponse.status}`)
        pump = (async () => {
          try {
            for await (const event of nativeEvents(eventResponse.body)) {
              if (event.type === 'server.connected' || event.data?.sessionID === childID) events.push(event)
            }
            events.push({ type: 'dsh.error', error: Object.assign(new Error('OpenCode native event stream closed before completion'), { classification: 'incomplete-stream' }) })
          } catch (error) { if (!sse.signal.aborted) events.push({ type: 'dsh.error', error }) }
        })()
        // Subscription is open before starting the native model operation.
        await client.request(`/api/session/${childID}/prompt`, 'POST', { text: 'Continue the active DSH request using the imported conversation and current DSH instructions. Do not repeat completed operations merely to recreate state.' }, signal)
        const blocks = new Map()
        let nextIndex = 0, finish = 'stop', streamed = false
        const close = function* () {
          for (const block of blocks.values()) if (!block.closed) {
            block.closed = true
            yield { type: 'block-end', index: block.index, block: { type: block.type, text: block.text } }
          }
        }
        const render = function* (event) {
          const data = event.data
          if (event.type === 'session.step.started') streamed = false
          if (event.type === 'session.step.streamed') streamed = true
          const match = /^session\.(text|reasoning)\.(started|delta|ended)$/.exec(event.type)
          if (match) {
            // Native ordinals are counted separately for text and reasoning.
            const key = `${data.assistantMessageID}:${match[1]}:${data.ordinal}`
            let block = blocks.get(key)
            if (!block) {
              block = { index: nextIndex++, type: match[1], text: '', closed: false }
              blocks.set(key, block)
              yield { type: 'block-start', index: block.index, blockType: block.type }
            }
            const text = match[2] === 'delta' ? data.delta : match[2] === 'ended' && data.text?.startsWith(block.text) ? data.text.slice(block.text.length) : ''
            if (text) { block.text += text; yield { type: `${block.type}-delta`, index: block.index, text } }
            if (match[2] === 'ended' && !block.closed) { block.closed = true; yield { type: 'block-end', index: block.index, block: { type: block.type, text: block.text } } }
          }
          if (event.type === 'session.step.ended' || event.type === 'session.step.failed') {
            if (data.tokens) {
              const u = data.tokens
              yield { type: 'usage', usage: { inputTokens: u.input, outputTokens: u.output + u.reasoning, reasoningTokens: u.reasoning, cacheReadTokens: u.cache.read, cacheWriteTokens: u.cache.write,
                totalTokens: u.input + u.output + u.reasoning + u.cache.read + u.cache.write } }
            }
            if (data.finish === 'length') finish = 'max-tokens'
          }
        }
        for (;;) {
          const event = await events.next(signal), data = event.data
          if (event.type === 'dsh.error') throw event.error
          if (event.type === 'dsh.tool') {
            // Wait for the provider body to settle before handing off parallel calls.
            const batch = [data], deadline = Date.now() + 10000
            while (!streamed && Date.now() < deadline) {
              await delay(25, undefined, { signal })
              for (const pending of events.drain()) {
                if (pending.type === 'dsh.tool') batch.push(pending.data)
                else if (pending.type === 'dsh.error') throw pending.error
                else yield* render(pending)
              }
            }
            if (!streamed) throw new Error('OpenCode response timeout before the parallel tool-call batch settled')
            await client.request(`/api/session/${childID}/interrupt`, 'POST')
            state.accepting = false
            for (const pending of events.drain()) {
              if (pending.type === 'dsh.tool') batch.push(pending.data)
              else yield* render(pending)
            }
            yield* close()
            for (const call of batch) {
              const index = nextIndex++, args = JSON.stringify(call.input)
              yield { type: 'block-start', index, blockType: 'tool-call' }
              yield { type: 'tool-call-delta', index, id: call.id, name: call.name, argumentsDelta: args }
              yield { type: 'block-end', index, block: { type: 'tool-call', id: call.id, name: call.name, arguments: args } }
            }
            yield { type: 'finish', reason: { kind: 'tool-calls' } }
            return
          }
          yield* render(event)
          if (event.type === 'session.execution.failed') { const error = new Error(data.error.message); Object.assign(error, data.error); throw error }
          if (event.type === 'session.execution.interrupted') throw Object.assign(new Error(`OpenCode native step interrupted (${data.reason})`),
            ['shutdown', 'inactivity'].includes(data.reason) ? { classification: 'incomplete-stream' } : {})
          if (event.type === 'session.execution.succeeded') {
            yield* close()
            if (![...blocks.values()].some(block => block.type === 'text' && block.text.trim())) {
              if (finish !== 'max-tokens') throw new Error('EMPTY_RESPONSE: OpenCode returned no visible answer or DSH tool call')
            }
            yield { type: 'finish', reason: { kind: finish } }
            return
          }
        }
      } finally {
        sse.abort()
        if (client && childID) {
          await client.request(`/api/session/${childID}/interrupt`, 'POST').catch(() => {})
          const state = calls.get(childID)
          if (state) { state.accepting = false; for (const response of state.pending) response.destroy(); calls.delete(childID) }
          if (token) await client.request('/api/rpc/dsh.model.bridge/unbind', 'POST', { input: { sessionID: childID, token } }).catch(() => {})
          await client.request(`/api/session/${childID}`, 'DELETE').catch(() => {})
        }
        await pump
        active.delete(control)
      }
    },
    async close() {
      closing = true
      for (const control of active) control.abort(new Error('OpenCode provider closed'))
      if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) }
    },
  }
}
