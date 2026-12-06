import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';

const client = await readFile(new URL('./client.js', import.meta.url), 'utf8');
const start = client.indexOf('// src/session-retry-status.tsx');
const end = client.indexOf('// src/', start + 4);
const source = client.slice(start, end);

function setup() {
  let component, registration, assistant, running = true, subscribed = 0;
  const observable = {
    subscribe() { subscribed++; return () => {}; },
    getSnapshot() { return assistant; },
  };
  const react = { useSyncExternalStore(subscribe, getSnapshot) { subscribe(() => {}); return getSnapshot(); } };
  const jsx = { jsx: (type, props) => ({ type, props }) };
  const register = new Function('import_react5', 'import_jsx_runtime2', `${source}; return registerSessionRetryStatus;`)(react, jsx);
  register({ register(options, renderer) { registration = options; component = renderer; return () => {}; } });
  const current = { retry: 1, retryState: 'scheduled' };
  const location = { kind: 'step', turn: { status: 'open' }, step: { status: 'open', data: { source: key => { assert.equal(key, 'assistant-step'); return observable; } } } };
  const props = { node: { location, data: { current } }, useSession: selector => selector({ running }) };
  return { registration, current, location, render: () => component(props), setAssistant: value => { assistant = value; }, setRunning: value => { running = value; }, subscriptions: () => subscribed };
}

test('only the active retry is visible while waiting and reconnecting', () => {
  const f = setup();
  assert.equal(f.registration.key, 'model-retry');
  assert.equal(f.render().props.children, '模型连接中断，正在重试（第 1 次）');
  f.current.retryState = 'started';
  assert.ok(f.render());
  f.setAssistant({ blocks: [{ kind: 'text', text: '回复' }] });
  assert.equal(f.render(), null);
  assert.ok(f.subscriptions() >= 3);
});

test('subsequent retries show again and completed, cancelled, or historical retries stay hidden', () => {
  const f = setup();
  f.current.retryState = 'started';
  f.setAssistant({ blocks: [{ kind: 'text', text: '回复' }] });
  assert.equal(f.render(), null);
  f.current.retryState = 'scheduled';
  f.current.retry = 2;
  f.setAssistant({ blocks: [] });
  assert.match(f.render().props.children, /第 2 次/);
  f.current.retryState = 'cancelled';
  assert.equal(f.render(), null);
  f.current.retryState = 'started';
  f.location.step.status = 'closed';
  assert.equal(f.render(), null);
  f.location.step.status = 'open';
  f.location.turn.status = 'closed';
  assert.equal(f.render(), null);
  f.location.turn.status = 'open';
  f.setRunning(false);
  assert.equal(f.render(), null);
});

test('a completed model response hides the retry even without visible blocks', () => {
  const f = setup();
  f.current.retryState = 'started';
  f.setAssistant({ blocks: [], finalNode: { seq: 5 } });
  assert.equal(f.render(), null);
});

test('React updates the retry bubble when the response begins', { skip: !process.env.DSH_TEST_RUNTIME }, async () => {
  const require = createRequire(resolve(process.env.DSH_TEST_RUNTIME, 'package.json'));
  const React = require('react');
  const { createRoot } = require('react-dom/client');
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<div id="root"></div>');
  const previous = { window: globalThis.window, document: globalThis.document, act: globalThis.IS_REACT_ACT_ENVIRONMENT };
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let listener, assistant, component;
  const store = { subscribe(fn) { listener = fn; return () => { listener = undefined; }; }, getSnapshot() { return assistant; } };
  const register = new Function('import_react5', 'import_jsx_runtime2', `${source}; return registerSessionRetryStatus;`)(React, require('react/jsx-runtime'));
  register({ register(_options, renderer) { component = renderer; return () => {}; } });
  const current = { retry: 1, retryState: 'started' };
  const location = { kind: 'step', turn: { status: 'open' }, step: { status: 'open', data: { source: () => store } } };
  const root = createRoot(dom.window.document.getElementById('root'));
  try {
    await React.act(async () => root.render(React.createElement(component, { node: { location, data: { current } }, useSession: select => select({ running: true }) })));
    assert.match(dom.window.document.body.textContent, /正在重试/);
    await React.act(async () => { assistant = { blocks: [{ kind: 'text', text: '回复' }] }; listener(); });
    assert.equal(dom.window.document.querySelector('[data-studio-retry-status]'), null);
  } finally {
    await React.act(async () => root.unmount());
    dom.window.close();
    globalThis.window = previous.window;
    globalThis.document = previous.document;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act;
  }
});
