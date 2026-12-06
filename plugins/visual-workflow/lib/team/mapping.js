import { randomUUID } from 'node:crypto';
import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { validateFlow, checkGraphInvariants } from '../graph/index.js';
import { stageLabel } from '../graph/model.js';
import { normalizeRoleNodeData, applyRoleNodeCreateDefaults } from '../tools/wf-graph-patch/apply.js';
import { readTeamDirectory } from './directory.js';

const settingsPath = host => join(host.config.dataDir, 'team-mapping-model.json');
export async function readMappingSettings(host) {
  try { const value = JSON.parse(await readFile(settingsPath(host), 'utf8')); return { provider: String(value.provider || ''), model: String(value.model || '') }; }
  catch (error) { if (error.code === 'ENOENT') return { provider: '', model: '' }; throw error; }
}
export async function saveMappingSettings(host, value) {
  const provider = String(value?.provider ?? '').trim(), model = String(value?.model ?? '').trim();
  if (!provider || !model || provider.length > 256 || model.length > 256) throw Error('请选择生成工作流所用的模型');
  await mkdir(host.config.dataDir, { recursive: true });
  const path = settingsPath(host), temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify({ provider, model }), { mode: 0o600 });
  await rename(temp, path);
  return { provider, model };
}

export function buildMappedFlow(team, answer) {
  let payload;
  try { payload = JSON.parse(answer.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')); } catch { throw Error('模型未返回有效的工作流数据'); }
  if (!Array.isArray(payload.roles) || !Array.isArray(payload.dependencies)) throw Error('模型返回的工作流数据缺少角色或依赖');
  const identities = [team.id, ...team.members.map(item => item.id)];
  if (new Set(identities).size !== identities.length || payload.roles.length !== identities.length || identities.length > 128) throw Error('团队成员数据无效');
  const byId = new Map();
  for (const role of payload.roles) {
    if (!identities.includes(role?.id) || byId.has(role.id) || typeof role.responsibility !== 'string') throw Error('模型返回的角色与团队成员不一致');
    byId.set(role.id, role);
  }
  if (byId.size !== identities.length) throw Error('模型未涵盖全部团队成员');
  const idFor = new Map(identities.map((id, index) => [id, `role-${index}`]));
  const nodes = [{ id:'start', kind:'start', position:{x:40,y:80}, data:{label:stageLabel('start','mode1')} }, ...identities.map((id,index) => {
    const member = index === 0 ? {name:'父智能体'} : team.members[index - 1];
    const text = byId.get(id).responsibility.trim().slice(0, 8000);
    return { id:idFor.get(id), kind:index === 0 ? 'parent' : 'agent', position:{x:260 + (index % 4) * 260,y:80 + Math.floor(index / 4) * 190}, data:{ ...normalizeRoleNodeData(applyRoleNodeCreateDefaults({label:member.name, systemPrompt:text || member.description || '', retryLimit:0})), teamSessionId:id } };
  }), {id:'end',kind:'end',position:{x:1400,y:80},data:{label:stageLabel('end','mode1')}}];
  const links = new Set();
  for (const dep of payload.dependencies) {
    if (!idFor.has(dep?.from) || !idFor.has(dep?.to) || dep.from === dep.to || dep.to === team.id) throw Error('模型返回了无效的成员依赖');
    links.add(`${idFor.get(dep.from)}\n${idFor.get(dep.to)}`);
  }
  const incoming = new Set([...links].map(value => value.split('\n')[1]));
  for (const id of identities.slice(1)) if (!incoming.has(idFor.get(id))) links.add(`role-0\n${idFor.get(id)}`);
  const outgoing = new Set([...links].map(value => value.split('\n')[0]));
  for (const id of identities) if (!outgoing.has(idFor.get(id))) links.add(`${idFor.get(id)}\nend`);
  links.add('start\nrole-0');
  const lines = [...links].map((value,index) => { const [source,target] = value.split('\n'); return {id:`edge-${index}`,source,target,sourceHandle:'flow-out',targetHandle:'flow-in'}; });
  const flow={id:`wf-${randomUUID()}`,sessionId:team.id,name:`${team.title} - 团队流程`,description:'根据当前会话团队结构生成的工作流',mode:'mode1',revision:0,nodes,lines,meta:{dataPortsVersion:1}};
  const validation=validateFlow(flow), errors=checkGraphInvariants({flow}).filter(issue=>issue.level==='error');
  if (!validation.ok || errors.length) throw Error(`生成的工作流未通过结构检查：${[...(validation.issues||[]),...errors].map(item=>item.message).slice(0,4).join('；')}`);
  return flow;
}

export async function mapTeamToWorkflow(ctx, host, sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) throw Error('请选择团队会话');
  const model = await readMappingSettings(host);
  if (!model.provider || !model.model) throw Error('请先在插件设置中选择用于生成工作流的模型');
  const llm=ctx.get('llm'); if (!llm?.stream) throw Error('模型服务不可用');
  const data=await readTeamDirectory(ctx, sessionId, { cacheDir: host.config?.dataDir }), team=data.teams.find(item=>item.id===sessionId);
  if (!team) throw Error('没有找到该会话的团队成员');
  const text=JSON.stringify({ session:team.title, members:[{id:team.id,name:'父智能体'}, ...team.members.map(({id,name,description})=>({id,name,description}))], tasks:team.tasks ?? [] });
  let answer='', finished=false;
  for await (const chunk of llm.stream({ ...model, system:'根据提供的团队成员和任务信息整理工作流。仅输出 JSON，格式为 {"roles":[{"id":"成员ID","responsibility":"职责"}],"dependencies":[{"from":"成员ID","to":"成员ID"}]}。每个成员恰好出现一次；只使用提供的成员 ID，父智能体没有前驱，依赖必须无环。没有依据的依赖不要编造。', messages:[{role:'user',content:[{type:'text',text}]}], maxTokens:4096, signal:AbortSignal.timeout(90000) })) {
    if (chunk.type === 'text-delta') { answer+=chunk.text; if (answer.length>100000) throw Error('模型输出过长'); }
    if (chunk.type === 'finish') { if (chunk.reason?.kind === 'error' || chunk.reason?.kind === 'aborted' || chunk.reason?.kind === 'max-tokens') throw Error(chunk.reason?.failure?.message || '模型未完成工作流生成'); finished=true; }
  }
  if (!finished) throw Error('模型未完成工作流生成');
  const flow=buildMappedFlow(team,answer);
  return host.store.saveWorkflow(flow,sessionId,{expectedRevision:0});
}
