import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { classifyProviderFailure } from './provider-failure.js';
import { OPENCODE_APP, OPENCODE_PLUGIN_VERSION, openCodeRequestHeaders } from './provider-runtime.js';
import { usesNativeFreeSession } from './native-session-history.js';
import { createCopilotAutoRouter } from './copilot-auto.js';

test('body/header/connect timeouts are retryable even after HTTP 200 or inside nested AggregateError', () => {
    for (const value of [
        'Connection lost while reading the response: UND_ERR_BODY_TIMEOUT: Body Timeout Error',
        { message: 'HTTP 200 response failed', cause: { code: 'UND_ERR_HEADERS_TIMEOUT' } },
        new AggregateError([new Error('UND_ERR_CONNECT_TIMEOUT')], 'request failed'),
        { reason: { message: 'response timed out', http: { status: 200 } } },
    ]) assert.equal(classifyProviderFailure(value), 'TIMEOUT');
});
test('HTTP transient failures retry; invalid payload and authentication do not', () => {
    for (const status of [500, 502, 503, 504]) assert.equal(classifyProviderFailure({ reason: { http: { status } } }), 'SERVER');
    for (const status of [408, 409]) assert.equal(classifyProviderFailure(`Provider request failed with HTTP ${status}`), 'TIMEOUT');
    assert.equal(classifyProviderFailure('HTTP 429'), 'RATE_LIMIT');
    for (const status of [400, 404, 422]) assert.equal(classifyProviderFailure(`HTTP ${status}: rejected request`), 'PROVIDER_ERROR');
    for (const status of [401, 403]) assert.equal(classifyProviderFailure(`HTTP ${status}`), 'INVALID_CREDENTIAL');
    assert.equal(classifyProviderFailure('context', 'context-overflow'), 'CONTEXT_WINDOW_EXCEEDED');
    assert.equal(classifyProviderFailure('payload', 'payload-too-large'), 'PAYLOAD_TOO_LARGE');
});
test('native structured session errors retain their DSH recovery classification', () => {
    for (const [type, code] of [['provider.timeout', 'TIMEOUT'], ['provider.transport', 'TRANSPORT'], ['provider.internal', 'SERVER'], ['provider.rate-limit', 'RATE_LIMIT'], ['provider.quota', 'QUOTA'], ['provider.auth', 'INVALID_CREDENTIAL']]) {
        assert.equal(classifyProviderFailure({ type, message: 'native failure' }), code);
    }
    assert.equal(classifyProviderFailure(new Error('stream ended'), 'incomplete-stream'), 'STREAM_INTERRUPTED');
    assert.equal(classifyProviderFailure(new Error('EMPTY_RESPONSE: no answer')), 'EMPTY_RESPONSE');
});
test('OpenAI server_is_overloaded is a retryable server failure even without an HTTP status', () => {
    for (const value of [
        'server_is_overloaded: Our servers are currently overloaded. Please try again later.',
        { code: 'server_is_overloaded', message: 'Our servers are currently overloaded. Please try again later.' },
        { cause: { message: 'The servers are overloaded', status: 503 } },
    ]) assert.equal(classifyProviderFailure(value), 'SERVER');
});
test('nested transport errors and cyclic causes are handled without classifying arbitrary errors as retryable', () => {
    const error = { message: 'failed', cause: { code: 'ECONNRESET' } }; error.cause.cause = error;
    assert.equal(classifyProviderFailure(error), 'TRANSPORT');
    assert.equal(classifyProviderFailure(new TypeError('invalid tool schema')), 'PROVIDER_ERROR');
});

