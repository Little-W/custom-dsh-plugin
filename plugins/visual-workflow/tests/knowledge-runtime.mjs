// Complete native tool/AgentLoop path; all knowledge and skill files are isolated.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { stat } from 'node:fs/promises';
import { KnowledgeService } from '../lib/knowledge/service.js';

const directory = process.argv[2], entry = process.env.DSH_WORKFLOW_TEST_ENTRY;
const resources = entry.slice(0, entry.indexOf('/app.asar/'));
const { registerHostModuleFallback } = await import(pathToFileURL(resources + '/host-module-fallback.mjs').href);
registerHostModuleFallback(entry);
const require = createRequire(entry), load = name => import(pathToFileURL(require.resolve('@deepseek-ai/' + name)).href);
const { Context } = await load('cordis'), { LlmAdapter, createUserMessage } = await load('dsh-llm');
const knowledgeModule = await import('../lib/knowledge/index.js');
assert.ok(knowledgeModule.Config, 'the independently mounted knowledge component must expose its settings schema');
const ctx = new Context();
const listedResults = [];
ctx.on('agent/error', ({ error }) => process.stderr.write(`knowledge agent error: ${String(error)}\n`));
ctx.on('tools/result', (exec, result) => {
    if (exec.name === 'wf_knowledge_manage' && exec.arguments.action === 'list') listedResults.push(result);
    if (result.isError) process.stderr.write(`knowledge tool error: ${JSON.stringify(result.error)}\n`);
});
for (const name of ['dsh-llm', 'dsh-session', 'dsh-session-projection', 'dsh-system-prompt', 'dsh-tools', 'dsh-tool-executor-native', 'dsh-agent', 'dsh-agent-loop', 'dsh-user-approval']) {
    const plugin = await load(name); await ctx.plugin(plugin.default ?? plugin);
}
let mode = 'danger-full-access';
ctx.provide('sandboxPolicy', { defaultMode: 'read-only', resolve: () => ({ mode, workspaceRoot: join(directory, 'workspace') }) });
for (const name of ['dsh-fs-sandbox', 'dsh-skill']) { const plugin = await load(name); await ctx.plugin(plugin.default ?? plugin); }
ctx.on('approval/request', () => 'allowed-once');
process.env.DSH_HOME = join(directory, 'home');
await ctx.plugin(knowledgeModule, { dataDir: join(directory, 'data') });
const registered = ctx.tools.schemas().map(tool => tool.name);
for (const name of ['wf_knowledge_capture', 'wf_knowledge_recall', 'wf_knowledge_manage'])
    assert.ok(registered.includes(name), `the independent component must register ${name}`);
const service = new KnowledgeService({ dataDir: join(directory, 'data'), env: { DSH_HOME: join(directory, 'home') }, systemLanguage: () => 'English' });
await service.start();
await service.capture({ kind: 'error_lesson', problem: 'Knowledge results include optional metadata',
    rootCause: 'Different knowledge types have different metadata fields', resolution: 'Include each available field with its stored value' });
let calls = 0, feedbackId, skill, observedNativeSkill = false;
class Adapter extends LlmAdapter {
    async resolveModel(provider, model) { return { provider, id: model, name: model }; }
    async *stream(options) {
        let args;
        if (++calls === 1) {
            const pending = await service.manage({ action: 'list', kind: 'user_feedback', status: 'pending' });
            assert.equal(pending.total, 1); feedbackId = pending.entries[0].id;
            assert.ok(JSON.stringify(options.messages).includes(feedbackId), 'automatic pending feedback must reach the native first model request');
            args = { action: 'list', limit: 20 };
        } else if (calls === 2) {
            assert.equal(listedResults.length, 1);
            assert.equal(listedResults[0].isError, false, JSON.stringify(listedResults[0].error));
            assert.equal(listedResults[0].value.total, 2);
            args = { action: 'review', id: feedbackId, expectedRevision: 1, status: 'accepted', summary: 'Inspect saved flow edges separately from context edges before acceptance.', evidence: 'The user explicitly corrected the edge semantics; a saved graph read confirms it.' };
        } else if (calls === 3) args = { action: 'promote', sourceIds: [feedbackId], name: 'edge-acceptance',
            description: 'Inspect workflow flow/context edge semantics before accepting graph edits.', whenToUse: 'After editing a workflow topology.',
            content: 'Read the saved graph. Distinguish flow-in from ctx-in. Check that the coordinator can reach all worker stages. Preserve existing member ids and verify acceptance gates.' };
        else if (calls === 4) args = { action: 'list', limit: 20 };
        else if (calls === 5 || calls === 6) {
            assert.equal(listedResults.length, 2);
            assert.equal(listedResults[1].isError, false, JSON.stringify(listedResults[1].error));
            assert.deepEqual(listedResults[1].value.entries.map(entry => entry.kind).sort(), ['error_lesson', 'user_feedback', 'workflow_skill']);
            skill = (await service.recall({ action: 'read', ids: ['wf-edge-acceptance'] })).entries[0];
            assert.ok(skill, 'promotion must create a readable native skill file');
            observedNativeSkill = (await ctx.skills.list()).some(entry => entry.name === skill.name);
            assert.equal(observedNativeSkill, true);
            mode = 'read-only';
            args = { action: 'delete', id: skill.name, expectedRevision: skill.revision, expectedHash: skill.contentHash };
            if (calls === 6) {
                assert.ok(JSON.stringify(options.messages).includes('WF_KNOWLEDGE_ACCESS'), 'native denial must be returned as a recoverable tool result');
                args.sandbox_permissions = 'workspace-write'; args.justification = 'Delete the exact managed test skill after the native read-only denial.';
            }
        } else { yield { type: 'finish', reason: { kind: 'stop' } }; return; }
        yield { type: 'block-start', index: 0, blockType: 'tool-call' };
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: `knowledge-${calls}`, name: 'wf_knowledge_manage', arguments: JSON.stringify(args) } };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
    }
}
ctx.llm.registerAdapter(['knowledge-test'], new Adapter());
const root = await ctx.agentLoop.create('knowledge-root', { provider: 'knowledge-test', model: 'scripted' }, { cwd: join(directory, 'workspace') });
await root.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '你之前把上下文线当作流程线了，这是错误。请记住验收前核对实际连线。' }] }));
await root.whenIdle();
assert.equal(calls, 7);
assert.equal((await service.manage({ action: 'list', kind: 'user_feedback', status: 'accepted' })).total, 1);
assert.equal((await service.manage({ action: 'list', kind: 'workflow_skill' })).total, 0);
await assert.rejects(stat(skill.path), { code: 'ENOENT' });
assert.equal((await ctx.skills.list()).some(entry => entry.name === skill.name), false);
assert.ok(root.session.snapshotEvents().some(event => event.type === 'approval/decided' && event.data.outcome === 'allowed-once'));
process.send({ ok: true, nativeSkill: observedNativeSkill, automaticFeedback: true, sandboxDenial: true, auditedApproval: true, losslessLists: true });
process.exit(0);
