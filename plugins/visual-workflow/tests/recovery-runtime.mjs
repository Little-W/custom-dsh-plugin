// Isolated native runtime for crash/restart regression; never opens Desktop data.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { FlowStore } from '../lib/storage/flow-store.js';
import { OrchestratorRuntime } from '../lib/orchestrator/runtime.js';
import { reconcileStaleRuns } from '../lib/orchestrator/watchdog.js';
import { CordisAgentHost } from '../lib/agent/agents-host.js';
import { NodeAgentRunner } from '../lib/agent/runner.js';
import { createChildPromptSetup } from '../lib/agent/prompt-setup.js';
import { createModelSelectionSetup } from '../lib/agent/model-selection.js';
import { createChildToolFilterSetup } from '../lib/agent/child-tool-filter.js';
import { normalizeRoleNodeData } from '../lib/tools/wf-graph-patch/apply.js';
import { stageLabel } from '../lib/graph/model.js';

const [mode, directory] = process.argv.slice(2);
const grouped = process.env.DSH_RECOVERY_GROUPED === '1';
const entry = process.env.DSH_WORKFLOW_TEST_ENTRY;
const resources = entry.slice(0, entry.indexOf('/app.asar/'));
const { registerHostModuleFallback } = await import(pathToFileURL(resources + '/host-module-fallback.mjs').href);
registerHostModuleFallback(entry);
const require = createRequire(entry), load = name => import(pathToFileURL(require.resolve('@deepseek-ai/' + name)).href);
const { Context } = await load('cordis');
const { LlmAdapter, createUserMessage } = await load('dsh-llm');
const { SessionId } = await load('dsh-session');
const ctx = new Context();
ctx.on('agent/error', ({ error }) => { process.stderr.write(`native agent error: ${String(error)}\n`); });
ctx.on('tools/result', (_exec, result) => { if (result.isError) process.stderr.write(`native tool error: ${JSON.stringify(result.error)}\n`); });
for (const name of ['dsh-llm', 'dsh-session', 'dsh-session-projection', 'dsh-system-prompt', 'dsh-tools', 'dsh-tool-executor-native', 'dsh-agent']) {
    const plugin = await load(name); await ctx.plugin(plugin.default ?? plugin);
}
ctx.provide('workingDirectory', { get: session => session.header.cwd ?? directory,
    ensure: async agent => agent.session.header.cwd ?? directory, set: async (_agent, path) => path });
for (const [name, config] of [['dsh-session-persistence-jsonl', { root: join(directory, 'sessions') }],
    ['dsh-session-query', {}], ['dsh-agent-loop', { agents: [] }], ['dsh-subagent', {}],
    ['dsh-subagent-spawn-in-process', { providerName: 'spawn' }], ['dsh-experimental-agent-team', {}]]) {
    const plugin = await load(name); await ctx.plugin(plugin.default ?? plugin, config);
}
if (grouped) { const plugin = await load('dsh-experimental-tool-agent-team'); await ctx.plugin(plugin.default ?? plugin); }
const until = async predicate => {
    const end = Date.now() + 10000;
    while (!predicate()) { if (Date.now() > end) throw new Error('native recovery condition timed out'); await new Promise(resolve => setTimeout(resolve, 5)); }
};
let rootCalls = 0;
class Adapter extends LlmAdapter {
    async resolveModel(provider, model) { return { provider, id: model, name: model }; }
    async *stream(options) {
        const all = JSON.stringify([options.systemPrompt, options.messages]);
        const system = JSON.stringify(options.messages.filter(message => message.role === 'system'));
        if (!system.includes('Persistent workflow role')
            && (all.includes('CHILD_WORKER_HOLD') || all.includes('REVIEWER_HOLD'))) {
            if (grouped && system.includes('CHILD_WORKER_HOLD')) {
                assert.ok(!system.includes('没有 team_task_create'), 'native teammate must not receive the ordinary-child tool boundary');
                assert.ok((options.tools ?? []).some(tool => tool.name === 'team_task_list'), 'native member must retain task-board tools');
            }
            yield { type: 'block-start', index: 0, blockType: 'text' };
            await new Promise((resolve, reject) => {
                if (options.signal.aborted) reject(options.signal.reason);
                else options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
            });
        } else if (++rootCalls === 1) {
            assert.match(system, /不亲自代做成员任务/);
            yield { type: 'block-start', index: 0, blockType: 'tool-call' };
            yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'dispatch-' + mode, name: 'wf_run_node', arguments: '{"nodeId":"worker"}' } };
            yield { type: 'finish', reason: { kind: 'tool-calls' } };
        } else yield { type: 'finish', reason: { kind: 'stop' } };
    }
}
ctx.llm.registerAdapter(['recovery-test'], new Adapter());
const prompt = createChildPromptSetup(), selection = createModelSelectionSetup(), filter = createChildToolFilterSetup();
const react = { setLimit() {}, drop() {}, consumeReactCapped: () => false, contribution: () => () => {} };
const store = new FlowStore(join(directory, 'workflow'));
const agentHost = new CordisAgentHost(ctx);
if (process.env.DSH_RECOVERY_DEBUG) {
    const capture = agentHost.captureSessionState.bind(agentHost);
    agentHost.captureSessionState = async id => {
        const began = Date.now();
        try { return await capture(id); }
        finally { if (Date.now() - began > 100) process.stderr.write(`capture ${id}: ${Date.now() - began}ms\n`); }
    };
}
const runner = new NodeAgentRunner({ store, agents: () => ctx.agents, subagents: () => ctx.subagents,
    teams: () => ctx.agentTeams, promptSetup: prompt, modelSelection: selection, toolFilter: filter, react,
    teamMemberLimit: 10,
    toolsView: { visibleToolNames: async () => [], presetToolNames: async () => [], agentToolNames: async () => [],
        agentToolNamesSync: () => ctx.tools.schemas(ctx.agents.get('root')).map(tool => tool.name) },
});
const runtime = new OrchestratorRuntime({ store, agents: agentHost, runner, promptSetup: prompt, modelSelection: selection,
    resolveRolePrompt: async node => node.data.systemPrompt,
    config: { retryLimitDefault: 5, outputFullLimit: 10000, documentTextLimit: 1000, runIdleTimeoutMs: 0 },
    logger: { info() {}, warn() {}, error() {} },
});
// Use the production host's publication/checkpoint handlers without starting
// its unrelated embedding, database, scheduler or web services.
const { VisualWorkflowHost } = await import('../lib/visual-workflow-host.js');
const host = Object.assign(Object.create(VisualWorkflowHost.prototype), { orchestrator: runtime, runner,
    childPrompt: prompt, modelSelection: selection, childToolFilter: filter, reactGuard: react,
    childPromptStates: new Map(), childScopeDisposers: new Map(), _disposed: false });