async function adapter(ai) {
    const source = await readFile(new URL('./index.js', import.meta.url), 'utf8');
    const begin = source.indexOf('var providerRoute ='), end = source.indexOf('async function toOpenCodeMessages(', begin);
    assert.ok(begin > 0 && end > begin);
    class LlmError extends Error { constructor(message, code, rest = {}) { super(message); this.code = code; this.failure = { message, code, ...rest }; } }
    const context = vm.createContext({ usesNativeFreeSession, createCopilotAutoRouter, LlmAdapter: class {}, LlmError, resolveRetryPolicy: value => value, CONTEXT_WINDOW_EXCEEDED_CODE: 'CONTEXT_WINDOW_EXCEEDED', INVALID_CREDENTIAL_CODE: 'INVALID_CREDENTIAL', QUOTA_EXCEEDED_CODE: 'QUOTA', classifyDshProviderFailure: classifyProviderFailure, openCodeRequestHeaders, attributionHeaders: () => ({}), toOpenCodeMessages: async () => [], ToolCallPart: { make: value => ({ type: 'tool-call', ...value }) } });
    vm.runInContext(source.slice(begin, end) + '\nglobalThis.Adapter=OpenCodeDshAdapter;', context);
    return new context.Adapter({ host: async () => ({ prepareRequest: async input => ({ request: { system: input.system, tools: input.tools }, options: {} }) }) }, {}, () => undefined, ai);
}
const options = signal => ({ provider: 'opencode:openai', model: 'test', system: '', messages: [], tools: [], signal });
const resolve = async () => ({ model: {}, capabilities: {}, limit: { output: 100 } });
const collect = async iterable => { const events = []; for await (const event of iterable) events.push(event); return events; };

test('zero-price OpenCode requests use the native session engine and preserve tool handoff', async () => {
    const client = await adapter({ async *stream() { throw new Error('embedded path must not run'); } });
    const selected = { ref: { providerID: 'opencode', id: 'free' }, cost: [{ input: 0, output: 0 }] };
    const input = options(new AbortController().signal);
    client.core.host = async () => ({ nativeEngine: { async *stream(actual, resolved) {
        assert.equal(actual, input); assert.equal(resolved, selected);
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'call_real', name: 'apply_patch', arguments: '{"patch":"actual"}' } };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
    } } });
    const events = await collect(client.streamResolved(input, {}, async () => selected));
    assert.equal(events[0].block.name, 'apply_patch');
    assert.equal(events.at(-1).reason.kind, 'tool-calls');
    client.core.host = async () => ({ nativeEngine: { async *stream() {
        throw Object.assign(new Error('Free usage limit reached'), { status: 429, retryAfterMs: 60000 });
    } } });
    const failed = await collect(client.streamResolved(input, {}, async () => selected));
    assert.equal(failed.at(-1).reason.failure.code, 'QUOTA');
    assert.equal(failed.at(-1).reason.failure.providerRetryAfterMs, 60000);
});

test('actual adapter converts streamed and thrown body timeout failures into its native retry policy', async () => {
    for (const kind of ['event', 'throw', 'finish']) {
        const client = await adapter({ async *stream() {
            if (kind === 'throw') throw new Error('failed', { cause: { code: 'UND_ERR_BODY_TIMEOUT' } });
            if (kind === 'event') yield { type: 'provider-error', message: 'Connection lost while reading the response: UND_ERR_BODY_TIMEOUT: Body Timeout Error', classification: 'unknown' };
            else yield { type: 'finish', reason: { normalized: 'error', explanation: 'UND_ERR_BODY_TIMEOUT: Body Timeout Error' } };
        } });
        const events = await collect(client.streamResolved(options(new AbortController().signal), {}, resolve));
        const failure = events.at(-1).reason.failure;
        assert.equal(failure.code, 'TIMEOUT');
        assert.ok(client.providerRetryPolicy('opencode:openai').retryableCodes.includes(failure.code));
        assert.equal(client.providerRetryPolicy('opencode:openai').maxRetries, 5);
    }
});
test('actual OpenCode adapter surfaces server_is_overloaded as retryable SERVER failures', async () => {
    for (const kind of ['event', 'throw', 'finish']) {
        const client = await adapter({ async *stream() {
            if (kind === 'throw') throw new Error('server_is_overloaded: Our servers are currently overloaded. Please try again later.');
            if (kind === 'event') yield { type: 'provider-error', message: 'server_is_overloaded: Our servers are currently overloaded. Please try again later.' };
            else yield { type: 'finish', reason: { normalized: 'error', explanation: 'server_is_overloaded: Our servers are currently overloaded. Please try again later.' } };
        } });
        const events = await collect(client.streamResolved(options(new AbortController().signal), {}, resolve));
        const failure = events.at(-1).reason.failure;
        assert.equal(failure.code, 'SERVER');
        assert.ok(client.providerRetryPolicy('opencode:openai').retryableCodes.includes(failure.code));
    }
});
test('a cancelled request exits without emitting a retryable finish', async () => {
    const controller = new AbortController(), cancelled = new Error('user stopped');
    const client = await adapter({ async *stream() { controller.abort(cancelled); throw new Error('UND_ERR_BODY_TIMEOUT'); } });
    await assert.rejects(collect(client.streamResolved(options(controller.signal), {}, resolve)), error => error === cancelled);
});

