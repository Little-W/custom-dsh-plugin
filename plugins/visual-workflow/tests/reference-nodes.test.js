import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { connectionProblem, validateFlow, checkGraphInvariants, stageLabel, dbInEdges, migrateReferenceEdges, flattenSubgraphs } from '../lib/graph/index.js';
import { applyGraphOps } from '../lib/tools/wf-graph-patch/apply.js';
import { buildNodeContextFacts, collabPromptOf } from '../lib/orchestrator/graph-facts.js';
import { buildNodeBlocks } from '../lib/orchestrator/task-blocks.js';
import { FlowStore } from '../lib/storage/flow-store.js';
import { exportFlowTemplateBundle, importWorkflowBundle } from '../lib/transfer/bundle.js';

const n = (id, kind, data = {}) => ({ id, kind, position: { x: 0, y: 0 }, data: { label: id, ...data } });
const line = (source, target, channel = 'ctx') => ({ id: `${source}-${target}`, source, target, sourceHandle: `${channel}-out`, targetHandle: `${channel}-in` });
function fixture() {
    const nodes = [n('start', 'start', { label: stageLabel('start', 'mode1') }), n('end', 'end', { label: stageLabel('end', 'mode1') }),
        n('ref', 'resource', { content: '/work/specification.pdf' }), n('ref2', 'resource', { content: '/work/data.csv' }),
        n('prompt', 'task', { content: 'Inspect the specification' }), n('step', 'step', { content: '' }),
        n('role', 'agent', { retryLimit: 3 }), n('db', 'database', { dbType: 'local', dbKind: 'sqlite', localPath: '/work/data.sqlite' })];
    return { id: 'template', mode: 'mode1', nodes, lines: [line('start', 'step', 'flow'), line('step', 'role', 'flow'), line('role', 'end', 'flow'),
        line('ref', 'prompt'), line('prompt', 'role'), line('ref2', 'step'), line('step', 'role'), line('db', 'role', 'db')] };
}

test('resource, prompt and task connect as data while flow conditions stay on flow edges', () => {
    const flow = fixture();
    assert.equal(validateFlow(flow).ok, true);
    assert.equal(checkGraphInvariants({ flow }).some(issue => issue.code === 'ctxSourceInvalid'), false);
    assert.equal(connectionProblem(flow.nodes, line('ref', 'role', 'flow')).valid, false);
    assert.equal(connectionProblem(flow.nodes, { ...line('ref', 'prompt'), condition: { type: 'pass' } }).code, 'conditionOnNonFlow');
    assert.equal(dbInEdges(flow, 'role').length, 1);
});

test('connected paths reach the assigned role through prompts and empty flow tasks', () => {
    const flow = fixture();
    flow.lines.push(line('ref', 'role'));
    const node = flow.nodes.find(item => item.id === 'role');
    const input = { flow, node, snapshot: { nodes: [] }, documentTextLimit: 20000 };
    const facts = buildNodeContextFacts(input);
    assert.deepEqual(facts.upstreamContext.map(item => item.content), ['/work/specification.pdf', 'Inspect the specification', '/work/data.csv']);
    assert.match(facts.dbToolHint, /db/);
    const text = buildNodeBlocks(input)[0].text;
    assert.match(text, /\/work\/specification\.pdf/);
    assert.match(text, /\/work\/data\.csv/);
});

test('resource nodes survive creation and editing by workflow tools', () => {
    const doc = fixture();
    const { doc: next } = applyGraphOps({ scope: 'template', doc, ops: [
        { op: 'create_node', node: { id: 'new-reference', kind: 'resource', data: { label: 'Documents', content: '/workspace/docs' } } },
        { op: 'update_node_data', nodeId: 'new-reference', data: { content: '/workspace/updated.pdf' } },
        { op: 'connect', source: 'new-reference', target: 'prompt', sourceHandle: 'ctx-out', targetHandle: 'ctx-in' },
    ] });
    assert.deepEqual(next.nodes.find(item => item.id === 'new-reference').data, { label: 'Documents', content: '/workspace/updated.pdf' });
    assert.equal(validateFlow(next).ok, true);
    assert.equal(doc.nodes.some(item => item.id === 'new-reference'), false);
});

