import assert from 'node:assert/strict';
import test from 'node:test';
import { applyGraphOps, normalizeRoleNodeData } from '../lib/tools/wf-graph-patch/apply.js';
import { executeGraphPatch } from '../lib/tools/wf-graph-patch/tool.js';
import { buildInstanceDetail } from '../lib/tools/wf-org-catalog/build.js';
import { parentPromptVariantOf, buildParentRunPrompt } from '../lib/orchestrator/directive.js';
import { buildNodeBlocks } from '../lib/orchestrator/task-blocks.js';
import { NodeAgentRunner } from '../lib/agent/runner.js';
import { TeamMemberLauncher } from '../lib/agent/member-launcher.js';
import { createChildPromptSetup } from '../lib/agent/prompt-setup.js';
import { createChildToolFilterSetup } from '../lib/agent/child-tool-filter.js';
import { createModelSelectionSetup } from '../lib/agent/model-selection.js';

const role = id => ({ id, kind: 'agent', data: normalizeRoleNodeData({ label: id, systemPrompt: 'ROLE-42', presetId: 'combo-review' }) });
const group = () => ({ id: 'team', kind: 'group', data: { label: 'Team', dynamic: true, maxMembers: 2, memberIds: [], memberRolePrompt: 'TEMPLATE-42', collabPrompt: 'COMM-42' } });
const line = (id, source, target) => ({ id, source, target, sourceHandle: 'flow-out', targetHandle: 'flow-in' });
function flowOf() { return { id: 'tpl-team', name: 'Review', mode: 'mode1', revision: 1,
    nodes: [{ id: 'start', kind: 'start', data: { label: '启动' } }, group(), { id: 'end', kind: 'end', data: { label: '结束' } }],
    lines: [line('a', 'start', 'team'), line('b', 'team', 'end')] }; }

test('dynamic group creation and catalog readback retain its role and limit in both create APIs', () => {
    for (const op of [{ op: 'create_node', node: group() }, { op: 'create_group', groupId: 'team', ...group().data }]) {
        const { doc } = applyGraphOps({ doc: { nodes: [], lines: [] }, scope: 'template', ops: [op] });
        const entry = buildInstanceDetail(doc).nodes[0];
        assert.equal(entry.dynamic, true); assert.equal(entry.maxMembers, 2); assert.equal(entry.memberRolePrompt, 'TEMPLATE-42');
        assert.equal(entry.collabPrompt, 'COMM-42'); assert.deepEqual(entry.memberIds, []);
    }
});

test('an active empty dynamic group keeps a flow-driven parent in hybrid role', () => {
    const flow = flowOf(); flow.nodes.push({ ...role('lead'), kind: 'parent' });
    flow.lines = [line('a', 'start', 'lead'), line('c', 'lead', 'team'), line('b', 'team', 'end')];
    assert.equal(parentPromptVariantOf(flow), 'hybrid');
    flow.lines = [line('a', 'start', 'lead'), line('b', 'lead', 'end')];
    assert.equal(parentPromptVariantOf(flow), 'executor', 'inactive groups do not imply delegation');
});

test('dynamic member materialization is atomic, bounded and carries shared roles and communication', async () => {
    let saved = flowOf(), writes = 0;
    const host = { store: { getFlowTemplate: async () => structuredClone(saved), listToolCombos: async () => [{ id: 'combo-review', tools: ['read'] }],
        async saveFlowTemplate(doc) { writes++; saved = { ...structuredClone(doc), revision: saved.revision + 1 }; return saved; } } };
    const ops = [role('a'), role('b')].map(node => ({ op: 'create_node', node }));
    ops.push({ op: 'set_group_members', groupId: 'team', memberIds: ['a', 'b'] });
    await executeGraphPatch(host, 'root', { scope: 'template', targetId: saved.id, expectRevision: 1, ops });
    assert.equal(writes, 1); assert.equal(saved.nodes.find(n => n.id === 'a').data.groupId, 'team');
    saved.nodes.push({ id: 'shared', kind: 'task', data: { label: 'Group task', content: 'SHARED-42' } });
    saved.lines.push({ id: 'ctx', source: 'shared', target: 'team', sourceHandle: 'ctx-out', targetHandle: 'ctx-in' });
    const task = buildNodeBlocks({ flow: saved, node: saved.nodes.find(n => n.id === 'a'), snapshot: { nodes: [] }, documentTextLimit: 500 })[0].text;
    for (const fact of ['TEMPLATE-42', 'COMM-42', 'SHARED-42', '（parent）', '（b）']) assert.ok(task.includes(fact), fact);
    await assert.rejects(executeGraphPatch(host, 'root', { scope: 'template', targetId: saved.id, expectRevision: 2,
        ops: [{ op: 'create_node', node: role('c') }, { op: 'set_group_members', groupId: 'team', memberIds: ['a', 'b', 'c'] }] }), /groupMemberLimit/);
    assert.equal(writes, 1); assert.equal(saved.nodes.some(n => n.id === 'c'), false);
    const prompt = buildParentRunPrompt({ flow: saved, mode: 'mode1', executor: null, systemLanguage: 'English' });
    for (const fact of ['TEMPLATE-42', 'COMM-42', 'SHARED-42', 'a, b']) assert.ok(prompt.includes(fact), fact);
    assert.equal(prompt.includes('project/modules.json'), false);
});

