import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, readFile, writeFile, stat, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, sep } from 'node:path';
import { KnowledgeService } from '../lib/knowledge/service.js';
import { registerFeedbackLearning } from '../lib/knowledge/learning.js';
import { registerWfKnowledgeCapture, registerWfKnowledgeRecall, registerWfKnowledgeManage } from '../lib/knowledge/tool.js';
import { feedbackOfEvent } from '../lib/knowledge/feedback.js';
import { skillHash } from '../lib/knowledge/management.js';
import { knowledgeRuleOf, knowledgeGuideOf } from '../lib/knowledge/prompt.js';

async function setup(t) {
    const directory = await mkdtemp(join(tmpdir(), 'workflow-knowledge-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const options = { dataDir: join(directory, 'data'), env: { DSH_HOME: join(directory, 'home') } };
    const service = new KnowledgeService(options); await service.start(); t.after(() => service.dispose());
    return { service, directory, options };
}
const skill = { kind: 'workflow_skill', name: 'review-handoff', description: 'Review a workflow handoff with saved graph evidence.',
    whenToUse: 'After changing workflow edges or recovering a coordinator.', content: 'Inspect the saved graph and owners. Check flow edges independently of context edges. Retain accepted output.', tags: ['review'] };

test('registered knowledge list returns lossless JSON for mixed entries, filters and pagination', async t => {
    const { service } = await setup(t), definitions = new Map();
    registerWfKnowledgeManage({ get: name => name === 'tools' ? { register(definition) { definitions.set(definition.name, definition); return () => {}; } } : undefined }, service);
    const tool = definitions.get('wf_knowledge_manage');
    const exec = { agent: { id: 'json-session', session: {} }, callId: 'json-list', signal: new AbortController().signal };
    const list = async args => {
        const result = await tool.execute({ action: 'list', ...args }, exec);
        assert.deepEqual(result, JSON.parse(JSON.stringify(result)), 'tool output must retain every returned field through JSON encoding');
        return result;
    };
    assert.deepEqual((await list({ limit: 20 })).entries, []);
    const captured = await service.capture({ kind: 'workflow_skill', name: 'json-output', description: 'Inspect stored workflow knowledge.', content: 'Read relevant entries by their saved identifiers.' });
    const lessonInput = { kind: 'error_lesson', problem: 'An optional result field is absent', rootCause: 'The stored record has no value for that field', resolution: 'Include optional fields only when a value is available' };
    const lesson = await service.capture(lessonInput);
    const merged = await service.capture(lessonInput);
    assert.equal(merged.merged, true);
    assert.equal(merged.occurrences, 2);
    const feedback = await service.capture({ kind: 'user_feedback', text: '请记住检查工具返回值。', sessionId: 'json-session' });
    const result = await list({ limit: 20 });
    assert.equal(result.total, 3);
    assert.equal(result.nextOffset, null);
    const skillEntry = result.entries.find(entry => entry.id === captured.id);
    assert.equal(skillEntry.revision, captured.revision);
    assert.equal(skillEntry.contentHash, captured.contentHash);
    assert.equal(Object.hasOwn(skillEntry, 'sessionId'), false);
    assert.equal(Object.hasOwn(skillEntry, 'summary'), false);
    assert.equal(result.entries.find(entry => entry.id === lesson.id).summary, 'An optional result field is absent');
    assert.equal(result.entries.find(entry => entry.id === feedback.id).sessionId, 'json-session');
    for (const kind of ['workflow_skill', 'error_lesson', 'user_feedback']) assert.equal((await list({ kind })).entries.length, 1);
    assert.equal((await list({ limit: 1 })).nextOffset, 1);
    assert.equal((await list({ offset: 1, limit: 2 })).entries.length, 2);
    assert.equal((await list({ query: 'no matching knowledge' })).total, 0);
    assert.equal((await list({ offset: 3 })).entries.length, 0);
    assert.equal((await service.recall({ action: 'recall' })).hits.length, 2);
    assert.equal((await service.recall({ action: 'read', ids: [captured.id, lesson.id, feedback.id] })).entries.length, 3);
    const guide = await service.recall({ action: 'guide' });
    assert.deepEqual(guide.counts, { workflowSkill: 1, errorLesson: 1 });
    assert.deepEqual(guide, JSON.parse(JSON.stringify(guide)));
});
const event = { seq: 10, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '你之前把上下文线当作流程线了，这是错误。请记住验收前核对实际连线。' }] } };
function hooks() {
    const listeners = new Map();
    return { listeners, get: () => undefined, on(name, fn) { listeners.set(name, fn); return () => listeners.delete(name); } };
}