ctx.on('agent/created', payload => host.onAgentCreated(payload));
ctx.on('agent/disposed', payload => host.onAgentDisposed(payload));
ctx.on('session/event', (session, event) => host.checkpointSessionEvent(session, event));
ctx.tools.register({ name: 'wf_run_node', description: 'Native workflow dispatch regression',
    parameters: { type: 'object', properties: { nodeId: { type: 'string' } }, required: ['nodeId'] },
    output: { schema: { type: 'object', additionalProperties: true }, render: value => [{ type: 'text', text: JSON.stringify(value) }] },
    execute: (args, exec) => runtime.wfRunNode({ sessionId: exec.agent.id }, args, exec.signal),
});
const message = text => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] });
if (mode === 'seed') {
    const role = (id, kind = 'agent') => ({ id, kind, position: { x: 0, y: 0 }, data: normalizeRoleNodeData({ label: id,
        systemPrompt: kind === 'parent' ? 'Supervise and review.' : 'CHILD_WORKER_HOLD: implement the assigned task.', retryLimit: 5 }) });
    const stage = (id, kind) => ({ id, kind, position: { x: 0, y: 0 }, data: { label: stageLabel(kind, 'mode1') } });
    const flow = await store.saveWorkflow({ id: 'flow-native', name: 'Native restart', description: 'Delegate implementation and preserve assignments.', mode: 'mode1', revision: 0,
        nodes: [stage('start', 'start'), role('lead', 'parent'),
            { ...role('worker'), data: { ...role('worker').data, ...(grouped ? { groupId: 'team' } : {}) } },
            ...(grouped ? [{ id: 'team', kind: 'group', data: { label: 'Team', memberIds: ['worker'], collabPrompt: 'Preserve assignments and review before acceptance.' } }] : []), stage('end', 'end')],
        lines: [{ id: 'a', source: 'start', target: grouped ? 'team' : 'worker', sourceHandle: 'flow-out', targetHandle: 'flow-in' }, { id: 'b', source: grouped ? 'team' : 'worker', target: 'end', sourceHandle: 'flow-out', targetHandle: 'flow-in' }],
    }, 'root', { expectedRevision: 0 });
    const root = await ctx.agentLoop.create(SessionId('root'), { provider: 'recovery-test', model: 'scripted' }, { cwd: directory });
    const reviewer = await ctx.agentTeams.spawnTeammate(root, { name: 'reviewer', description: 'Review pending implementation', context: 'fresh', provider: 'spawn', prompt: [{ type: 'text', text: 'REVIEWER_HOLD' }], signal: new AbortController().signal });
    let task = await ctx.agentTeams.createTask(root, { subject: 'Review implementation', description: 'Keep original acceptance criteria.' });
    task = await ctx.agentTeams.updateTask(root, { taskId: task.id, expectedRevision: task.revision, action: 'reassign', owner: 'reviewer' });
    const started = await runtime.startRun({ sessionId: root.id, flowId: flow.id });
    await until(() => runtime.activeRunForSession('root')?.snapshot.nodes.find(node => node.nodeId === 'worker')?.childId && root.status === 'idle');
    const workerId = runtime.activeRunForSession('root').snapshot.nodes.find(node => node.nodeId === 'worker').childId;
    root.session.append('todo/write', { todos: [{ content: 'Review the workers before acceptance', status: 'in_progress' }] });
    const worker = ctx.agents.get(workerId);
    worker.session.append('todo/write', { todos: [{ content: 'Continue existing implementation', status: 'in_progress' }] });
    root.send(message('Do not change the saved acceptance criteria.'), 'next-turn', false);
    await ctx.agentTeams.sendMessage(root, { target: 'reviewer', content: [{ type: 'text', text: 'Pending handoff must survive restart.' }], signal: new AbortController().signal });
    await runtime.persistCheckpoint(runtime.activeRunForSession('root'));
    process.send({ ok: true, runId: started.runId, workerId, reviewerId: reviewer.member.id, taskId: task.id, revision: task.revision });
    setInterval(() => {}, 1000); // killed by the test without graceful cleanup
} else {
    const before = (await store.listRuns('flow-native', 'root'))[0];
    const workerId = before.nodes.find(node => node.nodeId === 'worker').childId;
    await reconcileStaleRuns(store);
    const { agent: root } = await ctx.agents.resume({ resumeSessionId: 'root' });
    const tasksBefore = ctx.agentTeams.listTasks(root);
    assert.equal(tasksBefore[0].ownerName, 'reviewer');
    const revision = tasksBefore[0].revision;
    const originalMembers = ctx.agentTeams.listMembers(root).map(member => member.id);
    if (grouped) {
        // Restore by native member messaging before any wf_run_node call. This
        // exercises host recovery without an ALS prompt left by the runner.
        await runtime.resumeRun({ sessionId: 'root', flowId: 'flow-native', silent: true });
        const member = ctx.agentTeams.listMembers(root).find(item => item.id === workerId);
        assert.ok(member, 'the workflow worker must be an original native teammate');
        await ctx.agentTeams.sendMessage(root, { target: member.name, content: [{ type: 'text', text: 'Continue the existing assignment.' }], signal: new AbortController().signal });
        await runtime.continueActiveRun({ sessionId: 'root', flowId: 'flow-native' });
    } else await runtime.resumeRun({ sessionId: 'root', flowId: 'flow-native' });
    await until(() => rootCalls >= 2 && runtime.activeRunForSession('root')?.snapshot.nodes.find(node => node.nodeId === 'worker')?.status === 'running');
    const current = runtime.activeRunForSession('root');
    assert.equal(current.snapshot.nodes.find(node => node.nodeId === 'worker').childId, workerId);
    const worker = ctx.agents.get(workerId);
    assert.ok(worker, 'cold resume must restore the original worker identity');
    assert.ok(worker.session.snapshotEvents().some(event => event.type === 'todo/write' && event.data.todos[0]?.content === 'Continue existing implementation'));
    assert.equal(ctx.agentTeams.listTasks(root)[0].revision, revision);
    assert.deepEqual(ctx.agentTeams.listMembers(root).map(member => member.id), originalMembers);
    const reviewerId = ctx.agentTeams.listMembers(root).find(member => member.name === 'reviewer').id;
    const reviewer = await ctx.sessionQuery.observeSession(reviewerId);
    try {
        assert.ok(reviewer.events.some(event => ['user/message', 'agent/inbox/spliced'].includes(event.type)
            && JSON.stringify(event.data).includes('Pending handoff must survive restart.')), 'pending native handoff must remain in the same member journal');
    } finally { reviewer[Symbol.dispose](); }
    assert.ok(root.session.snapshotEvents().some(event => event.type === 'user/message' && event.data.content?.some(block => block.text === 'Do not change the saved acceptance criteria.')));
    process.send({ ok: true, workerId, boardPreserved: true, roleRestored: true, delegatedAfterRestart: true });
    // Test data is disposable; exit after the assertions, without draining a
    // deliberately hanging scripted child or changing its accepted inbox.
    process.exit(0);
}
