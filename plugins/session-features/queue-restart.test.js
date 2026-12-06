import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { SessionContinuation } from './index.js';

// DSH_TEST_RUNTIME points to the Desktop checkout (or packaged app.asar).
const enabled = !!process.env.DSH_TEST_RUNTIME;
const runtime = enabled ? await import('./tests/queue-runtime.mjs') : null;

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-plugin-queue-'));
  const contexts = [];
  t.after(async () => {
    for (const ctx of contexts.reverse()) await ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  });
  return { root, async mount(enhanced = true) {
    const result = await runtime.mount(root, enhanced);
    contexts.push(result.ctx);
    return result;
  } };
}

test('pausing during step preparation retains the claimed input as a visible message', { skip: !enabled, timeout: 15000 }, async t => {
  const f = await fixture(t);
  const { ctx } = await f.mount();
  let preparing = false;
  const dispose = ctx.on('agent/pre-step', async ({ signal }, next) => {
    preparing = true;
    await new Promise(resolve => {
      if (signal.aborted) resolve();
      else signal.addEventListener('abort', resolve, { once: true });
    });
    signal.throwIfAborted();
    return next();
  });
  t.after(dispose);
  const { agent } = await ctx.agents.create({ sessionId: 'pause-preparing', meta: { cwd: f.root }, agentOptions: { provider: 'queue-test', model: 'test' } });
  const input = runtime.message('prepare a separate document');
  agent.followup(input);
  await runtime.until(() => preparing);
  agent.cancel({ kind: 'user' });
  await agent.whenIdle();
  await runtime.until(() => agent.session.snapshotEvents().some(event => event.type === 'user/message' && event.data.id === input.id));
  const restored = agent.session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.id === input.id);
  assert.equal(restored.length, 1);
  assert.equal(restored[0].surfaceOp, 'append');
  assert.deepEqual(restored[0].data.content, input.content);
});

test('opening an interrupted historical session restores its unrecorded input once', { skip: !enabled, timeout: 15000 }, async t => {
  const f = await fixture(t);
  const first = await f.mount(false);
  let preparing = false;
  first.ctx.on('agent/pre-step', async ({ signal }, next) => {
    preparing = true;
    await new Promise(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort', resolve, { once: true }); });
    signal.throwIfAborted();
    return next();
  });
  const { agent } = await first.ctx.agents.create({ sessionId: 'previous-pause', meta: { cwd: f.root }, agentOptions: { provider: 'queue-test', model: 'test' } });
  const input = runtime.message('recover the original input');
  agent.followup(input);
  await runtime.until(() => preparing);
  agent.cancel({ kind: 'user' });
  await agent.whenIdle();
  assert.equal(agent.session.snapshotEvents().some(event => event.type === 'user/message' && event.data.id === input.id), false);
  await first.ctx.sessions.flush(agent.session);
  await first.ctx.fiber.dispose();
  const second = await f.mount();
  const resumed = await second.ctx.agents.resume({ resumeSessionId: 'previous-pause' });
  await runtime.until(() => resumed.agent.session.snapshotEvents().some(event => event.type === 'user/message' && event.data.id === input.id));
  const restored = resumed.agent.session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.id === input.id);
  assert.equal(restored.length, 1);
  assert.equal(restored[0].surfaceOp, 'append');
});

test('native teardown reproduces the lost-queue bug without the plugin', { skip: !enabled }, async t => {
  const f = await fixture(t);
  const { ctx } = await f.mount(false);
  const { agent, dispose } = await ctx.agents.create({ sessionId: 'native-baseline', meta: { cwd: f.root } });
  agent.send(runtime.message('queued'), 'next-turn', false);
  await ctx.sessions.flush(agent.session);
  await dispose();
  const resumed = await ctx.agents.resume({ resumeSessionId: agent.id });
  assert.equal(resumed.agent.inbox.nextTurn.length, 0);
});