test('automatic correction intake survives restart, deduplicates native events and stays session-scoped', async t => {
    const { service, options } = await setup(t), ctx = hooks();
    const dispose = registerFeedbackLearning(ctx, service);
    ctx.listeners.get('session/event')({ id: 'root-a' }, event);
    ctx.listeners.get('session/event')({ id: 'root-a' }, event);
    const assemble = id => ctx.listeners.get('system-prompt/assemble')({}, { scope: { id } }, async () => ({ tools: [{ name: 'wf_knowledge_capture' }], sections: [], contexts: [] }));
    const own = await assemble('root-a'), other = await assemble('root-b');
    assert.equal(own.contexts.length, 1); assert.equal(other.contexts.length, 0);
    assert.equal(own.contexts[0].interpolate, false); assert.ok(own.contexts[0].text.includes('feedback-'));
    const listed = await service.manage({ action: 'list', kind: 'user_feedback', status: 'pending' });
    assert.equal(listed.total, 1);
    assert.equal((await service.recall({ action: 'recall', kind: 'user_feedback' })).hits.length, 0, 'unreviewed corrections are not verified general knowledge');
    const restarted = new KnowledgeService(options); t.after(() => restarted.dispose());
    assert.ok((await restarted.feedbackContext('root-a')).includes('feedback-'));
    dispose(); assert.equal(ctx.listeners.size, 0);
});

test('feedback intake excludes host notices, ordinary tasks, opt-out requests and credentials', async t => {
    const { service } = await setup(t);
    for (const message of [
        { ...event, data: { ...event.data, source: { kind: 'host' } } },
        { ...event, data: { ...event.data, content: [{ type: 'text', text: '实现一个登录页面。' }] } },
        { ...event, data: { ...event.data, content: [{ type: 'text', text: '你之前理解错了，但不要记录这次纠错。' }] } },
        { ...event, data: { ...event.data, content: [{ type: 'text', text: '你之前写错了，api_key=sk-abcdefghijklmnopqrstuvwx' }] } },
    ]) assert.equal(feedbackOfEvent({ id: 'root' }, message), null);
    const ctx = hooks(); registerFeedbackLearning(ctx, service, { autoCaptureFeedback: false });
    ctx.listeners.get('session/event')({ id: 'root' }, event);
    assert.equal((await service.manage({ action: 'list', kind: 'user_feedback' })).total, 0);
});

test('reviewed feedback is searchable and promotes to one reusable skill with provenance', async t => {
    const { service } = await setup(t);
    const feedback = await service.observeFeedback(feedbackOfEvent({ id: 'root' }, event));
    await assert.rejects(service.manage({ action: 'promote', sourceIds: [feedback.id], ...skill }), /accepted feedback/);
    await assert.rejects(service.manage({ action: 'review', id: feedback.id, expectedRevision: 0, status: 'accepted', summary: 'Check edges', evidence: 'Saved graph' }), /revision/);
    await service.manage({ action: 'review', id: feedback.id, expectedRevision: 1, status: 'accepted',
        summary: '验收前核对实际流程连线，不把上下文线作为控制流。', evidence: '用户明确指出连接语义错误；保存图与端点类型已核对。' });
    assert.equal((await service.recall({ action: 'recall', query: '流程连线', kind: 'user_feedback' })).hits[0].id, feedback.id);
    const promoted = await service.manage({ action: 'promote', sourceIds: [feedback.id], ...skill });
    const entry = (await service.recall({ action: 'read', ids: [promoted.id] })).entries[0];
    assert.deepEqual(entry.sourceIds, [feedback.id]); assert.equal(entry.revision, 1);
    assert.ok(entry.content.includes('context edges')); assert.equal(entry.contentHash.length, 64);
    const repeated = await service.manage({ action: 'promote', sourceIds: [feedback.id], ...skill });
    assert.equal(repeated.unchanged, true); assert.equal((await service.manage({ action: 'list', kind: 'workflow_skill' })).total, 1);
});

