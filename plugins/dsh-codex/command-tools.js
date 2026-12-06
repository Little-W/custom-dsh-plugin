function normalizedArgs(args, fallback) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args
  return { ...args, description: typeof args.description === 'string' && args.description.trim() ? args.description : fallback(args) }
}

export function commandToolChanges(tool, getContext, rustBash) {
  if (!tool.parameters?.properties?.command || !tool.parameters?.properties?.description || !Array.isArray(tool.parameters.required)) return undefined
  const execute = tool.execute
  const presentCall = tool.presentCall
  const presentResult = tool.presentResult
  const parameters = { ...tool.parameters, required:tool.parameters.required.filter(key => key !== 'description'),
    properties:{ ...tool.parameters.properties, description:{ type:'string', description:'Legacy field; omit.' } } }
  const fallback = args => typeof args.command === 'string' && args.command.trim() ? args.command : 'Shell command'
  const displayArgs = args => args && typeof args === 'object' ? { ...args, description:fallback(args) } : args
  return {
    parameters,
    description:tool.description.replace('Provide `description` before `command` in the arguments. ', '') + ' Provide the command directly and omit the description.',
    execute(args, exec) { const input=normalizedArgs(args, fallback); return rustBash(getContext(), input, exec, () => execute.call(this, input, exec)) },
    ...(typeof presentCall === 'function' ? { presentCall(args) { return presentCall.call(this, displayArgs(args)) } } : {}),
    ...(typeof presentResult === 'function' ? { presentResult(args, result) { return presentResult.call(this, displayArgs(args), result) } } : {})
  }
}

export function codeToolChanges(tool) {
  if (!tool.parameters?.properties?.code || !tool.parameters?.properties?.description || !Array.isArray(tool.parameters.required)) return undefined
  const execute=tool.execute, presentCall=tool.presentCall, presentResult=tool.presentResult
  const input=args => normalizedArgs(args, () => 'Run code')
  return {
    parameters:{ ...tool.parameters, required:tool.parameters.required.filter(key => key !== 'description'), properties:{ ...tool.parameters.properties, description:{ type:'string', description:'Legacy field; omit.' } } },
    description:tool.description.replace(/Takes two required arguments: `code`, ([\s\S]*?), and `description`, a short summary of what the program does\./, 'Takes `code`, $1.') + ' Omit the description.',
    execute(args, exec) { return execute.call(this, input(args), exec) },
    ...(typeof presentCall === 'function' ? { presentCall(args) { return presentCall.call(this, input(args)) } } : {}),
    ...(typeof presentResult === 'function' ? { presentResult(args, result) { return presentResult.call(this, input(args), result) } } : {})
  }
}
