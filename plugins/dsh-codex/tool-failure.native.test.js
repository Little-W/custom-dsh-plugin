import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import policy from './global-behavior.js';

// Run the installed Desktop loop/executor, not a replacement loop. No model
// connection or production session is used; the adapter scripts two responses.
test('native loop continues after tool failures and honors real cancellation', {
    skip: process.env.DSH_WORKFLOW_TEST_ENTRY ? false : 'DSH Desktop is not supplied; set DSH_WORKFLOW_TEST_ENTRY to run the real host integration test.',
    timeout: 15000,
}, async t => {
    const entry = process.env.DSH_WORKFLOW_TEST_ENTRY;
    assert.ok(entry.includes('/app.asar/'), 'DSH_WORKFLOW_TEST_ENTRY must point inside the installed Desktop app.asar tree');
    const resources = entry.slice(0, entry.indexOf('/app.asar/'));
    const { registerHostModuleFallback } = await import(pathToFileURL(resources + '/host-module-fallback.mjs').href);
    const hooks = registerHostModuleFallback(entry); t.after(() => hooks.deregister());
    const require = createRequire(entry);
    const load = name => import(pathToFileURL(require.resolve(name)).href);
    const { Context } = await load('@deepseek-ai/cordis');
    const { default: LlmRuntime, LlmAdapter, createUserMessage } = await load('@deepseek-ai/dsh-llm');
    const { default: Sessions, SessionId } = await load('@deepseek-ai/dsh-session');
    const cases = ['exception', 'local-abort', 'local-timeout', 'policy-denial', 'user-stop'];
    for (const scenario of cases) await t.test(scenario, async child => {
        const ctx = new Context(); child.after(() => ctx.fiber.dispose());
        await ctx.plugin(LlmRuntime); await ctx.plugin(Sessions);
        for (const name of ['@deepseek-ai/dsh-session-projection', '@deepseek-ai/dsh-system-prompt', '@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-tool-executor-native', '@deepseek-ai/dsh-agent', '@deepseek-ai/dsh-agent-loop']) {
            const plugin = await load(name);
            await ctx.plugin(plugin.default ?? plugin, name.endsWith('agent-loop') ? { agents: [] } : undefined);
        }
        await ctx.plugin(policy);
        const requests = [];
        class Adapter extends LlmAdapter {
            async resolveModel(provider, model) { return { provider, id: model, name: model }; }
            async *stream(options) {
                requests.push(options);
                if (requests.length === 1) {
                    yield { type: 'block-start', index: 0, blockType: 'tool-call' };
                    yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'failing-call', name: 'probe', arguments: '{}' } };
                    yield { type: 'finish', reason: { kind: 'tool-calls' } };
                } else {
                    yield { type: 'block-start', index: 0, blockType: 'text' };
                    yield { type: 'text-delta', index: 0, text: 'I can diagnose this failure and continue the task.' };
                    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'I can diagnose this failure and continue the task.' } };
                    yield { type: 'finish', reason: { kind: 'stop' } };
                }
            }
        }
        ctx.llm.registerAdapter(['test'], new Adapter());
        let bodies = 0, started;
        const bodyStarted = new Promise(resolve => { started = resolve; });
        ctx.tools.register({
            name: 'probe', description: 'Failure regression probe', parameters: { type: 'object', properties: {} },
            output: { schema: { type: 'object' }, render: () => [] },
            async execute(_args, exec) {
                bodies++; started();
                if (scenario === 'user-stop') {
                    await new Promise((resolve, reject) => {
                        if (exec.signal.aborted) reject(exec.signal.reason);
                        else exec.signal.addEventListener('abort', () => reject(exec.signal.reason), { once: true });
                    });
                }
                throw new Error('command failed with exit code 1');
            },
        });
        if (scenario === 'local-abort' || scenario === 'local-timeout') ctx.on('tools/execute', async exec => {
            assert.equal(exec.signal.aborted, false);
            const code = scenario === 'local-abort' ? 'ABORTED' : 'TOOL_TIMEOUT';
            const message = scenario === 'local-abort' ? 'tool call aborted' : 'tool call timed out';
            return { isError: true, content: [{ type: 'text', text: `Error: ${message}` }], error: { message, info: { name: 'ToolError', code } } };
        });
        if (scenario === 'policy-denial') ctx.on('tools/pre-execute', async () => ({ kind: 'deny', reason: 'sandbox policy denied this operation' }));
        const agent = await ctx.agentLoop.create(SessionId('tool-failure-' + scenario), { provider: 'test', model: 'scripted' });
        const idle = new Promise(resolve => {
            const dispose = ctx.on('agent/status', ({ agent: current, status }) => {
                if (current === agent && status === 'idle') { dispose(); resolve(); }
            });
        });
        agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Complete the task; diagnose tool errors as needed.' }] }));
        if (scenario === 'user-stop') { await bodyStarted; agent.cancel({ kind: 'user' }, { keepInbox: true }); }
        await idle;
        const events = agent.session.snapshotEvents();
        const result = events.find(event => event.type === 'tool/result');
        assert.equal(result?.data.message.isError, true);
        const end = events.findLast(event => event.type === 'turn/end');
        if (scenario === 'user-stop') {
            assert.deepEqual(end.data.reason, { kind: 'aborted', reason: { kind: 'user' } });
            assert.equal(requests.length, 1, 'must not automatically restart a cancelled turn');
        } else {
            assert.equal(requests.length, 2, 'the failed result must reach the next model step');
            assert.equal(end.data.reason.kind, 'completed');
            assert.ok(requests[1].messages.some(message => message.role === 'tool' && message.isError));
            if (scenario === 'policy-denial') assert.equal(bodies, 0, 'recovery must not bypass a denial');
        }
    });
});