test('skill updates require a current read and detect out-of-band file edits', async t => {
    const { service } = await setup(t); const created = await service.capture(skill);
    await assert.rejects(service.manage({ action: 'update', id: created.id, content: 'New procedure' }), /expectedRevision/);
    const before = (await service.recall({ action: 'read', ids: [created.id] })).entries[0];
    await writeFile(created.path, (await readFile(created.path, 'utf8')) + '\nExternal change\n');
    await assert.rejects(service.manage({ action: 'update', id: created.id, expectedRevision: before.revision, expectedHash: before.contentHash, content: 'New procedure' }), /expectedRevision/);
    const latest = (await service.recall({ action: 'read', ids: [created.id] })).entries[0];
    const updated = await service.manage({ action: 'update', id: created.id, expectedRevision: latest.revision, expectedHash: latest.contentHash, content: 'New verified procedure' });
    assert.equal(updated.revision, 2); assert.ok((await readFile(created.path, 'utf8')).includes('New verified procedure'));
});

test('legacy skill indexes gain durable revision and hash metadata and retain update conflict checks', async t => {
    const { service, options } = await setup(t);
    const captured = await service.capture(skill);
    const markdown = await readFile(captured.path, 'utf8');
    const index = JSON.parse(await readFile(service.store.indexPath, 'utf8'));
    const saved = { ...index.skills[captured.id] };
    delete index.skills[captured.id].revision;
    delete index.skills[captured.id].contentHash;
    await writeFile(service.store.indexPath, JSON.stringify(index));
    const first = new KnowledgeService(options), second = new KnowledgeService(options);
    t.after(() => first.dispose()); t.after(() => second.dispose());
    await Promise.all([first.start(), second.start()]);
    const upgraded = JSON.parse(await readFile(service.store.indexPath, 'utf8')).skills[captured.id];
    assert.equal(upgraded.revision, 1);
    assert.equal(upgraded.contentHash, skillHash(markdown));
    for (const key of ['createdAt', 'updatedAt', 'occurrences', 'description']) assert.equal(upgraded[key], saved[key]);
    assert.equal(await readFile(captured.path, 'utf8'), markdown);
    const listed = (await first.manage({ action: 'list', kind: 'workflow_skill' })).entries[0];
    const read = (await first.recall({ action: 'read', ids: [captured.id] })).entries[0];
    assert.equal(listed.revision, read.revision); assert.equal(listed.contentHash, read.contentHash);
    await writeFile(captured.path, markdown + '\nExternal edit\n');
    await assert.rejects(first.manage({ action: 'update', id: captured.id, expectedRevision: read.revision,
        expectedHash: read.contentHash, content: 'Updated reusable procedure' }), /WF_KNOWLEDGE_CONFLICT/);
    const current = (await first.recall({ action: 'read', ids: [captured.id] })).entries[0];
    const updated = await first.manage({ action: 'update', id: captured.id, expectedRevision: current.revision,
        expectedHash: current.contentHash, content: 'Updated reusable procedure' });
    assert.equal(updated.revision, 2);
    await assert.rejects(second.manage({ action: 'delete', id: captured.id, expectedRevision: read.revision,
        expectedHash: read.contentHash }), /WF_KNOWLEDGE_CONFLICT/);
    const persisted = await readFile(first.store.indexPath, 'utf8');
    await first.store.upgradeSkillMetadata();
    assert.equal(await readFile(first.store.indexPath, 'utf8'), persisted);
});

test('index initialization preserves tombstones and does not create absent skill files', async t => {
    const { service, options } = await setup(t);
    const captured = await service.capture(skill);
    const index = JSON.parse(await readFile(service.store.indexPath, 'utf8'));
    index.skills[captured.id].deletedAt = '2026-11-18T00:00:00.000Z';
    delete index.skills[captured.id].revision; delete index.skills[captured.id].contentHash;
    const missing = { ...index.skills[captured.id], name: 'wf-missing-file' }; delete missing.deletedAt;
    index.skills[missing.name] = missing;
    await writeFile(service.store.indexPath, JSON.stringify(index));
    const restarted = new KnowledgeService(options); t.after(() => restarted.dispose());
    await restarted.start();
    const saved = JSON.parse(await readFile(service.store.indexPath, 'utf8')).skills;
    assert.equal(saved[captured.id].deletedAt, index.skills[captured.id].deletedAt);
    assert.equal(saved[captured.id].revision, 1);
    await assert.rejects(restarted.capture(skill), /was deleted/);
    await assert.rejects(stat(restarted.store.skillPathOf(missing.name)), { code: 'ENOENT' });
});