test('native preparation errors use DSH recovery and retain cancellation semantics', async () => {
    const controller = new AbortController();
    const client = await adapter({ async *stream() { throw Error('must not send'); } });
    client.core.host = async () => ({ prepareRequest: async () => { throw new Error('UND_ERR_CONNECT_TIMEOUT'); } });
    const events = await collect(client.streamResolved(options(controller.signal), {}, resolve));
    assert.equal(events.at(-1).reason.failure.code, 'TIMEOUT');
    client.core.host = async () => ({ prepareRequest: async () => {
        controller.abort(new Error('cancel preparation'));
        throw new Error('UND_ERR_CONNECT_TIMEOUT');
    } });
    await assert.rejects(collect(client.streamResolved(options(controller.signal), {}, resolve)), /cancel preparation/);
});

test('native transport hooks survive and file tool calls return to the DSH runner', async () => {
    const http = () => {};
    const request = { model: 'native-prepared' };
    const client = await adapter({ async *stream(actual, settings) {
        assert.equal(actual, request);
        assert.equal(settings.http, http);
        yield { type: 'tool-call', id: 'call-patch', name: 'apply_patch', input: { patch: 'test patch' } };
        yield { type: 'finish', reason: { normalized: 'tool-calls' } };
    } });
    client.core.host = async () => ({ prepareRequest: async () => ({ request, options: { http } }) });
    const events = await collect(client.streamResolved(options(new AbortController().signal), {}, resolve));
    const tool = events.find(event => event.type === 'block-end');
    assert.equal(tool.block.name, 'apply_patch');
    assert.equal(tool.block.id, 'call-patch');
    assert.equal(JSON.parse(tool.block.arguments).patch, 'test patch');
    assert.equal(events.at(-1).reason.kind, 'tool-calls');
});

test('free usage quota stays distinct from temporary rate limiting across failure shapes', () => {
    for (const value of [
        'Free usage limit reached. Free models work in OpenCode (https://opencode.ai).',
        { message: 'limit', status: 429, reason: { _tag: 'QuotaExceeded' } },
        { cause: { code: 'insufficient_quota', message: 'account exhausted' } },
    ]) assert.equal(classifyProviderFailure(value), 'QUOTA');
    assert.equal(classifyProviderFailure({ status: 429, message: 'Too many requests; retry later' }), 'RATE_LIMIT');
});

test('streamed free quota preserves upstream diagnostics and reset delay without automatic retry', async () => {
    const message = 'Free usage limit reached. Free models work in OpenCode (https://opencode.ai).';
    for (const kind of ['event', 'throw', 'finish']) {
        const client = await adapter({ async *stream() {
            if (kind === 'throw') throw { reason: { _tag: 'QuotaExceeded', message, http: { status: 429 }, retryAfterMs: 32400000 } };
            if (kind === 'event') yield { type: 'provider-error', message, http: { status: 429 }, retryAfterMs: 32400000 };
            else yield { type: 'finish', reason: { normalized: 'error', explanation: message } };
        } });
        const events = await collect(client.streamResolved(options(new AbortController().signal), {}, resolve));
        const failure = events.at(-1).reason.failure;
        assert.equal(failure.code, 'QUOTA');
        assert.equal(failure.message, message);
        if (kind !== 'finish') {
            assert.equal(failure.status, 429);
            assert.equal(failure.providerRetryAfterMs, 32400000);
        }
        assert.ok(!client.providerRetryPolicy('opencode:opencode').retryableCodes.includes(failure.code));
    }
});

