import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findUnrecordedInputs, restoreUnrecordedInputs } from './orphaned-input.js';
const message = id => ({ id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: id }] });
const splice = (target, start, removedCount, inserted = [], outcome) => ({ type: 'agent/inbox/spliced', data: { target, start, removedCount, inserted, ...(outcome ? { outcome } : {}) } });
const start = { type: 'turn/start', data: { turn: 1 } };
const abort = { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } } };

test('restores an input claimed before a paused context compaction', () => {
  const input = message('original');
  const events = [splice('next-turn', 0, 0, [input]), start, splice('next-turn', 0, 1), { type: 'compaction/start', data: {} }, abort];
  const session = { snapshotEvents: () => events, append(type, data) { events.push({ type, data }); } };
  assert.equal(restoreUnrecordedInputs(session), 1);
  assert.deepEqual(events.at(-1), { type: 'user/message', data: input });
  assert.equal(restoreUnrecordedInputs(session), 0);
});

test('does not restore canceled, queued, recorded, or successfully processed messages', () => {
  const canceled = message('canceled'), queued = message('queued'), recorded = message('recorded'), done = message('done');
  const events = [splice('next-turn', 0, 0, [canceled, queued, recorded, done]), splice('next-turn', 0, 1, [], 'canceled'), start, splice('next-turn', 1, 1), { type: 'user/message', data: recorded }, abort, start, splice('next-turn', 1, 1), { type: 'turn/end', data: { reason: { kind: 'completed' } } }];
  assert.deepEqual(findUnrecordedInputs(events), []);
});

test('does not duplicate a claimed message reinserted into a queue', () => {
  const input = message('retry');
  assert.deepEqual(findUnrecordedInputs([splice('next-turn', 0, 0, [input]), start, splice('next-turn', 0, 1), splice('next-turn', 0, 0, [input]), abort]), []);
});
