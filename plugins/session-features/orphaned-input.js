export function findUnrecordedInputs(events) {
  const queues = { 'next-turn': [], 'next-step': [] };
  const recorded = new Set();
  const candidates = new Map();
  let turn;
  for (const event of events) {
    const data = event.data ?? {};
    if (event.type === 'turn/start') turn = { claimed: [] };
    if (event.type === 'user/message' && typeof data.id === 'string') recorded.add(data.id);
    if (event.type === 'agent/inbox/spliced' && queues[data.target]) {
      const queue = queues[data.target];
      const removed = queue.splice(data.start, data.removedCount ?? 0, ...(data.inserted ?? []));
      if (turn && data.outcome !== 'canceled') {
        for (const message of removed) if (message?.role === 'user' && message.source?.kind === 'user' && typeof message.id === 'string') turn.claimed.push(message);
      }
    }
    if (event.type === 'turn/end') {
      if (turn && ['aborted', 'interrupted', 'error'].includes(data.reason?.kind)) {
        for (const message of turn.claimed) candidates.set(message.id, message);
      }
      turn = undefined;
    }
  }
  const pending = new Set(Object.values(queues).flat().map(message => message.id));
  return [...candidates.values()].filter(message => !recorded.has(message.id) && !pending.has(message.id));
}

export function restoreUnrecordedInputs(session) {
  const messages = findUnrecordedInputs(session.snapshotEvents());
  for (const message of messages) session.append('user/message', message, { surfaceOp: 'append' });
  return messages.length;
}
