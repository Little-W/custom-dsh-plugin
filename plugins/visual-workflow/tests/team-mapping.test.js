import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildMappedFlow, readMappingSettings, saveMappingSettings, mapTeamToWorkflow } from '../lib/team/mapping.js';
import { FlowStore } from '../lib/storage/flow-store.js';

const team={id:'root',title:'团队',members:[{id:'a',name:'开发',description:'开发功能'},{id:'b',name:'审查',description:'检查结果'}]};
const plan=JSON.stringify({roles:[{id:'root',responsibility:'协调'},{id:'a',responsibility:'开发'},{id:'b',responsibility:'检查'}],dependencies:[{from:'a',to:'b'}]});
test('model plan produces a valid flow with the original members',()=>{
 const flow=buildMappedFlow(team,plan);
 assert.equal(flow.nodes.length,5);assert.equal(flow.sessionId,'root');assert.ok(flow.lines.some(line=>line.source==='role-1'&&line.target==='role-2'));
});
test('invalid model plans are rejected before saving',()=>{
 assert.throws(()=>buildMappedFlow(team,'not json'),/有效/);
 assert.throws(()=>buildMappedFlow(team,JSON.stringify({roles:[{id:'other',responsibility:''}],dependencies:[]})),/成员/);
 const cyclic=JSON.stringify({roles:JSON.parse(plan).roles,dependencies:[{from:'a',to:'b'},{from:'b',to:'a'}]});
 assert.throws(()=>buildMappedFlow(team,cyclic),/结构检查/);
});
test('uses the selected model and persists a new validated workflow',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'wf-map-'));let request;
 const store=new FlowStore(dir);await store.init();const host={config:{dataDir:dir},store};
 const persistence={async list(){return [{header:{id:'root'}}]},async open(){return {async read(){return {events:team.members.map(member=>({type:'team/member',data:{member}}))}},async close(){}}}};
 const llm={async *stream(opts){request=opts;yield {type:'text-delta',text:plan};yield {type:'finish',reason:{kind:'stop'}}}};
 const ctx={get(name){return name==='llm'?llm:name==='sessionPersistence'?persistence:undefined}};
 try {assert.deepEqual(await readMappingSettings(host),{provider:'',model:''});await saveMappingSettings(host,{provider:'p',model:'m'});const value=await mapTeamToWorkflow(ctx,host,'root');assert.equal(request.provider,'p');assert.equal(request.model,'m');assert.equal(value.sessionId,'root');assert.equal(value.nodes.length,5);const loaded=await store.getWorkflow('root',value.id);assert.equal(loaded.nodes.find(node=>node.data?.label==='开发').data.teamSessionId,'a');assert.equal((await store.listWorkflows('root')).length,1);}
 finally {await rm(dir,{recursive:true,force:true})}
});

test('model errors and invalid graphs do not write a workflow', async () => {
 const dir=await mkdtemp(join(tmpdir(),'wf-map-fail-'));let writes=0;
 const host={config:{dataDir:dir},store:{async saveWorkflow(){writes++}}};
 const persistence={async list(){return [{header:{id:'root'}}]},async open(){return {async read(){return {events:team.members.map(member=>({type:'team/member',data:{member}}))}},async close(){}}}};
 let response='invalid';const llm={async *stream(){yield {type:'text-delta',text:response};yield {type:'finish',reason:{kind:'stop'}}}};
 try {await saveMappingSettings(host,{provider:'p',model:'m'});const ctx={get:name=>name==='llm'?llm:name==='sessionPersistence'?persistence:undefined};await assert.rejects(mapTeamToWorkflow(ctx,host,'root'),/有效/);assert.equal(writes,0);response=JSON.stringify({roles:JSON.parse(plan).roles,dependencies:[{from:'a',to:'b'},{from:'b',to:'a'}]});await assert.rejects(mapTeamToWorkflow(ctx,host,'root'),/结构检查/);assert.equal(writes,0);}
 finally {await rm(dir,{recursive:true,force:true})}
});
