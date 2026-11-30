import assert from 'node:assert/strict';
import test from 'node:test';
import { createChildPromptSetup } from '../lib/agent/prompt-setup.js';
import { NodeAgentRunner } from '../lib/agent/runner.js';
import { createModelSelectionSetup } from '../lib/agent/model-selection.js';
import { createChildToolFilterSetup } from '../lib/agent/child-tool-filter.js';
import { conversationCheckpoint, checkpointContext, restoreChildBindings } from '../lib/orchestrator/checkpoint.js';
import { buildResumedSnapshot, rollbackFromNode } from '../lib/orchestrator/resume.js';
import { reconcileStaleRuns } from '../lib/orchestrator/watchdog.js';
import { OrchestratorRuntime } from '../lib/orchestrator/runtime.js';
import { normalizeRoleNodeData } from '../lib/tools/wf-graph-patch/apply.js';
import { stageLabel } from '../lib/graph/model.js';
import { RunEndpoints } from '../lib/api/runs.js';
import { executeOrgCatalog } from '../lib/tools/wf-org-catalog/tool.js';

class Scope {
    sections = new Map(); contexts = new Map(); listeners = new Set();
    systemPrompt = {
        section: section => { this.sections.set(section.name, section); return () => this.sections.delete(section.name); },
        context: context => { this.contexts.set(context.name, context); return () => this.contexts.delete(context.name); },
    };
    on(_name, listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
}
const role = (id, kind = 'agent') => ({ id, kind, position: { x: 0, y: 0 }, data: normalizeRoleNodeData({ label: id, systemPrompt: id === 'lead' ? 'Supervise the workers and review acceptance.' : 'Implement the assigned worker task.', retryLimit: 5, presetId: 'standard' }) });
const stage = (id, kind) => ({ id, kind, position: { x: 0, y: 0 }, data: { label: stageLabel(kind, 'mode1') } });
function flowOf() {
    return { id: 'flow-test', name: 'Recovery workflow', mode: 'mode1', revision: 1, description: 'Keep supervising pending implementation.',
        nodes: [stage('start', 'start'), role('lead', 'parent'), role('worker'), stage('end', 'end')],
        lines: [{ id: 'a', source: 'start', target: 'worker', sourceHandle: 'flow-out', targetHandle: 'flow-in' }, { id: 'b', source: 'worker', target: 'end', sourceHandle: 'flow-out', targetHandle: 'flow-in' }] };
}
function previous(flow = flowOf()) {
    return { id: 'old-run', flowId: flow.id, flowName: flow.name, sessionId: 'root', mode: 'mode1', status: 'interrupted', startedAt: '2026-01-01T00:00:00Z', endedAt: '2026-01-01T00:00:02Z',
        nodes: flow.nodes.map(node => ({ nodeId: node.id, status: node.id === 'worker' ? 'fail' : node.id === 'start' ? 'ok' : 'pending', attempts: node.id === 'worker' ? 2 : 0, startedAt: null, endedAt: null,
            output: node.id === 'worker' ? 'Partial implementation exists.' : '', outputSummary: node.id === 'worker' ? 'Review pending' : '',
            ...(node.id === 'worker' ? { childId: 'original-worker', childSignature: 'original-signature', turns: [{ startedAt: null, endedAt: null, stopReason: 'interrupt', outputSummary: 'partial evidence' }] } : {}) })),
        runtime: { callCount: 8, attempts: [['worker', 2]], loopCounters: [['review-loop', 3]] },
        decisions: [{ id: 'decision', sourceNodeId: 'start', targetNodeId: 'worker', lineId: 'a', evidence: 'accepted plan' }],
        checkpoint: { version: 1, capturedAt: '2026-01-01T00:00:01Z', conversations: [conversationCheckpoint('root', journal())] },
    };
}
function journal() {
    return [
        { type: 'todo/write', seq: 0, data: { todos: [{ content: 'Review current implementation', status: 'in_progress' }] } },
        { type: 'team/member', seq: 1, data: { teamId: 'root', member: { id: 'original-worker', name: 'engineer', phase: 'active' } } },
        { type: 'team/task', seq: 2, data: { teamId: 'root', task: { id: 'task-1', revision: 4, subject: 'Implement', status: 'in_progress', ownerId: 'original-worker' } } },
        { type: 'team/message/queued', seq: 3, data: { teamId: 'root', message: { id: 'message-1', senderId: 'root', targetId: 'original-worker', content: [{ type: 'text', text: 'Check existing artifacts before continuing.' }] } } },
        { type: 'agent/inbox/spliced', seq: 4, data: { target: 'next-turn', start: 0, inserted: [{ id: 'queued-question', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Keep the previous settings.' }] }] } },
    ];
}
function harness() {
    const flow = flowOf(), prev = previous(flow), writes = [], delivered = [], dispatched = [];
    const root = { id: 'root', status: 'idle', ctx: new Scope() };
    const deps = {
        store: { getWorkflow: async () => flow, listRuns: async () => [structuredClone(prev)], getRun: async () => structuredClone(prev),
            async saveRun(snapshot) { writes.push(structuredClone(snapshot)); } },
        agents: { available: () => true, getRootAgent: () => root, getChildAgent: () => null,
            followupRoot(_root, message) { assert.ok(writes.length > 0, 'must persist before waking the parent'); delivered.push(message); },
            captureSessionState: async id => conversationCheckpoint(id, id === 'root' ? journal() : [{ type: 'user/message', seq: 0, data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Continue the original worker assignment.' }] } }]),
        },
        runner: { async startNodeTask(input) { dispatched.push(input); return { childId: 'original-worker', created: false, childSignature: 'original-signature' }; } },
        promptSetup: createChildPromptSetup(), resolveRolePrompt: async node => node.data.systemPrompt,
        config: { outputFullLimit: 10000, documentTextLimit: 1000, retryLimitDefault: 5, runIdleTimeoutMs: 0 },
        now: () => Date.parse('2026-01-01T00:00:05Z'), newRunId: () => 'resumed-run',
        logger: { info() {}, warn() {}, error() {} },
    };
    const runtime = new OrchestratorRuntime(deps);
    return { runtime, deps, flow, prev, root, writes, delivered, dispatched };
}

test('rebinds the same Session role/context into a replacement Agent scope', () => {
    const setup = createChildPromptSetup(), before = new Scope(), after = new Scope();
    let context = 'original tasks';
    const state = { systemPrompt: 'Supervisor', injectSystemPrompt: true, injectToolSections: true, runtimeContext: () => context };
    setup.bindParent(before, state, 'same-session');
    setup.bindParent(after, state, 'same-session');
    assert.equal(before.sections.size, 0); assert.equal(before.listeners.size, 0); assert.equal(before.contexts.size, 0);
    assert.equal(after.sections.get('visual-workflow:prompt').text(), 'Supervisor');
    context = 'updated task revision';
    assert.equal(after.contexts.get('visual-workflow:run-state').text(), context);
    assert.equal(after.contexts.get('visual-workflow:run-state').required, true);
    setup.bindParent(after, { ...state, systemPrompt: 'Updated supervisor' }, 'same-session');
    assert.equal(after.sections.size, 1); assert.equal(after.listeners.size, 1);
});

test('native journal checkpoint preserves task revisions, owners, messages, queue removals and assignments', () => {
    const events = journal();
    events.push({ type: 'team/message/delivered', seq: 5, data: { teamId: 'root', messageId: 'message-1' } });
    events.push({ type: 'team/task', seq: 6, data: { teamId: 'root', task: { ...events[2].data.task, revision: 5, status: 'completed' } } });
    events.push({ type: 'team/task', seq: 7, data: { teamId: 'other-root', task: { id: 'foreign-task' } } });
    events.push({ type: 'agent/inbox/spliced', seq: 8, data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] } });
    const state = conversationCheckpoint('root', events);
    assert.equal(state.team.tasks.length, 1); assert.equal(state.team.tasks[0].revision, 5);
    assert.equal(state.team.tasks[0].ownerId, 'original-worker'); assert.equal(state.team.messages[0].delivered, true);
    assert.equal(state.inbox['next-turn'].length, 0); assert.equal(state.todos[0].status, 'in_progress');
    state.team.tasks[0].revision = 100;
    assert.equal(events[6].data.task.revision, 5, 'checkpoint must be detached from native data');
});

test('failed context registration leaves no stale binding and a retry can install the role', () => {
    const setup = createChildPromptSetup(), ctx = new Scope();
    const original = ctx.systemPrompt.context;
    ctx.systemPrompt.context = () => { throw new Error('registration refused'); };
    const state = { systemPrompt: 'Supervisor', injectSystemPrompt: true, injectToolSections: true, runtimeContext: () => 'saved state' };
    assert.throws(() => setup.bindParent(ctx, state, 'root'), /registration refused/);
    assert.equal(ctx.sections.size, 0); assert.equal(ctx.listeners.size, 0);
    ctx.systemPrompt.context = original; setup.bindParent(ctx, state, 'root');
    assert.equal(ctx.sections.get('visual-workflow:prompt').text(), 'Supervisor');
    assert.equal(ctx.contexts.get('visual-workflow:run-state').text(), 'saved state');
});

test('instance catalog exposes the current-session recovery snapshot without falling back to another session', async () => {
    const flow = flowOf(), snapshot = previous(flow), calls = [];
    const host = { getActiveRunFlow: async id => id === 'root' ? flow : null,
        getActiveRunSnapshot: id => { calls.push(id); return structuredClone(snapshot); } };
    const result = await executeOrgCatalog(host, { ids: ['instance'] }, 'root');
    assert.equal(result.assets[0].runSnapshot.checkpoint.conversations[0].team.tasks[0].revision, 4);
    assert.deepEqual(calls, ['root']);
    const other = await executeOrgCatalog(host, { ids: ['instance'] }, 'other');
    assert.equal(other.assets[0].available, false); assert.equal(other.assets[0].runSnapshot, undefined);
    assert.deepEqual(calls, ['root']);
});

test('resume preserves incomplete work, budgets, decision evidence and pending communication without changing the old run', () => {
    const flow = flowOf(), prev = previous(flow);
    const resumed = buildResumedSnapshot({ prev, flow, runId: 'new', sessionId: 'root', mode: 'mode1' });
    const worker = resumed.nodes.find(node => node.nodeId === 'worker');
    assert.equal(resumed.resumeFromNodeId, 'worker', 'unconnected supervisor must not become the execution target');
    assert.equal(worker.status, 'pending'); assert.equal(worker.attempts, 2); assert.equal(worker.output, 'Partial implementation exists.');
    assert.equal(worker.turns.length, 1); assert.equal(worker.childId, 'original-worker');
    assert.deepEqual(resumed.runtime, prev.runtime); assert.deepEqual(resumed.decisions, prev.decisions);
    assert.equal(resumed.checkpoint.conversations[0].team.tasks[0].revision, 4);
    resumed.checkpoint.conversations[0].todos[0].status = 'completed';
    assert.equal(prev.checkpoint.conversations[0].todos[0].status, 'in_progress');
    rollbackFromNode({ snapshot: resumed, flow, targetNodeId: 'worker' });
    assert.equal(resumed.nodes.find(node => node.nodeId === 'worker').attempts, 0);
    assert.equal(resumed.decisions.length, 0, 'rollback invalidates only affected branch decisions');
});

test('restart reconciliation records prior running state and retains full checkpoint', async () => {
    const prev = previous(); prev.status = 'running'; prev.nodes[2].status = 'running';
    let saved;
    await reconcileStaleRuns({ listAllRuns: async () => [prev], saveRun: async value => { saved = value; } });
    assert.equal(saved.status, 'interrupted'); assert.equal(saved.nodes[2].recovery.previousStatus, 'running');
    assert.deepEqual(saved.checkpoint, prev.checkpoint); assert.equal(saved.nodes[2].output, prev.nodes[2].output);
});

test('panel recovery rebuilds the supervisor, persists board state and dispatches the original worker', async () => {
    const h = harness();
    await h.runtime.resumeRun({ sessionId: 'root', flowId: h.flow.id });
    const text = h.root.ctx.sections.get('visual-workflow:prompt').text();
    assert.match(text, /Supervise the workers/); assert.match(text, /不亲自代做成员任务/);
    assert.match(h.delivered[0].content[0].text, /仅编排/);
    const context = h.root.ctx.contexts.get('visual-workflow:run-state').text();
    assert.match(context, /task-1/); assert.match(context, /queued-question/); assert.match(context, /original-worker/);
    const entry = h.runtime.activeRunForSession('root');
    assert.equal(entry.callCount, 8); assert.equal(entry.loopCounters.get('review-loop'), 3);
    assert.equal(h.runtime.childMetaFor('original-worker').nodeId, 'worker');
    const result = await h.runtime.wfRunNode({ sessionId: 'root' }, { nodeId: 'worker' });
    assert.equal(result.childId, 'original-worker'); assert.equal(h.dispatched[0].resumeChildId, 'original-worker');
    assert.equal(result.attempt, 3); assert.equal(entry.callCount, 9);
});

test('workflow continuation retains the previous failure in its notice', async () => {
    const h = harness();
    await h.runtime.resumeRun({ sessionId: 'root', flowId: h.flow.id, continuationFailure: { message: 'Provider error', code: 'PROVIDER_ERROR' } });
    assert.deepEqual(h.delivered[0].source.failure, { message: 'Provider error', code: 'PROVIDER_ERROR' });
});

test('interrupting the parent conversation then starting from panel continues the same run without duplicate workers', async () => {
    const h = harness(); await h.runtime.resumeRun({ sessionId: 'root', flowId: h.flow.id });
    const entry = h.runtime.activeRunForSession('root'); entry.snapshot.nodes[2].status = 'running';
    h.deps.agents.getChildAgent = () => ({ status: 'running' });
    const api = new RunEndpoints({}, { orchestrator: h.runtime, store: h.deps.store });
    const continued = await api.run({ sessionId: 'root', flowId: h.flow.id });
    assert.equal(continued.runId, entry.snapshot.id); assert.equal(continued.continued, true);
    assert.equal(h.runtime.runs.size, 1); assert.equal(h.dispatched.length, 0);
    assert.equal(entry.inflight.has('original-worker'), true); assert.equal(h.delivered.length, 2);
    h.root.status = 'running';
    await assert.rejects(api.run({ sessionId: 'root', flowId: h.flow.id }), error => error.code === 'WF_ROOT_BUSY');
    assert.equal(h.delivered.length, 2);
});

test('role or checkpoint failure refuses to wake a default parent', async () => {
    for (const failure of ['role', 'checkpoint']) {
        const h = harness();
        if (failure === 'role') h.deps.promptSetup.bindParent = () => { throw new Error('cannot register role'); };
        else h.deps.store.saveRun = async () => { throw new Error('disk unavailable'); };
        await assert.rejects(h.runtime.resumeRun({ sessionId: 'root', flowId: h.flow.id }), error => error.code === (failure === 'role' ? 'WF_PARENT_CONFIG_FAILED' : 'WF_CHECKPOINT_FAILED'));
        assert.equal(h.delivered.length, 0); assert.equal(h.runtime.runs.size, 0);
    }
});

test('checkpoint restores live worker bindings honestly and bounds model context without truncating persisted data', () => {
    const h = harness(), snapshot = buildResumedSnapshot({ prev: h.prev, flow: h.flow, runId: 'new', sessionId: 'root', mode: 'mode1' });
    const entry = { snapshot, baseFlow: h.flow, inflight: new Set() };
    restoreChildBindings(h.runtime, entry);
    assert.equal(entry.inflight.size, 0); assert.equal(snapshot.nodes[2].status, 'pending');
    h.deps.agents.getChildAgent = () => ({ status: 'running' }); restoreChildBindings(h.runtime, entry);
    assert.equal(entry.inflight.has('original-worker'), true); assert.equal(snapshot.nodes[2].status, 'running');
    snapshot.checkpoint.conversations[0].lastTask = 'x'.repeat(50000);
    assert.ok(checkpointContext(snapshot).length < 33000);
    assert.equal(snapshot.checkpoint.conversations[0].lastTask.length, 50000);
});

test('event bursts coalesce while an update during persistence still gets a final checkpoint', async () => {
    const h = harness(); await h.runtime.resumeRun({ sessionId: 'root', flowId: h.flow.id });
    const entry = h.runtime.activeRunForSession('root');
    let captures = 0, release, started;
    const writing = new Promise(resolve => { started = resolve; });
    h.runtime.persistWarn = async () => {
        captures++;
        if (captures === 1) { started(); await new Promise(resolve => { release = resolve; }); }
    };
    const first = h.runtime.requestCheckpoint(entry);
    for (let i = 0; i < 50; i++) assert.equal(h.runtime.requestCheckpoint(entry), first);
    await writing;
    h.runtime.requestCheckpoint(entry); release(); await first;
    assert.equal(captures, 2, 'a busy write must retain the last task/message change without one write per event');
});

test('cold node reuse addresses the saved child and mounts composition before native sendMessage', async () => {
    const flow = flowOf(), root = { id: 'root' }, promptSetup = createChildPromptSetup(), modelSelection = createModelSelectionSetup();
    const deliveries = []; let creates = 0;
    const subagents = { getProvider: () => ({}), async startActivation() { creates++; return { childId: 'existing' }; },
        async sendMessage(parent, id) { assert.equal(parent, root); assert.ok(promptSetup.peekPending()?.systemPrompt.includes('worker task')); deliveries.push(id); } };
    const runner = new NodeAgentRunner({
        store: { getWorkflow: async () => flow }, agents: () => ({ get: id => id === 'root' ? root : null }),
        subagents: () => subagents, teams: () => null, promptSetup, modelSelection, toolFilter: createChildToolFilterSetup(),
        toolsView: { visibleToolNames: async () => [], agentToolNames: async () => [], presetToolNames: async () => [] },
        react: { setLimit() {}, consumeReactCapped: () => false },
    });
    const input = { sessionId: 'root', flowId: flow.id, node: flow.nodes[2], mode: 'mode1', blocks: [{ type: 'text', text: 'Continue saved task' }], signal: new AbortController().signal };
    const first = await runner.ensureNodeChild(input);
    runner.nodeChildren.clear(); // emulate a fresh host; the child is absent from the registry
    const result = await runner.startNodeTask({ ...input, resumeChildId: 'existing', resumeChildSignature: first.childSignature });
    assert.equal(result.childId, 'existing'); assert.equal(creates, 1); assert.deepEqual(deliveries, ['existing']);
});
