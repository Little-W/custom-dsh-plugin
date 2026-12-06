export function reconcileProviderRecords(previous, discovered, templates, active) {
  const records = [...discovered]
  const known = new Set(records.map(record => record.nativeProviderId))
  for (const id of active) {
    if (known.has(id)) continue
    const prior = previous.find(record => record.nativeProviderId === id)
    if (prior) { records.push(prior); known.add(id); continue }
    const template = templates.find(item => item.info.id === id)
    if (!template) continue
    const models = template.models.filter(model => model.status !== 'deprecated' && model.enabled !== false).map(model => ({
      id: model.id, name: model.name, contextWindow: model.limit?.context, maxInputTokens: model.limit?.input,
      maxOutputTokens: model.limit?.output, inputModalities: model.capabilities?.input ?? ['text'],
      outputModalities: model.capabilities?.output ?? ['text'], reasoningLevels: (model.variants ?? []).map(variant => variant.id),
      toolCall: model.capabilities?.tools, temperature: model.capabilities?.temperature, metadataSource: 'opencode',
    }))
    if (id === 'github-copilot' && models.length && !models.some(model => model.id === 'auto')) {
      models.unshift({ ...models[0], id: 'auto', name: 'Auto', reasoningLevels: [] })
    }
    if (!models.length) continue
    records.push({ name: template.info.name, nativeProviderId: id, model: models[0].id, models, baseUrl: template.info.settings?.baseURL ?? null })
    known.add(id)
  }
  return records
}

export function scheduleProviderRefresh(refresh, { intervalMs = 15000, onError = () => {}, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let stopped = false, timer
  const schedule = () => { if (!stopped) { timer = setTimer(run, intervalMs); timer?.unref?.() } }
  const run = async () => {
    if (stopped) return
    try { await refresh() } catch (error) { onError(error) } finally { schedule() }
  }
  schedule()
  return () => { stopped = true; if (timer !== undefined) clearTimer(timer) }
}