test('structured provider-error events retain context classification and retry metadata', async () => {
    for (const [event, code] of [
        [{ classification: 'context-overflow', message: 'too much input' }, 'CONTEXT_WINDOW_EXCEEDED'],
        [{ classification: 'payload-too-large', message: 'too big' }, 'PAYLOAD_TOO_LARGE'],
        [{ http: { status: 429 }, retryAfterMs: 1200, message: 'Too many requests' }, 'RATE_LIMIT'],
        [{ http: { status: 403 }, message: 'Access denied' }, 'INVALID_CREDENTIAL'],
    ]) {
        const client = await adapter({ async *stream() { yield { type: 'provider-error', ...event }; } });
        const chunks = await collect(client.streamResolved(options(new AbortController().signal), {}, resolve));
        const failure = chunks.at(-1).reason.failure;
        assert.equal(failure.code, code);
        assert.equal(failure.message, event.message);
        if (event.retryAfterMs) assert.equal(failure.providerRetryAfterMs, event.retryAfterMs);
    }
});

test('requests use the honest embedded app identity, preserve attribution and session affinity', () => {
    const headers = openCodeRequestHeaders('session-test', { 'user-agent': 'old-dsh', 'X-Attribution': 'keep' });
    assert.equal(headers['user-agent'], `opencode/embedded/${OPENCODE_APP.version}/agent-studio-dsh`);
    assert.equal(headers['x-opencode-client'], OPENCODE_APP.name);
    assert.equal(headers['x-dsh-opencode-plugin-version'], OPENCODE_PLUGIN_VERSION);
    assert.equal(OPENCODE_APP.version, '2.2.5');
    assert.notEqual(OPENCODE_APP.version, OPENCODE_PLUGIN_VERSION);
    assert.equal(headers['x-attribution'], 'keep');
    assert.equal(headers['x-opencode-session-id'], 'session-test');
    assert.equal(headers['x-session-affinity'], 'session-test');
    assert.equal(Object.keys(headers).filter(key => key.toLowerCase() === 'user-agent').length, 1);
});

test('unavailable optional reasoning variants do not break the default free model', async () => {
    const unavailable = new Error('Variant unavailable: high');
    const model = { id: 'free', reasoningLevels: ['high'] };
    const client = await adapter({ async *stream() { yield { type: 'finish', reason: { normalized: 'stop' } }; } });
    client.routes.set('opencode:opencode', { record: { nativeProviderId: 'opencode' }, models: [model] });
    const prepareRequest = (await client.core.host()).prepareRequest;
    client.core.host = async () => ({ prepareRequest, resolve: async (_provider, _model, effort) => {
        if (effort === 'high') throw unavailable;
        return resolve();
    } });
    const prepared = await client.prepareCall('opencode:opencode', 'free');
    const input = { ...options(new AbortController().signal), provider: 'opencode:opencode', model: 'free' };
    const events = await collect(prepared.stream(input));
    assert.equal(events.at(-1).reason.kind, 'stop');
    await assert.rejects(collect(prepared.stream({ ...input, reasoningEffort: 'high' })), error => error === unavailable);
    await assert.rejects(collect(prepared.stream({ ...input, reasoningEffort: 'unsupported' })), error => error.code === 'INVALID_REASONING_EFFORT');
    const denied = new Error('Default model authentication failed');
    client.core.host = async () => ({ resolve: async () => { throw denied; } });
    await assert.rejects(client.prepareCall('opencode:opencode', 'free'), error => error === denied);
});