test('nested resources are shared with teams and cycles do not repeat content', () => {
    const flow = fixture();
    flow.nodes.push(n('team', 'group', { memberIds: ['role'], collabPrompt: '' }));
    flow.lines.push(line('ref', 'ref2'), line('ref2', 'ref'), line('ref2', 'team'));
    const text = collabPromptOf(flow, 'role');
    assert.match(text, /specification\.pdf/);
    assert.match(text, /data\.csv/);
    assert.equal(text.match(/specification\.pdf/g).length, 1);
});

test('flow edges control execution without transmitting previous outputs', () => {
    const flow = fixture();
    flow.nodes.push(n('previous', 'agent', { retryLimit: 3 }));
    flow.lines.push(line('previous', 'role', 'flow'));
    const node = flow.nodes.find(item => item.id === 'role');
    const snapshot = { nodes: [{ nodeId: 'previous', status: 'ok', output: 'previous output' }] };
    const facts = () => buildNodeContextFacts({ flow, node, snapshot, documentTextLimit: 20000 }).upstreamContext;
    assert.equal(facts().some(item => item.content === 'previous output'), false);
    flow.lines.push(line('previous', 'role'));
    assert.equal(facts().some(item => item.content === 'previous output'), true);
});

test('service input is passed through its explicit data connection', () => {
    const flow = fixture();
    flow.mode = 'mode2';
    const start = flow.nodes.find(item => item.id === 'start');
    const role = flow.nodes.find(item => item.id === 'role');
    flow.lines.push(line('start', 'role'));
    const facts = buildNodeContextFacts({ flow, node: role, snapshot: { nodes: [{ nodeId: start.id, status: 'ok', output: 'incoming question' }] }, documentTextLimit: 20000 });
    assert.equal(facts.upstreamContext.some(item => item.content === 'incoming question'), true);
});

test('existing workflow context is represented by explicit data edges on loading', () => {
    const doc = fixture();
    doc.nodes.push(n('previous', 'agent', { retryLimit: 3 }));
    doc.lines.push(line('previous', 'step', 'flow'));
    doc.nodes.find(node => node.id === 'step').data.content = 'review instructions';
    const migrated = migrateReferenceEdges(doc);
    assert.equal(doc.meta, undefined);
    assert.equal(migrated.meta.dataPortsVersion, 1);
    assert.ok(migrated.lines.some(item => item.source === 'previous' && item.target === 'role' && item.sourceHandle === 'ctx-out'));
    const withoutDataEdge = { ...migrated, lines: migrated.lines.filter(item => !(item.source === 'previous' && item.target === 'role' && item.sourceHandle === 'ctx-out')) };
    assert.strictEqual(migrateReferenceEdges(withoutDataEdge), withoutDataEdge);
    assert.equal(withoutDataEdge.lines.length, migrated.lines.length - 1);
});

test('storage keeps migrated data connections editable after saving and reopening', async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'wf-data-ports-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const store = new FlowStore(root);
    await store.init();
    const doc = fixture();
    doc.nodes.push(n('previous', 'agent', { retryLimit: 3 }));
    doc.lines.push(line('previous', 'role', 'flow'));
    doc.revision = 1;
    await writeFile(path.join(root, 'flow-templates', `${doc.id}.json`), JSON.stringify(doc));
    const loaded = await store.getFlowTemplate(doc.id);
    assert.ok(loaded.lines.some(item => item.source === 'previous' && item.target === 'role' && item.sourceHandle === 'ctx-out'));
    loaded.lines = loaded.lines.filter(item => !(item.source === 'previous' && item.target === 'role' && item.sourceHandle === 'ctx-out'));
    await store.saveFlowTemplate(loaded, { expectedRevision: 1 });
    const reopened = await store.getFlowTemplate(doc.id);
    assert.equal(reopened.meta.dataPortsVersion, 1);
    assert.equal(reopened.lines.some(item => item.source === 'previous' && item.target === 'role' && item.sourceHandle === 'ctx-out'), false);
    const exported = await exportFlowTemplateBundle(store, doc.id);
    const imported = await importWorkflowBundle(store, exported, { conflictMode: 'rename' });
    assert.equal(imported.template.meta.dataPortsVersion, 1);
    assert.equal(imported.template.lines.some(item => item.source === 'previous' && item.target === 'role' && item.sourceHandle === 'ctx-out'), false);
});