test('delete removes the owned skill and runtime registration, keeps resources and persists a tombstone', async t => {
    const { service, options } = await setup(t); let unregistered = 0;
    service.skills = { register: () => () => { unregistered++; } };
    const created = await service.capture(skill); const resource = join(dirname(created.path), 'resource.txt'); await writeFile(resource, 'keep');
    await assert.rejects(service.manage({ action: 'delete', id: created.id }), /expectedRevision/);
    await service.manage({ action: 'delete', id: created.id, expectedRevision: created.revision, expectedHash: created.contentHash });
    assert.equal(unregistered, 1); assert.equal(await readFile(resource, 'utf8'), 'keep');
    await assert.rejects(stat(created.path), { code: 'ENOENT' });
    const restarted = new KnowledgeService(options); t.after(() => restarted.dispose());
    assert.equal((await restarted.manage({ action: 'list', kind: 'workflow_skill' })).total, 0);
    assert.equal((await restarted.manage({ action: 'delete', id: created.id })).alreadyDeleted, true);
    await assert.rejects(restarted.capture(skill), /was deleted/);
});

test('handwritten and unindexed skills remain protected, including stale generated markers', async t => {
    const { service } = await setup(t); const path = service.store.skillPathOf('wf-review-handoff');
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, '<!-- Generated by dsh-visual-workflow knowledge component -->\nUser-owned text');
    await assert.rejects(service.capture(skill), /WF_KNOWLEDGE_CONFLICT/);
    await assert.rejects(service.manage({ action: 'delete', id: 'wf-review-handoff' }), /WF_KNOWLEDGE_NOT_FOUND/);
    assert.ok((await readFile(path, 'utf8')).includes('User-owned text'));
});

test('lesson merging and skill indexes remain consistent across concurrent service instances', async t => {
    const { service, options } = await setup(t), second = new KnowledgeService(options); t.after(() => second.dispose());
    const lesson = { kind: 'error_lesson', problem: 'Member lost role after restart', rootCause: 'Composition was not mounted before activation', resolution: 'Restore role and tools before native activation' };
    const results = await Promise.all([service.capture(lesson), second.capture(lesson)]);
    assert.equal(results[0].id, results[1].id);
    assert.equal((await service.recall({ action: 'read', ids: [results[0].id] })).entries[0].occurrences, 2);
    await Promise.all([service.capture(skill), second.capture({ ...skill, name: 'second-pattern' })]);
    assert.equal((await service.manage({ action: 'list', kind: 'workflow_skill' })).total, 2);
});