test('restart preserves FIFO, edits, attachments and steering while excluding removed messages', { skip: !enabled }, async t => {
  const f = await fixture(t);
  const first = await f.mount();
  const { agent } = await first.ctx.agents.create({ sessionId: 'queue-restart', meta: { cwd: f.root }, agentOptions: { provider: 'queue-test', model: 'test' } });
  agent.followup(runtime.message('active'));
  await runtime.until(() => first.requests.length === 1);
  const one = runtime.message('one');
  const two = runtime.message('two');
  const removed = runtime.message('remove me');
  const edit = { ...two, content: [{ type: 'text', text: 'edited two' }, { type: 'image', source: { type: 'base64', mediaType: 'image/png', data: 'AA==' } }] };
  for (const msg of [one, two, removed]) await first.ctx.get('sessionController').prompt({ sessionId: agent.id, message: msg });
  await first.ctx.get('sessionController').updateQueue({ sessionId: agent.id, itemId: two.id, action: 'edit', message: edit });
  await first.ctx.get('sessionController').updateQueue({ sessionId: agent.id, itemId: removed.id, action: 'remove' });
  const steering = runtime.message('steering');
  agent.send(steering, 'next-step', false);
  assert.deepEqual(first.admissionContexts, ['base', 'base', 'base']);
  // Remote calls trace the same Service through a caller-specific Context.
  // The wrapper must not replace that Context with the plugin's own Context.
  const caller = first.ctx.extend({ queueCaller: 'remote-caller' });
  const extra = runtime.message('temporary caller-context check');
  await caller.get('sessionController').prompt({ sessionId: agent.id, message: extra });
  assert.equal(first.admissionContexts.at(-1), 'remote-caller');
  await caller.get('sessionController').updateQueue({ sessionId: agent.id, itemId: extra.id, action: 'remove' });
  await first.plugin.dispose();
  const rawController = first.ctx.get('sessionController')[Symbol.for('cordis.original')];
  assert.equal(Object.hasOwn(rawController, 'prompt'), false);
  assert.equal(Object.hasOwn(rawController, 'updateQueue'), false);
  // Close the whole runtime, including plugin unload before agent teardown.
  await first.ctx.fiber.dispose();
  const second = await f.mount();
  const resumed = await second.ctx.agents.resume({ resumeSessionId: agent.id });
  assert.deepEqual(resumed.agent.inbox.nextTurn, [one, edit]);
  assert.deepEqual(resumed.agent.inbox.nextStep, [steering]);
  assert.equal(resumed.agent.status, 'idle');
  assert.equal(second.requests.length, 0);
  // Native claim is the only consumer; completing all queued turns must not
  // replay the original active message or resurrect the removed entry.
  second.complete();
  resumed.agent.send(runtime.message('continue', { source: { kind: 'studio-continuation', form: 'resume-signal' }, content: [] }), 'next-turn', true);
  await resumed.agent.whenIdle();
  assert.equal(resumed.agent.inbox.nextTurn.length, 0);
  await second.ctx.fiber.dispose();
  const third = await f.mount();
  const again = await third.ctx.agents.resume({ resumeSessionId: agent.id });
  assert.equal(again.agent.inbox.nextTurn.length, 0);
  assert.equal(again.agent.inbox.nextStep.length, 0);
});

