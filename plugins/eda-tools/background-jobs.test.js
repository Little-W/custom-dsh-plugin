import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { parseSubmittedJob, registerEdaBackgroundJob } from './background-jobs.js';

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'eda-background-'));
  const server = spawn(process.execPath, [new URL('./eda-mcp.js', import.meta.url).pathname], {env: {...process.env, STUDIO_EDA_CONFIG: JSON.stringify({jobsDir: join(home, 'index'), maxConcurrent: 4, commands: {verilator: '/bin/sh'}})}, stdio: ['pipe','pipe','pipe']});
  const pending = new Map(); let next = 0;
  createInterface({input:server.stdout}).on('line', line => { const message = JSON.parse(line); const request = pending.get(message.id); if (request) {pending.delete(message.id); message.error ? request.reject(Error(message.error.message)) : request.resolve(message.result);} });
  const request = (method, params) => new Promise((resolve,reject) => {const id=++next;pending.set(id,{resolve,reject});server.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');});
  await request('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'test',version:'1'}});
  server.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');
  const call = async (name,args) => request('tools/call',{name,arguments:args});
  return {home,call,close:async()=>{server.stdin.end();await new Promise(resolve=>server.once('exit',resolve));await rm(home,{recursive:true,force:true});}};
}
function registry() {let hooks,record;return {start(spec){record=spec;hooks=spec.run({updateProgress(){},append(){}});return 'eda-test';},get hooks(){return hooks;},get record(){return record;}};}

test('actual MCP jobs produce a session-owned completion and preserve the EDA identifier', async () => {
 const f=await fixture();try {const value=await f.call('run',{tool:'verilator',args:['-c','sleep 0.15; printf ok'],workingDirectory:f.home,ownerSessionId:'session-a'});const job=parseSubmittedJob(value,'session-a');const jobs=registry();const id=registerEdaBackgroundJob({registry:jobs,job,owner:'session-a',toolCall:{callId:'call',rootCallId:'call'},intervalMs:20,cancel:()=>f.call('cancel',{jobId:job.id})});assert.equal(id,'eda-test');assert.equal(jobs.record.owner,'session-a');const outcome=await jobs.hooks.done;assert.equal(outcome.status,'completed');assert.equal(JSON.parse(outcome.result).edaJobId,job.id);assert.throws(()=>parseSubmittedJob(value,'session-b'),/owner/);}finally{await f.close();}
});
test('cancelling the background job requests cancellation of the actual EDA process', async () => {
 const f=await fixture();try {const value=await f.call('run',{tool:'verilator',args:['-c','sleep 20'],workingDirectory:f.home,ownerSessionId:'session-a'});const job=parseSubmittedJob(value,'session-a');const jobs=registry();registerEdaBackgroundJob({registry:jobs,job,owner:'session-a',intervalMs:20,cancel:()=>f.call('cancel',{jobId:job.id})});jobs.hooks.cancel();const result=await jobs.hooks.done;assert.equal(result.status,'killed');assert.equal(JSON.parse(result.result).status,'cancelled');}finally{await f.close();}
});
test('actual failed EDA processes report failed status', async () => {
 const f=await fixture();try {const value=await f.call('run',{tool:'verilator',args:['-c','exit 7'],workingDirectory:f.home,ownerSessionId:'session-a'});const job=parseSubmittedJob(value,'session-a');const jobs=registry();registerEdaBackgroundJob({registry:jobs,job,owner:'session-a',intervalMs:20,cancel:()=>{}});const result=await jobs.hooks.done;assert.equal(result.status,'failed');assert.equal(JSON.parse(result.result).exitCode,7);}finally{await f.close();}
});