test('skill tool mutations use native policy, reject denied approvals and only delete after a grant', async t => {
    const { service, directory } = await setup(t), definitions = new Map();
    let mode = 'danger-full-access', decision = 'rejected', approvals = 0, deletes = 0;
    const fs = { sandboxMode: 'workspace-write', resolve: async path => ({ path: resolve(path) }), contains: (root, target) => target.path.startsWith(root.path + sep),
        async stat(target) { try { const s = await stat(target.path); return { version: String(s.mtimeNs ?? s.mtimeMs), type: 'file' }; } catch (error) { if (error.code === 'ENOENT') return undefined; throw error; } },
        readText: target => readFile(target.path, 'utf8'),
        async writeText(target, text, _expected, _signal, policy) { if (policy.mode !== 'danger-full-access') throw new Error('FS_SANDBOX_DENIED'); await mkdir(dirname(target.path), { recursive: true }); await writeFile(target.path, text); },
        async deleteFile(target, _expected, _signal, policy) { if (policy.mode !== 'danger-full-access') throw new Error('FS_SANDBOX_DENIED'); deletes++; await unlink(target.path); } };
    const services = { fs, sandboxPolicy: { resolve: () => ({ mode, workspaceRoot: join(directory, 'workspace') }) },
        approval: { async request() { approvals++; return decision; } }, tools: { register(def) { definitions.set(def.name, def); return () => {}; } } };
    const ctx = { get: name => services[name] };
    registerWfKnowledgeCapture(ctx, service); registerWfKnowledgeRecall(ctx, service); registerWfKnowledgeManage(ctx, service);
    const exec = { agent: { id: 'root', session: {} }, callId: 'call-1', signal: new AbortController().signal };
    const captured = await definitions.get('wf_knowledge_capture').execute(skill, exec);
    const args = { action: 'delete', id: captured.id, expectedRevision: captured.revision, expectedHash: captured.contentHash };
    mode = 'workspace-write';
    await assert.rejects(definitions.get('wf_knowledge_manage').execute(args, exec), /FS_SANDBOX_DENIED/);
    await assert.rejects(definitions.get('wf_knowledge_manage').execute({ ...args, sandbox_permissions: 'danger-full-access', justification: 'Delete the exact managed global skill requested by the user.' }, exec), /approval rejected/);
    assert.equal(deletes, 0); assert.equal((await service.manage({ action: 'list', kind: 'workflow_skill' })).total, 1);
    decision = 'allowed-once';
    const deleted = await definitions.get('wf_knowledge_manage').execute({ ...args, sandbox_permissions: 'danger-full-access', justification: 'Delete the exact managed global skill requested by the user.' }, exec);
    assert.equal(deleted.deleted, true); assert.equal(deletes, 1); assert.equal(approvals, 2);
});

test('knowledge guidance provides separate Chinese and English protocols', () => {
    assert.ok(knowledgeRuleOf('English').includes('User corrections'));
    assert.ok(knowledgeRuleOf('中文').includes('用户纠错'));
    assert.ok(knowledgeGuideOf({ systemLanguage: 'English' }).includes('sourceIds'));
    assert.ok(knowledgeGuideOf({ systemLanguage: '中文' }).includes('sourceIds'));
});

test('knowledge titles and topics are generated, editable, searchable and retained on repeated capture', async t => {
    const { service } = await setup(t);
    const input = {kind:'error_lesson',problem:'工作流节点遗漏依赖',rootCause:'缺少资料连接',resolution:'补充资料连接',tags:['工作流设计']};
    const created = await service.capture(input);
    assert.equal(created.title, input.problem);
    assert.equal(created.topic, '工作流设计');
    const renamed = await service.manage({action:'update_metadata',id:created.id,expectedRevision:created.revision,title:'节点依赖检查',topic:'流程审查'});
    assert.equal(renamed.revision, 2);
    await assert.rejects(service.manage({action:'update_metadata',id:created.id,expectedRevision:1,title:'覆盖'}), /WF_KNOWLEDGE_CONFLICT/);
    const repeated = await service.capture(input);
    assert.equal(repeated.title, '节点依赖检查');
    assert.equal(repeated.topic, '流程审查');
    assert.equal(repeated.revision, 3);
    assert.equal((await service.recall({action:'recall',topic:'流程审查'})).hits[0].id, created.id);
    assert.equal((await service.recall({action:'recall',topic:'工作流设计'})).hits.length, 0);
    assert.equal((await service.manage({action:'list',topic:'流程审查'})).entries[0].title, '节点依赖检查');
    const read = await service.recall({action:'read',ids:[created.id]});
    assert.equal(read.entries[0].title, '节点依赖检查');
    assert.equal(read.entries[0].topic, '流程审查');
});

test('knowledge metadata supports legacy lessons and skills without rewriting their identity', async t => {
    const { service } = await setup(t);
    const stored = await service.capture(skill);
    const entry = (await service.recall({action:'read',ids:[stored.id]})).entries[0];
    assert.equal(entry.title, skill.description);
    assert.equal(entry.topic, 'review');
    await service.manage({action:'update_metadata',id:stored.id,expectedRevision:entry.revision,title:'审查流程',topic:'质量检查'});
    const after = (await service.recall({action:'read',ids:[stored.id]})).entries[0];
    assert.equal(after.title, '审查流程'); assert.equal(after.topic, '质量检查');
    assert.equal(after.id, stored.id); assert.equal(after.contentHash, entry.contentHash);
});