test('SIGKILL immediately after queue acknowledgement survives a fresh process', { skip: !enabled, timeout: 15000 }, async t => {
  const f = await fixture(t);
  const child = fork(new URL('./tests/queue-runtime.mjs', import.meta.url), ['crash-child', f.root], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  t.after(() => child.kill('SIGKILL'));
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const reply = await Promise.race([
    once(child, 'message').then(([value]) => value),
    once(child, 'exit').then(([code]) => { throw new Error(`child exited ${code}: ${stderr}`); }),
  ]);
  const exit = once(child, 'exit');
  child.kill('SIGKILL');
  await exit;
  const { ctx, requests } = await f.mount();
  const { agent } = await ctx.agents.resume({ resumeSessionId: 'queue-crash' });
  assert.deepEqual(agent.inbox.nextTurn, [reply.queued]);
  assert.equal(agent.status, 'idle');
  assert.equal(requests.length, 0);
});

test('continuing after a real provider failure retains its message through restart', { skip: !enabled, timeout: 15000 }, async t => {
  const f = await fixture(t);
  const first = await f.mount();
  const { agent } = await first.ctx.agents.create({ sessionId: 'failure-resume', meta: { cwd: f.root }, agentOptions: { provider: 'queue-test', model: 'test' } });
  first.failNext(new Error('provider connection failed'));
  agent.followup(runtime.message('initial task'));
  await agent.whenIdle();
  const failed = agent.session.snapshotEvents().findLast(event => event.type === 'turn/end');
  assert.equal(failed.data.reason.kind, 'error');
  assert.match(failed.data.reason.error.message, /provider connection failed/);
  first.complete();
  const service = new SessionContinuation({
    deleted: () => false, host: () => undefined, agent: id => first.ctx.agents.get(id),
    read: async () => ({ header: agent.session.header, events: agent.session.snapshotEvents() }),
    resolve: async () => agent, children: async () => [],
  });
  const state = await service.state(agent.id);
  await service.resume(agent.id, state.checkpoint);
  await agent.whenIdle();
  const continuation = agent.session.snapshotEvents().findLast(event => event.type === 'user/message' && event.data.source?.kind === 'studio-continuation');
  assert.equal(continuation.data.source.failure.message, failed.data.reason.error.message);
  await first.ctx.sessions.flush(agent.session);
  await first.ctx.fiber.dispose();
  const second = await f.mount();
  const restored = await second.ctx.agents.resume({ resumeSessionId: agent.id });
  const events = restored.agent.session.snapshotEvents();
  assert.ok(events.some(event => event.type === 'turn/end' && event.data.reason.kind === 'error' && event.data.reason.error.message === failed.data.reason.error.message));
  assert.ok(events.some(event => event.type === 'user/message' && event.data.source?.failure?.message === failed.data.reason.error.message));
});

test('ordinary conversation continuation resumes the parent and original child after restart', { skip: !enabled, timeout: 15000 }, async t => {
  const f = await fixture(t);
  const first = await f.mount();
  await runtime.mountSubagents(first.ctx);
  const { agent: parent } = await first.ctx.agents.create({ sessionId: 'child-recovery-parent', meta: { cwd: f.root }, agentOptions: { provider: 'queue-test', model: 'test' } });
  parent.followup(runtime.message('coordinate work'));
  await runtime.until(() => first.requests.length === 1);
  const activation = await first.ctx.subagents.startActivation({ provider: 'spawn', label: 'worker', request: { parent, prompt: [{ type: 'text', text: 'original assignment' }] }, signal: new AbortController().signal, delivery: 'parent' });
  await runtime.until(() => first.requests.length === 2);
  const child = first.ctx.agents.get(activation.childId);
  assert.ok(child);
  child.cancel({ kind: 'parent' }, { keepInbox: true });
  parent.cancel({ kind: 'user' }, { keepInbox: true });
  await Promise.all([parent.whenIdle(), activation.result]);
  await runtime.until(() => !first.ctx.agents.get(activation.childId));
  await first.ctx.sessions.flush(parent.session);
  await first.ctx.fiber.dispose();
  const second = await f.mount();
  await runtime.mountSubagents(second.ctx);
  const resumedParent = (await second.ctx.agents.resume({ resumeSessionId: parent.id })).agent;
  second.complete();
  const services = {
    deleted: () => false,
    host: () => undefined,
    agent: id => second.ctx.agents.get(id),
    resolve: async id => {
      const live = second.ctx.agents.get(id);
      return live ?? (await second.ctx.agents.resume({ resumeSessionId: id })).agent;
    },
    children: id => second.ctx.subagents.listChildren(id),
    async read(id) {
      const live = second.ctx.agents.get(id);
      if (live) return { header: live.session.header, events: live.session.snapshotEvents() };
      const handle = await second.ctx.sessionPersistence.open(id, 'read');
      try { return { header: handle.header, events: (await handle.read()).events }; } finally { await handle.close(); }
    },
    continueChild: (id, owner, message) => second.ctx.subagents.prompt({ requestId: message.id, childSessionId: id, parentSessionId: owner, mode: 'continuable', delivery: 'steer', content: message.content }, new AbortController().signal),
  };
  const continuation = new SessionContinuation(services);
  const state = await continuation.state(resumedParent.id);
  assert.equal(state.resumable, true);
  assert.equal(state.workflow, undefined);
  await continuation.resume(resumedParent.id, state.checkpoint);
  await runtime.until(() => second.requests.length >= 1);
  const restored = await services.read(activation.childId);
  assert.ok(restored.events.some(event => event.type === 'user/message' && event.data.content.some(part => part.text === 'original assignment')));
  assert.ok(restored.events.some(event => event.type === 'user/message' && event.data.content.some(part => part.text?.includes('继续当前尚未完成的任务'))));
  await resumedParent.whenIdle();
  assert.ok(resumedParent.session.snapshotEvents().some(event => event.type === 'user/message' && event.data.source?.kind === 'studio-continuation'));
});
