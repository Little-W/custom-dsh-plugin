function commandArgs(view, command) {
  const target = view ?? {}
  return new Proxy({}, { get(_facade, key) {
    if (key === 'text') return (field, ...rest) => field === 'description' ? command : target.text?.(field, ...rest)
    if (key === 'has' || key === 'complete') return (field, ...rest) => field === 'description' || (target[key]?.(field, ...rest) ?? false)
    const value = Reflect.get(target, key)
    return typeof value === 'function' ? value.bind(target) : value
  } })
}

function commandRaw(raw, command) {
  if (typeof raw !== 'string') return raw
  try {
    const value = JSON.parse(raw)
    if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.command !== 'string') return raw
    return JSON.stringify({ ...value, description:command })
  } catch { return raw }
}

export function commandRowBlock(block) {
  const text = block.args?.text?.('command')
  let command = typeof text === 'string' && text ? text : undefined
  const raw = 'kind' in block ? block.call?.argsRaw : block.argsRaw
  if (!command && typeof raw === 'string') {
    try { const value=JSON.parse(raw); if (typeof value?.command === 'string') command=value.command } catch { command=undefined }
  }
  if (!command) return block
  return {
    ...block, args:commandArgs(block.args, command),
    ...('kind' in block ? block.call ? { call:{ ...block.call, argsRaw:commandRaw(block.call.argsRaw, command) } } : {} : { argsRaw:commandRaw(block.argsRaw, command) })
  }
}
