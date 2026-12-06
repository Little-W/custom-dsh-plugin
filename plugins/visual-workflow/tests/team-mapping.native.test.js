import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FlowStore } from '../lib/storage/flow-store.js';
import { saveMappingSettings,mapTeamToWorkflow } from '../lib/team/mapping.js';
const runtime=process.env.DSH_TEST_RUNTIME;
test('Desktop native model service generates and stores a workflow', {skip:!runtime},async()=>{
 const require=createRequire(`${runtime}/package.json`), load=name=>import(pathToFileURL(require.resolve(name)).href);
 const {Context}=await load('@deepseek-ai/cordis'), {default:LlmRuntime,LlmAdapter}=await load('@deepseek-ai/dsh-llm');
 const ctx=new Context();await ctx.plugin(LlmRuntime);let request;
 const plan=JSON.stringify({roles:[{id:'root',responsibility:'协调'},{id:'child',responsibility:'开发'}],dependencies:[]});
 class Adapter extends LlmAdapter {async *stream(options){request=options;yield {type:'block-start',index:0,blockType:'text'};yield {type:'text-delta',index:0,text:plan};yield {type:'block-end',index:0,block:{type:'text',text:plan}};yield {type:'finish',reason:{kind:'stop'}}}}
 ctx.llm.registerAdapter(['test-provider'],new Adapter());
 ctx.provide('sessionPersistence',{async list(){return [{header:{id:'root'}}]},async open(){return {async read(){return {events:[{type:'team/member',data:{member:{id:'child',name:'工程师'}}}]}},async close(){}}}});
 const dir=await mkdtemp(join(tmpdir(),'wf-native-map-')),store=new FlowStore(dir);await store.init();const host={config:{dataDir:dir},store};
 try{await saveMappingSettings(host,{provider:'test-provider',model:'test-model'});const flow=await mapTeamToWorkflow(ctx,host,'root');assert.equal(request.model,'test-model');assert.equal(flow.sessionId,'root');assert.equal((await store.getWorkflow('root',flow.id)).nodes.length,4)}finally{await ctx.fiber.dispose();await rm(dir,{recursive:true,force:true})}
});
