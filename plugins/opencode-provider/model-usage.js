const percent = value => typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : null

export function codexUsage(value) {
  const groups = (value?.rateLimits ?? []).flatMap(limit => {
    const windows = (limit.windows ?? []).flatMap(item => {
      const remainingPercent = percent(item.remainingPercent)
      if (remainingPercent === null) return []
      const hours = typeof item.windowSeconds === 'number' ? item.windowSeconds / 3600 : null
      const label = hours === 168 ? '每周限额' : hours ? `${Math.round(hours * 10) / 10} 小时限额` : '当前限额'
      return [{ label, remainingPercent, resetAt: typeof item.resetsAt === 'number' ? item.resetsAt * 1000 : null }]
    })
    return windows.length ? [{ title: limit.name || limit.id || 'Codex', windows }] : []
  })
  return { groups, ...(value?.planType ? { plan: value.planType } : {}), ...(!groups.length ? { message: '暂时没有用量数据。' } : {}) }
}