test('existing subgraphs retain cross-boundary input and output when expanded', () => {
    const sub = n('sub', 'subgraph', { graph: {
        nodes: [n('in', 'start'), n('inside', 'agent'), n('out', 'end')],
        lines: [line('in', 'inside', 'flow'), line('inside', 'out', 'flow')],
    } });
    const doc = { mode: 'mode1', nodes: [n('before', 'agent'), sub, n('after', 'agent')], lines: [line('before', 'sub', 'flow'), line('sub', 'after', 'flow')] };
    const expanded = flattenSubgraphs(migrateReferenceEdges(doc));
    assert.ok(expanded.lines.some(item => item.source === 'before' && item.target === 'sub__inside' && item.sourceHandle === 'ctx-out'));
    assert.ok(expanded.lines.some(item => item.source === 'sub__inside' && item.target === 'after' && item.sourceHandle === 'ctx-out'));
    const newGraph = flattenSubgraphs({ ...doc, meta: { dataPortsVersion: 1 } });
    assert.equal(newGraph.lines.some(item => item.sourceHandle === 'ctx-out'), false);
});

test('existing service input receives a data connection on loading', async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'wf-service-ports-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const store = new FlowStore(root);
    await store.init();
    const service = { id: 'service-test', sessionId: 'session', name: 'service', revision: 1,
        nodes: [n('input', 'start'), n('role', 'agent')], lines: [line('input', 'role', 'flow')] };
    await writeFile(path.join(root, 'services', `${service.id}.json`), JSON.stringify(service));
    const loaded = await store.getServiceAsFlow(service.id);
    assert.equal(loaded.mode, 'mode2');
    assert.ok(loaded.lines.some(item => item.source === 'input' && item.target === 'role' && item.sourceHandle === 'ctx-out'));
});

test('reference resources provide full content or an on-demand retrieval instruction', () => {
    const flow = fixture();
    const reference = flow.nodes.find(node => node.id === 'ref');
    const role = flow.nodes.find(node => node.id === 'role');
    flow.lines.push(line('ref', 'role'));
    const facts = () => buildNodeContextFacts({ flow, node: role, snapshot: { nodes: [] }, documentTextLimit: 20000 }).upstreamContext.find(item => item.nodeId === 'ref').content;
    reference.data.content = 'Detailed private material';
    assert.equal(facts(), 'Detailed private material');
    reference.data.injectionMode = 'reference';
    reference.data.knowledgeId = 'exp-123';
    reference.data.experienceType = 'orchestrator';
    assert.match(facts(), /wf_experience_recall/);
    assert.match(facts(), /exp-123/);
    assert.doesNotMatch(facts(), /Detailed private material/);
    delete reference.data.knowledgeId;
    reference.data.content = '/work/doc.pdf';
    assert.match(facts(), /\/work\/doc.pdf/);
});

test('the orchestrating parent receives directly connected reference content', async () => {
    const { buildParentRunPrompt } = await import('../lib/orchestrator/directive.js');
    const flow = fixture();
    flow.nodes.push(n('lead', 'parent', { label: 'Lead' }));
    flow.lines.push(line('ref', 'lead'));
    const text = buildParentRunPrompt({flow, mode:'mode1', systemLanguage:'zh'});
    assert.match(text, /specification\.pdf/);
});

