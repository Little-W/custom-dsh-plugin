import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { WorkflowEndpoints } from '../lib/api/workflows.js';
import { CordisSessionProvider } from '../lib/sessions/session-provider.js';

const context = services => ({ get: name => services[name] });
const registryOf = workspace => ({ get: id => id === workspace.id ? workspace : undefined, list: () => [workspace] });

test('native creation uses workspace identity instead of cwd-only creation', async () => {
    const requests = [];
    const workspace = { id: 'selected', path: '/registered/path' };
    const provider = new CordisSessionProvider(context({
        workspaceRegistry: registryOf(workspace),
        sessionController: { async create(request) { requests.push(request); return { sessionId: 'created' }; } },
    }));
    assert.equal(await provider.createSession({ workspaceId: 'selected', cwd: '/stale/path', agentPreset: 'standard' }), 'created');
    assert.deepEqual(requests, [{ workspaceId: 'selected', agentPreset: 'standard' }]);
    assert.equal('cwd' in requests[0], false, 'the native controller rejects cwd plus workspaceId');
    await provider.createSession({ cwd: workspace.path });
    assert.equal(requests[1].workspaceId, workspace.id, 'path-only scheduler/service calls also attach to registered roots');
    await provider.createSession({ cwd: '/unregistered/path' });
    assert.deepEqual(requests[2], { cwd: '/unregistered/path', agentPreset: 'standard' });
});

test('deleted workspace and native attach errors cannot report successful creation', async () => {
    let calls = 0;
    const services = {
        workspaceRegistry: registryOf({ id: 'selected', path: '/registered/path' }),
        sessionController: { async create() { calls++; throw new Error('native workspace attachment failed'); } },
    };
    const provider = new CordisSessionProvider(context(services));
    await assert.rejects(provider.createSession({ workspaceId: 'deleted' }), /工作区不存在/);
    assert.equal(calls, 0);
    await assert.rejects(provider.createSession({ workspaceId: 'selected' }), /native workspace attachment failed/);
    assert.equal(calls, 1);
});

test('legacy agent factory awaits workspace attachment in both preset paths', async () => {
    for (const withPreset of [true, false]) {
        const created = [], members = [];
        const workspace = { id: 'selected', path: '/registered/path', async attachSession(id) { await new Promise(resolve => setImmediate(resolve)); members.push(id); } };
        const services = {
            workspaceRegistry: registryOf(workspace),
            agents: { async create(options) { created.push(options); await options.setup?.({}); } },
            ...(withPreset ? { agentPresets: { resolve: async () => ({ id: 'standard' }), mount: async () => ({}) } } : {}),
        };
        const provider = new CordisSessionProvider(context(services));
        const id = await provider.createSession({ workspaceId: workspace.id });
        assert.deepEqual(members, [id]);
        assert.equal(created[0].meta.cwd, workspace.path);
        workspace.attachSession = async () => { throw new Error('storage failed'); };
        await assert.rejects(provider.createSession({ workspaceId: workspace.id }), /storage failed/);
    }
});

test('createSession endpoint resolves selected id from registry, rejects deleted entries and keeps cwd inheritance', async t => {
    const path = await mkdtemp(join(tmpdir(), 'workflow-workspace-'));
    t.after(() => rm(path, { recursive: true, force: true }));
    const requests = [];
    const api = new WorkflowEndpoints({}, {
        workspaceRegistry: registryOf({ id: 'selected', path }),
        sessionProvider: { async createSession(request) { requests.push(request); return 'created'; } },
        sessionCwdOf: async () => path,
    });
    assert.deepEqual(await api.createSession({ workspaceId: 'selected', workspacePath: '/stale/client/path', sessionId: 'creator' }), { sessionId: 'created' });
    assert.deepEqual(requests[0], { agentPreset: 'standard', workspaceId: 'selected', cwd: path });
    await assert.rejects(api.createSession({ workspaceId: 'deleted', workspacePath: path }), error => error.code === 'WF_WORKSPACE_NOT_FOUND');
    assert.equal(requests.length, 1);
    await api.createSession({ sessionId: 'creator' });
    assert.deepEqual(requests[1], { agentPreset: 'standard', cwd: path });
    await api.createSession({ workspacePath: path });
    assert.deepEqual(requests[2], { agentPreset: 'standard', cwd: path });
    await assert.rejects(api.createSession({ workspacePath: join(path, 'missing') }));
    assert.equal(requests.length, 3);
});