function runnerHarness(nativeMember = false) {
    const root = { id: 'root' }, masks = [], tools = createChildToolFilterSetup(), prompt = createChildPromptSetup(), selection = createModelSelectionSetup();
    const childCtx = { get: () => ({ restrict(mask) { masks.push(mask); return () => {}; } }) };
    const teams = nativeMember ? { listMembers: () => [{ id: 'member', name: 'wf-n', status: 'inactive' }] } : null;
    const runner = new NodeAgentRunner({ store: { getWorkflow: async () => flowOf(), listToolCombos: async () => [{ id: 'combo-review', tools: ['read'] }] },
        agents: () => ({ get: id => id === 'root' ? root : null }), teams: () => teams, promptSetup: prompt, modelSelection: selection, toolFilter: tools,
        toolsView: { visibleToolNames: async () => ['read', 'bash'], agentToolNames: async () => ['read', 'bash'] },
        subagents: () => ({ getProvider: () => ({}), async startActivation() { tools.contribution(childCtx); return { childId: 'member' }; } }),
        react: { setLimit() {}, consumeReactCapped: () => false } });
    return { runner, masks, tools, childCtx };
}

test('ordinary initial creation mounts and remembers its selected tools before activation', async () => {
    const h = runnerHarness();
    await h.runner.ensureNodeChild({ sessionId: 'root', flowId: 'f', node: role('n'), blocks: [], signal: new AbortController().signal });
    assert.deepEqual(h.masks, [{ allow: ['read'] }]);
    h.tools.restore('member', h.childCtx); assert.deepEqual(h.masks[1], { allow: ['read'] });
});

test('cold composition follows native membership, including group fallback without a Team', async () => {
    for (const official of [true, false]) {
        const h = runnerHarness(official);
        // Match the native member name derived by the actual launcher.
        h.runner.members.memberStatusOf = () => official ? 'inactive' : null;
        const composition = await h.runner.recoveryComposition({ sessionId: 'root', flowId: 'f', node: { ...role('n'), data: { ...role('n').data, groupId: 'team' } } });
        assert.equal(composition.promptState.systemPrompt.includes('没有 team_task_create'), !official);
        assert.ok(composition.promptState.systemPrompt.includes('ROLE-42'));
    }
});

test('native Team reuse installs role, tools and model before cold delivery', async () => {
    const prompt = createChildPromptSetup(), tools = createChildToolFilterSetup(), selection = createModelSelectionSetup();
    const masks = []; let limit = false;
    const launcher = new TeamMemberLauncher({ agents: () => ({ get: () => ({ id: 'root' }) }), subagents: () => ({}), detectProvider: () => 'spawn',
        teams: () => ({ listMembers: () => [{ id: 'child', name: 'test-member', status: 'inactive' }], async sendMessage() {
            assert.equal(prompt.peekPending().systemPrompt, 'ROLE-42'); assert.equal(limit, true);
            tools.contribution({ get: () => ({ restrict(mask) { masks.push(mask); return () => {}; } }) });
        } }), resolveTools: async () => ['read'], resolveRolePrompt: async () => 'ROLE-42', signatureOf: () => 'signature',
        promptSetup: prompt, modelSelection: selection, toolFilter: tools, react: { setLimit() { limit = true; } }, memberLimit: 10 });
    // Use the public name mapping rather than duplicating its encoding.
    const { teammateNameOf } = await import('../lib/team/index.js');
    launcher.deps.teams = () => ({ listMembers: () => [{ id: 'child', name: teammateNameOf('n'), status: 'inactive' }],
        sendMessage: async () => { assert.equal(prompt.peekPending().systemPrompt, 'ROLE-42'); assert.equal(limit, true);
            tools.contribution({ get: () => ({ restrict(mask) { masks.push(mask); return () => {}; } }) }); } });
    await launcher.start({ sessionId: 'root', flowId: 'f', node: role('n'), blocks: [], signal: new AbortController().signal });
    assert.deepEqual(masks, [{ allow: ['read'] }]);
});

test('failed tool restriction aborts host publication and cleans earlier contributions', { skip: !process.env.DSH_WORKFLOW_TEST_ENTRY }, async () => {
    const { pathToFileURL } = await import('node:url');
    const entry = process.env.DSH_WORKFLOW_TEST_ENTRY;
    const resources = entry.slice(0, entry.indexOf('/app.asar/'));
    const { registerHostModuleFallback } = await import(pathToFileURL(resources + '/host-module-fallback.mjs').href);
    registerHostModuleFallback(entry);
    const { VisualWorkflowHost } = await import('../lib/visual-workflow-host.js');
    const tools = createChildToolFilterSetup(); let disposed = 0;
    const host = Object.assign(Object.create(VisualWorkflowHost.prototype), { childToolFilter: tools,
        childPrompt: { contribution: () => () => {} }, modelSelection: { contribution: () => () => { disposed++; }, restore() {} },
        reactGuard: { contribution: () => () => { disposed++; } } });
    await assert.rejects(tools.withPending(['read'], async () => host.installChildScope({ get: () => ({ restrict() { throw new Error('invalid scope'); } }) }, 'child')), /WF_TOOL_SCOPE_FAILED/);
    assert.equal(disposed, 2);
});