test('knowledge cards use the knowledge read tool for selective injection', () => {
    const flow = fixture();
    const node = flow.nodes.find(item => item.id === 'ref');
    Object.assign(node.data, { knowledgeId:'lesson-1234567890abcdef', knowledgeKind:'error_lesson', injectionMode:'reference', content:'full lesson' });
    flow.lines.push(line('ref','role'));
    const content = buildNodeContextFacts({ flow, node:flow.nodes.find(item => item.id === 'role'), snapshot:{nodes:[]}, documentTextLimit:20000 }).upstreamContext.find(item => item.nodeId === 'ref').content;
    assert.match(content, /wf_knowledge_recall/);
    assert.match(content, /lesson-1234567890abcdef/);
    assert.doesNotMatch(content, /full lesson/);
});

test('workflow library returns accepted knowledge and excludes unreviewed feedback', async () => {
    const { KnowledgeStore } = await import('../lib/knowledge/store.js');
    const { ExperienceEndpoints } = await import('../lib/api/experiences.js');
    const root = await mkdtemp(path.join(os.tmpdir(), 'workflow-knowledge-cards-'));
    try {
        const store = new KnowledgeStore(root, { env: { DSH_HOME:root } });
        await store.init();
        await store.writeFeedback({ id:'feedback-1234567890abcdef', kind:'user_feedback', status:'accepted', summary:'Improve review', text:'review it', revision:1 });
        await store.writeFeedback({ id:'feedback-1234567890abcdee', kind:'user_feedback', status:'pending', summary:'Unreviewed', text:'not reviewed', revision:1 });
        const api = new ExperienceEndpoints({}, { dataDir:root, experience:{list:async()=>[]} });
        const rows = await api.listExperiences();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].knowledgeKind, 'user_feedback');
        assert.equal(rows[0].content, 'Improve review');
    } finally { await rm(root, {recursive:true, force:true}); }
});

test('full reference content is preserved when it exceeds the ordinary context limit', () => {
    const flow = fixture(); const ref = flow.nodes.find(node => node.id === 'ref');
    ref.data.injectionMode = 'full'; ref.data.content = 'reference '.repeat(200);
    flow.lines.push(line('ref','role'));
    const entry = buildNodeContextFacts({flow,node:flow.nodes.find(node => node.id === 'role'),snapshot:{nodes:[]},documentTextLimit:20}).upstreamContext.find(item => item.nodeId === 'ref');
    assert.equal(entry.content, ref.data.content.trim());
});

test('knowledge card title and topic changes use revision protection and retain content', async () => {
    const { KnowledgeStore } = await import('../lib/knowledge/store.js');
    const { ExperienceEndpoints } = await import('../lib/api/experiences.js');
    const root = await mkdtemp(path.join(os.tmpdir(), 'workflow-metadata-api-'));
    try {
        const store = new KnowledgeStore(root, {env:{DSH_HOME:root}}); await store.init();
        await store.writeFeedback({id:'feedback-1234567890abcdef',kind:'user_feedback',status:'accepted',summary:'原有正文',text:'原始纠错',revision:1});
        const api = new ExperienceEndpoints({}, {dataDir:root,experience:{list:async()=>[]}});
        await api.saveExperience({experienceId:'feedback-1234567890abcdef',knowledgeKind:'user_feedback',expectedRevision:1,patch:{title:'自定义标题',topic:'设计'}});
        const [row] = await api.listExperiences();
        assert.equal(row.responsibility,'自定义标题'); assert.equal(row.topic,'设计'); assert.equal(row.content,'原有正文');
        await assert.rejects(api.saveExperience({experienceId:row.id,knowledgeKind:row.knowledgeKind,expectedRevision:1,patch:{title:'旧版本',topic:'设计'}}),/WF_KNOWLEDGE_CONFLICT/);
    } finally { await rm(root,{recursive:true,force:true}); }
});