test('client workspace picker preserves the selected identity through instance creation', async () => {
    const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
    const start = source.indexOf('const createInstanceFromCanvas =');
    const end = source.indexOf('\n\t\t\t/**', start);
    assert.ok(start > 0 && end > start);
    const selected = { id: 'selected', title: 'PicoSoC', directory: '/registered/path', sessionCount: 0 };
    const calls = [], saved = [], errors = [];
    let dialog;
    const state = { currentKind: 'flowTemplate', mode: 'mode1', sessionId: 'creator', workflows: [], services: [], canvas: { nodes: [], edges: [] } };
    const create = runInNewContext(source.slice(start, end) + '\ncreateInstanceFromCanvas;', {
        react: { useCallback: callback => callback }, state,
        isInstanceSourceKind: () => true, instanceSourceOf: () => ({ name: 'selected workflow' }), newSessionOptionsOf: () => ({ newSession: true }),
        EP_LIST_WORKSPACES: 'listWorkspaces', EP_CREATE_SESSION: 'createSession',
        remote: { async call(endpoint, args) { calls.push({ endpoint, args }); return endpoint === 'listWorkspaces' ? [selected] : { sessionId: 'created' }; } },
        dispatch: event => { if (event.confirm) dialog = event.confirm; },
        workflows: { instantiateFromTemplate: (template, sessionId) => ({ ...template, sessionId }), saveWorkflow: async draft => { saved.push(draft); return draft; }, openFlow() {} },
        serviceControl: {}, t: {}, notify() {}, saveCanvas() {},
        handleSaveFailure: error => errors.push(error), toastError: error => errors.push(error),
    });
    await create();
    assert.equal(dialog.kind, 'workspacePicker');
    await dialog.onWorkspaceSelected(dialog.workspaces[0]);
    assert.equal(calls[1].args.workspaceId, selected.id);
    assert.equal(calls[1].args.workspacePath, selected.directory);
    assert.equal(saved[0].sessionId, 'created');
    assert.deepEqual(errors, []);
});

test('instance inspector reads the selected session and separates registry membership from effective cwd', async () => {
    const workspace = { id: 'w', path: '/workspace', title: 'Project', sessionIds: ['instance-session'] };
    const api = new WorkflowEndpoints(context({}), {
        store: { getWorkflow: async (sessionId, id) => id === 'flow' && sessionId === 'instance-session' ? { id, sessionId } : null },
        sessionCwdOf: async id => { assert.equal(id, 'instance-session'); return '/workspace/subdirectory'; },
        workspaceRegistry: registryOf(workspace),
    });
    const result = await api.handle('getInstanceWorkspace', {kind:'workflow',id:'flow',sessionId:'instance-session'});
    assert.equal(result.directory, '/workspace/subdirectory');
    assert.equal(result.workspace.directory, '/workspace');
    assert.equal(result.workspace.title, 'Project');
    await assert.rejects(api.getInstanceWorkspace({kind:'workflow',id:'flow',sessionId:'active-ui-session'}), error => error.status === 404);
    await assert.rejects(api.getInstanceWorkspace({kind:'template',id:'flow',sessionId:'instance-session'}));
});

test('inactive instance reads its latest persisted native directory without loading an agent', async () => {
    const { instanceDirectory } = await import('../lib/sessions/instance-workspace.js');
    let closed = false;
    const ctx = context({ sessionPersistence: { async open(id, mode) {
        assert.equal(id, 'saved'); assert.equal(mode, 'read');
        return { header: {cwd:'/old'}, read: async () => ({events:[{type:'working-directory/change',data:{cwd:'/new'}},{type:'other'}]}), close: async () => { closed = true; } };
    } } });
    assert.equal(await instanceDirectory(ctx, {}, 'saved'), '/new');
    assert.equal(closed, true);
});

function directoryFixture() {
    const root = { id:'root',status:'idle',session:{header:{id:'root',cwd:'/old'}} };
    const child = { id:'child',status:'idle',session:{header:{id:'child',cwd:'/old',origin:'subagent',parentSession:'root'}} };
    const values = new Map([['root','/old'],['child','/child-old']]);
    const calls = [], loaded = new Map([['root',root]]);
    let flushed = 0, activity = [], runs = [];
    const ctx = context({
        agents:{get:id=>loaded.get(id),list:()=>[...loaded.values()]},
        workingDirectory:{get:session=>values.get(session.header.id),async set(agent, directory){calls.push([agent.id,directory]);if(directory==='/denied')throw new Error('sandbox access denied');values.set(agent.id,directory);return directory;}},
        sessionController:{async resolveAgent(id){assert.equal(id,'child');loaded.set(id,child);return {agent:child};}},
        sessionPersistence:{list:async()=>[{header:root.session.header},{header:child.session.header}],flush:async()=>{flushed++;}},
    });
    ctx.waterfall=async()=>activity;
    const host={store:{getWorkflow:async(sessionId,id)=>id==='flow'&&sessionId==='root'?{id,sessionId}:null},orchestrator:{activeRunsForSession:()=>runs},workspaceRegistry:registryOf({id:'selected',path:'/new',sessionIds:[]})};
    return {ctx,host,root,child,values,calls,loaded,setActivity:value=>activity=value,setRuns:value=>runs=value,get flushed(){return flushed;}};
}

