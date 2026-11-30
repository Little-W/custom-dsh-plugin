import { execFile } from 'node:child_process'
import { access, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify, stripVTControlCharacters } from 'node:util'

const execute = promisify(execFile)
const failure = (code, message) => Object.assign(new Error(`${code}: ${message}`), { code })

/** OpenCode service status prints either a local origin or the literal stopped. */
export function parseNativeServiceStatus(stdout) {
  const text = stripVTControlCharacters(String(stdout ?? '')).trim()
  if (text === 'stopped') return null
  let url
  try { url = new URL(text) } catch {
    throw failure('OPENCODE_NATIVE_INVALID', 'OpenCode 未返回有效的本机服务地址。')
  }
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw failure('OPENCODE_NATIVE_INVALID', 'OpenCode 服务地址必须指向本机 HTTP 服务。')
  }
  return url.origin
}

function waitFor(promise, signal) {
  if (!signal) return promise
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

/** Discover on each model step; concurrent callers share one bounded service startup. */
export function createNativeServiceDiscovery({ env = process.env, command = execute } = {}) {
  const starting = new Map()
  const cli = async signal => {
    signal?.throwIfAborted()
    if (env.DSH_OPENCODE_BIN) return env.DSH_OPENCODE_BIN
    const root = join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'ai.opencode.desktop', 'cli')
    const versions = await readdir(root).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error))
    for (const version of versions.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))) {
      const candidate = join(root, version, process.platform === 'win32' ? 'opencode-cli.exe' : 'opencode-cli')
      if (await access(candidate).then(() => true, () => false)) return candidate
    }
    return 'opencode'
  }
  const invoke = async (binary, args, signal, timeout = 10000) => {
    try {
      return (await command(binary, ['service', ...args], { timeout, signal, windowsHide: true, maxBuffer: 1024 * 1024, env })).stdout.trim()
    } catch (error) {
      signal?.throwIfAborted()
      if (error.code === 'ENOENT') throw failure('OPENCODE_NATIVE_REQUIRED', '请安装 OpenCode 2.2.7 或更新版本，或设置 DSH_OPENCODE_BIN 指向其 CLI。')
      throw failure('OPENCODE_NATIVE_UNAVAILABLE', args[0] === 'start'
        ? '无法启动 OpenCode 本机服务，请检查 OpenCode 服务配置和启动日志。'
        : '无法读取 OpenCode 本机服务状态或认证信息，请检查 OpenCode 服务配置。')
    }
  }
  const connect = async (binary, origin, signal) => {
    const password = await invoke(binary, ['get', 'password'], signal)
    if (!password) throw failure('OPENCODE_NATIVE_INVALID', 'OpenCode 本机服务未配置认证密码。')
    return { origin, authorization: 'Basic ' + Buffer.from(`opencode:${password}`).toString('base64') }
  }
  return async signal => {
    const binary = await cli(signal)
    if (starting.has(binary)) return waitFor(starting.get(binary), signal)
    const origin = parseNativeServiceStatus(await invoke(binary, ['status'], signal))
    if (origin) return connect(binary, origin, signal)
    signal?.throwIfAborted()
    if (!starting.has(binary)) {
      const startup = (async () => {
        // service start uses OpenCode's own ensure/ready protocol and returns its origin.
        const started = parseNativeServiceStatus(await invoke(binary, ['start'], undefined, 45000))
        const ready = started ?? parseNativeServiceStatus(await invoke(binary, ['status']))
        if (!ready) throw failure('OPENCODE_NATIVE_UNAVAILABLE', 'OpenCode 本机服务尚未就绪，请检查启动日志。')
        return connect(binary, ready)
      })()
      starting.set(binary, startup)
      void startup.finally(() => { if (starting.get(binary) === startup) starting.delete(binary) }).catch(() => {})
    }
    return waitFor(starting.get(binary), signal)
  }
}

export const discoverNativeService = createNativeServiceDiscovery()
