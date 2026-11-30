export function lastTurn(events) {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    if (event.type === 'turn/start') return { kind: 'interrupted' };
    if (event.type === 'turn/end') return event.data?.reason;
  }
}

export function previousFailure(events) {
  const reason = lastTurn(events);
  if (reason?.kind !== 'error') return undefined;
  const error = reason.error;
  if (typeof error?.message !== 'string' || !error.message) return undefined;
  return { message: error.message, ...(typeof error.code === 'string' ? { code: error.code } : {}) };
}

function needsContinuation(reason) {
  if (!reason) return false;
  if (['error', 'interrupted', 'max-tokens'].includes(reason.kind)) return true;
  return reason.kind === 'aborted' && ['parent', 'disposed'].includes(reason.reason?.kind);
}

export async function recoverChildren(services, parentId, makeMessage) {
  const report = { resumed: [], running: [], unavailable: [] };
  const visited = new Set([parentId]);
  async function visit(owner) {
    let children;
    try { children = await services.children(owner); }
    catch (error) { report.unavailable.push({ id: owner, reason: String(error?.message ?? error) }); return; }
    for (const child of children) {
      if (!child?.id || visited.has(child.id)) continue;
      visited.add(child.id);
      if (child.mode === 'external' || child.mode === 'unknown') continue;
      let session;
      try { session = await services.read(child.id); }
      catch (error) { report.unavailable.push({ id: child.id, reason: String(error?.message ?? error) }); continue; }
      if (session.header?.parentSession !== owner) continue;
      if (services.agent(child.id)?.status === 'running') {
        report.running.push(child.id);
        await visit(child.id);
        continue;
      }
      if (!needsContinuation(lastTurn(session.events))) continue;
      if (child.mode !== 'continuable') {
        report.unavailable.push({ id: child.id, reason: '该子智能体不支持继续原会话' });
        continue;
      }
      try {
        await services.continueChild(child.id, owner, makeMessage(child.id));
        report.resumed.push(child.id);
        await visit(child.id);
      } catch (error) { report.unavailable.push({ id: child.id, reason: String(error?.message ?? error) }); }
    }
  }
  await visit(parentId);
  return report;
}

export function recoveryInstructions(report) {
  if (!report.resumed.length && !report.running.length && !report.unavailable.length) return '';
  return '会话已恢复。继续原有任务，保留原任务分工和子智能体会话，不要重复创建已有成员。以下是子智能体的当前恢复情况：\n' + JSON.stringify(report);
}