test('switch uses native directory owner for root and persisted children, preserving identity and state', async () => {
    const f=directoryFixture();
    const api=new WorkflowEndpoints(f.ctx,f.host);
    const result=await api.handle('setInstanceWorkspace',{kind:'workflow',id:'flow',sessionId:'root',workspaceId:'selected',directory:'/stale'});
    assert.equal(result.sessionId,'root'); assert.equal(result.directory,'/new');
    assert.deepEqual(f.calls,[['root','/new'],['child','/new']]);
    assert.equal(f.flushed,1); assert.equal(f.root.session.header.cwd,'/old');
    assert.equal(result.workspace,null,'changing cwd must not fabricate registry membership');
});

test('running children, background activity, and paused workflow locks block directory changes', async () => {
    for(const setup of [f=>{f.root.status='running';},f=>{f.loaded.set('child',f.child);f.child.status='running';},f=>f.setActivity(['background-job']),f=>f.setRuns([{status:'paused'}])]) {
        const f=directoryFixture();setup(f);
        const api=new WorkflowEndpoints(f.ctx,f.host);
        await assert.rejects(api.setInstanceWorkspace({kind:'workflow',id:'flow',sessionId:'root',directory:'/new'}),error=>error.code==='WF_SESSION_ACTIVE');
        assert.equal(f.calls.length,0);
    }
});

test('native sandbox rejection and invalid instance cannot report a successful switch', async () => {
    const f=directoryFixture();const api=new WorkflowEndpoints(f.ctx,f.host);
    await assert.rejects(api.setInstanceWorkspace({kind:'workflow',id:'flow',sessionId:'other',directory:'/new'}));
    await assert.rejects(api.setInstanceWorkspace({kind:'workflow',id:'flow',sessionId:'root',workspaceId:'deleted'}),error=>error.code==='WF_WORKSPACE_NOT_FOUND');
    assert.equal(f.calls.length,0);
    await assert.rejects(api.setInstanceWorkspace({kind:'workflow',id:'flow',sessionId:'root',directory:'/denied'}),/sandbox access denied/);
    assert.equal(f.values.get('root'),'/old');assert.equal(f.values.get('child'),'/child-old');
});

test('a child failure restores already changed directories using the native owner', async () => {
    const f=directoryFixture();const directories=f.ctx.get('workingDirectory');const set=directories.set;
    directories.set=async(agent,path)=>{if(agent.id==='child'&&path==='/new')throw new Error('child unavailable');return set(agent,path);};
    const api=new WorkflowEndpoints(f.ctx,f.host);
    await assert.rejects(api.setInstanceWorkspace({kind:'workflow',id:'flow',sessionId:'root',directory:'/new'}),/child unavailable/);
    assert.equal(f.values.get('root'),'/old');assert.equal(f.values.get('child'),'/child-old');
});

test('service instances use their own session and running services block a directory switch', async () => {
    const f=directoryFixture();
    f.host.store.getService=async(sessionId,id)=>id==='service'&&sessionId==='root'?{id,sessionId}:null;
    f.host.store.listServices=async()=>[{id:'service',status:'running'}];
    const api=new WorkflowEndpoints(f.ctx,f.host);
    assert.equal((await api.getInstanceWorkspace({kind:'service',id:'service',sessionId:'root'})).directory,'/old');
    await assert.rejects(api.setInstanceWorkspace({kind:'service',id:'service',sessionId:'root',directory:'/new'}),error=>error.code==='WF_SESSION_ACTIVE');
    assert.equal(f.calls.length,0);
    f.host.store.listServices=async()=>[{id:'service',status:'stopped'}];
    assert.equal((await api.setInstanceWorkspace({kind:'service',id:'service',sessionId:'root',directory:'/new'})).directory,'/new');
});
