import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import * as Codex from './index.js'

test('native and PTC executors accept commands without descriptions', { skip: !process.env.DSH_RUST_HOST_DIR }, async t => {
  const host = createRequire(join(process.env.DSH_RUST_HOST_DIR, 'package.json'))
  const load = async name => import(pathToFileURL(host.resolve(name)).href)
  const [{Context}, {default:SystemPrompt}, {default:Tools}, {default:Subprocess}, {default:Fs}, {default:Sandbox}, {default:Shell}, Bash, Native, Ptc, {default:NodePtc}] = await Promise.all([
    '@deepseek-ai/cordis','@deepseek-ai/dsh-system-prompt','@deepseek-ai/dsh-tools','@deepseek-ai/dsh-subprocess-local',
    '@deepseek-ai/dsh-fs-local','@deepseek-ai/dsh-sandbox-local','@deepseek-ai/dsh-bash-sandbox','@deepseek-ai/dsh-tool-bash',
    '@deepseek-ai/dsh-tool-executor-native','@deepseek-ai/dsh-tool-executor-ptc','@deepseek-ai/dsh-ptc-runtime-node'
  ].map(load))
  const ctx=new Context(), fibers=[]
  for (const plugin of [SystemPrompt,Tools,Subprocess,Fs,Sandbox]) fibers.push(await ctx.plugin(plugin,{}))
  const root=process.cwd()
  ctx.provide('shellEnv',{collect:()=>({})})
  ctx.provide('workingDirectory',{ensure:async()=>root})
  ctx.provide('sandboxPolicy',{defaultMode:'workspace-write',resolve:()=>({mode:'workspace-write',workspaceRoot:root})})
  for (const plugin of [Shell,Bash,NodePtc]) fibers.push(await ctx.plugin(plugin,{}))
  let executor=await ctx.plugin(Native)
  const codex=await ctx.plugin(Codex)
  let codexDisposed=false
  t.after(async()=>{if(!codexDisposed)await codex.dispose();await executor.dispose();for(const fiber of fibers.reverse())await fiber.dispose()})
  const run=async(name,args)=> (await ctx.tools.execute({calls:[{type:'tool-call',id:'test',name,arguments:JSON.stringify(args)}],signal:new AbortController().signal})).results[0].result
  assert.ok(!ctx.tools.schemas().find(tool=>tool.name==='bash').parameters.required.includes('description'))
  let result=await run('bash',{command:'pwd && ls -la'})
  assert.equal(result.isError,false,JSON.stringify(result))
  assert.match(JSON.stringify(result),/package\.json/)
  assert.equal(ctx.tools.get('bash').presentCall({command:'pwd',description:'summary'}).description,'pwd')
  await executor.dispose();executor=await ctx.plugin(Ptc)
  const selected=ctx.tools.selectExecutor(), schema=selected.describe(ctx.tools.definitions()).schemas[0]
  assert.ok(!schema.parameters.required.includes('description'))
  assert.doesNotMatch(selected.renderSdk(ctx.tools.definitions()),/two required arguments|description: "Show current directory"/)
  result=await run('run_code',{code:'return await tools.bash({command:"pwd && ls -la"})'})
  assert.equal(result.isError,false,JSON.stringify(result))
  assert.match(JSON.stringify(result),/package\.json/)
  const removeGuard=ctx.on('tools/pre-execute',async (call,next)=>call.name==='bash'?{kind:'deny',reason:'Command denied'}:next())
  const blocked=await run('run_code',{code:'return await tools.bash({command:"pwd"})'})
  removeGuard()
  assert.equal(blocked.isError,true)
  assert.match(JSON.stringify(blocked),/Command denied/)
  await codex.dispose();codexDisposed=true
  assert.ok(ctx.tools.schemas().find(tool=>tool.name==='bash').parameters.required.includes('description'))
  assert.ok(ctx.tools.selectExecutor().describe(ctx.tools.definitions()).schemas[0].parameters.required.includes('description'))
})
