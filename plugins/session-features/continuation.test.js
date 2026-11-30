import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { SessionContinuation } from './index.js';
import { recoverChildren, previousFailure } from './child-recovery.js';

const ended = reason => [{ type: 'turn/start', seq: 1, data: { turn: 1 } }, { type: 'turn/end', seq: 2, data: { turn: 1, reason } }];

test('recovery resumes only eligible original children and preserves ownership', async () => {
  const sessions = {
    interrupted: { header: { parentSession: 'parent' }, events: ended({ kind: 'interrupted' }) },
    failed: { header: { parentSession: 'interrupted' }, events: ended({ kind: 'error', error: { message: 'failed' } }) },
    complete: { header: { parentSession: 'parent' }, events: ended({ kind: 'completed' }) },
    stopped: { header: { parentSession: 'parent' }, events: ended({ kind: 'aborted', reason: { kind: 'user' } }) },
    oneshot: { header: { parentSession: 'parent' }, events: ended({ kind: 'interrupted' }) },
    alien: { header: { parentSession: 'other' }, events: ended({ kind: 'interrupted' }) },
    running: { header: { parentSession: 'parent' }, events: ended({ kind: 'interrupted' }) },
  };
  const catalogs = { parent: ['interrupted', 'complete', 'stopped', 'oneshot', 'alien', 'running'].map(id => ({ id, mode: id === 'oneshot' ? 'one-shot' : 'continuable' })), interrupted: [{ id: 'failed', mode: 'continuable' }], failed: [], running: [] };
  const calls = [];
  const services = {
    read: async id => sessions[id], children: async id => catalogs[id] ?? [],
    agent: id => id === 'running' ? { status: 'running' } : undefined,
    continueChild: async (id, parent, message) => calls.push({ id, parent, message }),
  };
  const result = await recoverChildren(services, 'parent', id => ({ content: [{ type: 'text', text: id }] }));
  assert.deepEqual(calls.map(({ id, parent }) => [id, parent]), [['interrupted', 'parent'], ['failed', 'interrupted']]);
  assert.deepEqual(result.resumed, ['interrupted', 'failed']);
  assert.deepEqual(result.running, ['running']);
  assert.deepEqual(result.unavailable.map(item => item.id), ['oneshot']);
});

test('continue retains the failure and places its wake signal before queued messages', async () => {
  const failure = { message: 'Provider request failed', code: 'PROVIDER_ERROR' };
  const events = ended({ kind: 'error', error: failure });
  const queue = [{ id: 'queued', source: { kind: 'user' } }];
  const agent = { status: 'idle', inbox: { nextTurn: queue, nextStep: [], remove(id) { const index = queue.findIndex(item => item.id === id); if (index < 0) return false; queue.splice(index, 1); return true; }, prepend(_lane, msg) { queue.unshift(msg); } }, async runMaintenance(callback) { await callback(); }, send(msg) { queue.push(msg); } };
  const service = new SessionContinuation({ deleted: () => false, read: async () => ({ header: {}, events }), agent: () => agent, host: () => undefined, resolve: async () => agent, children: async () => [] });
  const state = await service.state('parent');
  await service.resume('parent', state.checkpoint);
  assert.deepEqual(queue.map(item => item.source.kind), ['studio-continuation', 'user']);
  assert.deepEqual(queue[0].source.failure, failure);
  assert.deepEqual(previousFailure(events), failure);
  assert.equal(events.at(-1).data.reason.error.message, failure.message);
});

test('failure information remains visible in the continuation renderer', async () => {
  const client = await readFile(new URL('./client.js', import.meta.url), 'utf8');
  const source = client.slice(client.indexOf('function registerSessionResumeNotice'), client.indexOf('var resumeNoticeStyles'));
  const jsx = (type, props) => ({ type, props });
  const register = new Function('import_jsx_runtime3', 'RotateCcw', source + ';return registerSessionResumeNotice;')({ jsx, jsxs: jsx }, 'icon');
  let component;
  register({ register(_options, value) { component = value; } });
  const rendered = component({ node: { data: { source: { kind: 'studio-continuation', form: 'resume-signal', failure: { message: 'Provider request failed', code: 'PROVIDER_ERROR' } } } } });
  assert.equal(rendered.props['data-studio-resume-failure'], '');
  assert.equal(rendered.props.children[1].props.children, 'Provider request failed');
  assert.equal(rendered.props.children[2].props.children, 'PROVIDER_ERROR');
  const workflow = component({ node: { data: { source: { kind: 'visual-workflow-resume', form: 'notice', summary: '继续工作流', failure: { message: 'Workflow error' } }, content: [{ type: 'text', text: 'resume details' }] } } });
  assert.equal(workflow.props.children[0].props.children[1].props.children, 'Workflow error');
  assert.equal(workflow.props.children[1].props.children[1].props.children, 'resume details');
});

test('workflow continuation passes the failed turn to its recovery notice', async () => {
  const failure = { message: 'Workflow error', code: 'PROVIDER_ERROR' };
  let request;
  const host = { orchestrator: { async resumeRun(input) { request = input; }, activeRunsForSession: () => [] }, store: { listWorkflows: async () => [] } };
  const continuation = new SessionContinuation({ host: () => host, read: async () => ({ header: {}, events: ended({ kind: 'error', error: failure }) }), agent: () => undefined, deleted: () => false });
  await continuation.resumeNow({ sessionId: 'root', workflow: { sessionId: 'root', flowId: 'flow', runId: 'run' } });
  assert.deepEqual(request.continuationFailure, failure);
});
