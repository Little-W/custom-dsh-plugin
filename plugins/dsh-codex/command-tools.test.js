import { test } from 'node:test'
import assert from 'node:assert/strict'
import { commandToolChanges, codeToolChanges } from './command-tools.js'
import { commandRowBlock } from './command-row-model.js'

function definition(name) {
  const fields = name === 'bash' ? { command:{type:'string'}, description:{type:'string'} } : { code:{type:'string'}, description:{type:'string'} }
  return { name, description:name === 'bash' ? 'Execute. Provide `description` before `command` in the arguments. Done.' : 'Takes two required arguments: `code`, the program, and `description`, a short summary of what the program does.',
    parameters:{type:'object',properties:fields,required:[name === 'bash' ? 'command' : 'code','description'],additionalProperties:false},
    async execute(args) { return args }, presentCall(args) { return args }, presentResult(args) { return args } }
}

test('command execution requires only the command and presents its exact contents', async () => {
  const native=definition('bash'), original=native.parameters
  const changes=commandToolChanges(native, () => ({}), (_ctx,_args,_exec,next) => next())
  assert.deepEqual(changes.parameters.required,['command'])
  assert.deepEqual(original.required,['command','description'])
  assert.doesNotMatch(changes.description,/Provide `description`/)
  assert.equal((await changes.execute({command:'pwd && ls -la'}, {})).description,'pwd && ls -la')
  assert.equal(changes.presentCall({command:'pwd',description:'short name'}).description,'pwd')
  assert.equal(changes.presentResult({command:'pwd',description:'short name'},{}).description,'pwd')
})

test('code execution does not require a separate description', async () => {
  const changes=codeToolChanges(definition('run_code'))
  assert.deepEqual(changes.parameters.required,['code'])
  assert.doesNotMatch(changes.description,/two required arguments/)
  assert.deepEqual(await changes.execute({code:'return 2'},{}),{code:'return 2',description:'Run code'})
})

test('command rows show streamed and historical commands without altering stored calls', () => {
  const input={kind:'tool-result', call:{name:'bash',argsRaw:JSON.stringify({command:'pwd && ls',description:'List files'})}, args:{text:name=>({command:'pwd && ls',description:'List files'})[name],has:()=>true,complete:()=>true}}
  const rendered=commandRowBlock(input)
  assert.equal(rendered.args.text('description'),'pwd && ls')
  assert.equal(JSON.parse(rendered.call.argsRaw).description,'pwd && ls')
  assert.equal(JSON.parse(input.call.argsRaw).description,'List files')
  const preparing={phase:'preparing',argsRaw:'{"command":"pwd',args:{text:name=>name==='command'?'pwd':undefined,has:()=>false,complete:()=>false}}
  assert.equal(commandRowBlock(preparing).args.text('description'),'pwd')
})

test('client delegates command rendering to the native row with the command as the title', async () => {
  const { readFile } = await import('node:fs/promises')
  const { runInNewContext } = await import('node:vm')
  let client
  const react={createElement:(component,props)=>({component,props}),Fragment:'fragment',useMemo:fn=>fn()}
  runInNewContext(await readFile(new URL('./client.js',import.meta.url),'utf8'),{window:{__ModuleLoader__:{load:registration=>{client=registration.factory(()=>react)}}}})
  const native=()=>{}, entries=[{options:{key:'bash',priority:0},component:native,locale:'conversation'}]
  let cleanup
  const slots={entries:()=>entries,subscribe:()=>()=>{},inject:(_name,fn)=>fn(),register:(options,component)=>{entries.push({options,component});return()=>entries.pop()}}
  client.apply({slots,effect:fn=>{cleanup=fn()}})
  assert.equal(entries.length,2)
  const original={phase:'start',argsRaw:JSON.stringify({command:'pwd',description:'Show directory'}),args:{text:key=>key==='command'?'pwd':'Show directory',has:()=>true,complete:()=>true}}
  const row=entries[1].component({block:original,toolName:'bash'})
  assert.equal(row.component,native)
  assert.equal(row.props.block.args.text('description'),'pwd')
  assert.equal(JSON.parse(row.props.block.argsRaw).description,'pwd')
  assert.equal(JSON.parse(original.argsRaw).description,'Show directory')
  cleanup();assert.equal(entries.length,1)
})
