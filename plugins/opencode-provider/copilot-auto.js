export function createCopilotAutoRouter({ credential, fetcher = fetch, now = Date.now }) {
  const routes = new Map()
  const pending = new Map()
  async function route(options) {
    options.signal?.throwIfAborted()
    const auth = await credential(options.signal)
    if (!auth?.token) throw new Error('请先连接 GitHub Copilot 账户。')
    const base = new URL(auth.baseURL || 'https://api.githubcopilot.com')
    if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) throw new Error('GitHub Copilot 服务地址无效。')
    const key = options.sessionId
    const current = key && routes.get(key)
    if (current && current.account === auth.token && current.base === base.href && current.until > now()) return current
    const existing = key && pending.get(key)
    if (existing) {
      const result = await existing
      options.signal?.throwIfAborted()
      if (result.account === auth.token && result.base === base.href) return result
    }
    const run = (async () => {
      const user = [...(options.messages || [])].reverse().find(message => message.role === 'user')
      const content = user?.content || []
      const prompt = content.filter(part => part.type === 'text').map(part => part.text).join('\n')
      const response = await fetcher(new URL('auto', `${base.href.replace(/\/$/, '')}/`), {
        method: 'POST', signal: options.signal,
        headers: { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json', 'User-Agent': 'opencode/1.0', 'X-GitHub-Api-Version': '2026-08-01', 'Copilot-Integration-Id': 'vscode-chat' },
        body: JSON.stringify({ prompt, ...(content.some(part => part.type === 'image' || part.type === 'image_url') ? { has_image: true } : {}) }),
      })
      if (!response.ok) throw Object.assign(new Error(`GitHub Copilot Auto 请求失败（HTTP ${response.status}）。`), { status: response.status })
      const data = await response.json()
      if (typeof data.selected_model?.id !== 'string' || !data.selected_model.id || typeof data.session_token !== 'string' || !data.session_token || !Number.isFinite(data.expires_at)) throw new Error('GitHub Copilot Auto 返回了无效的模型选择结果。')
      const result = { model: data.selected_model.id, token: data.session_token, until: data.expires_at * 1000 - 300000, account: auth.token, base: base.href }
      if (key && result.until > now()) routes.set(key, result)
      return result
    })()
    if (key) pending.set(key, run)
    try { return await run } finally { if (key && pending.get(key) === run) pending.delete(key) }
  }
  route.currentModel = sessionId => {
    const current = routes.get(sessionId)
    return current && current.until > now() ? current.model : null
  }
  return route
}
