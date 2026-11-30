/** OpenCode's protocol reports the embedded runtime version, not the DSH plugin version. */
export const OPENCODE_PLUGIN_VERSION = '0.1.20'
export const OPENCODE_APP = Object.freeze({ name: 'agent-studio-dsh', version: '2.2.5', channel: 'embedded' })

export function openCodeRequestHeaders(sessionId, attribution = {}) {
  const headers = new Headers(attribution)
  headers.set('User-Agent', `opencode/${OPENCODE_APP.channel}/${OPENCODE_APP.version}/${OPENCODE_APP.name}`)
  headers.set('x-opencode-client', OPENCODE_APP.name)
  headers.set('x-dsh-opencode-plugin-version', OPENCODE_PLUGIN_VERSION)
  for (const name of ['x-opencode-session-id', 'x-opencode-session', 'x-session-affinity', 'X-Session-Id']) headers.set(name, sessionId)
  return Object.fromEntries(headers)
}
