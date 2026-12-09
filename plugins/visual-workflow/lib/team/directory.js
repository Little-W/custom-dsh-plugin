import { createReadStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { zstdDecompressSync } from 'node:zlib';

function service(ctx, name) {
  return ctx.get?.(name) ?? ctx[name];
}

async function openCache(cacheDir) {
  if (!cacheDir) return undefined;
  try {
    await mkdir(cacheDir, { recursive: true });
    const db = new DatabaseSync(join(cacheDir, 'team-directory.sqlite'));
    db.exec('PRAGMA busy_timeout = 3000; CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, revision TEXT NOT NULL, data TEXT NOT NULL)');
    return db;
  } catch { return undefined; }
}

async function mayContainTeam(row, active) {
  if (active || (row?.formatStatus && row.formatStatus !== 'current')) return true;
  const path = row?.location?.path;
  if (row?.location?.kind !== 'jsonl' || typeof path !== 'string' || path.endsWith('.zstd')) return true;
  try {
    let tail = '';
    for await (const chunk of createReadStream(path, { encoding: 'utf8', highWaterMark: 256 * 1024 })) {
      const text = tail + chunk;
      if (text.includes('team/member') || text.includes('model/selection') || text.includes('request/header')) return true;
      tail = text.slice(-32);
    }
    return false;
  } catch { return true; }
}

function parseEvents(events, sessionId) {
  const members = new Map(), tasks = new Map();
  let title = '', pendingModel = null, lastModel = null;
  for (const event of events) {
    if (event.type === 'session/title' && typeof event.data?.title === 'string') title = event.data.title;
    if (event.type === 'model/selection' && event.data?.provider && event.data?.model) pendingModel = event.data;
    if (event.type === 'request/header') {
      const header = event.data?.header, config = header?.config;
      if (config?.provider && config?.model) {
        lastModel = { provider: config.provider, model: config.model, ...(config.reasoningEffort && header.adapterDefaults?.reasoningEffort !== true ? { reasoningEffort: config.reasoningEffort } : {}) };
        if (pendingModel && pendingModel.provider === lastModel.provider && pendingModel.model === lastModel.model && pendingModel.reasoningEffort === lastModel.reasoningEffort) pendingModel = null;
      }
    }
    if (event.type === 'team/member' && event.data?.member?.id) members.set(String(event.data.member.id), event.data.member);
    if (event.type === 'team/task' && event.data?.task?.id) tasks.set(String(event.data.task.id), event.data.task);
  }
  const children = [...members.values()].filter(member => String(member.id) !== sessionId && member.name !== 'lead');
  return { title, rootModel: pendingModel ?? lastModel, members: children.map(member => ({ id: String(member.id), name: String(member.name || member.id), description: String(member.description || ''), phase: member.phase || 'active' })), tasks: [...tasks.values()].filter(task => task.status !== 'deleted').slice(-100).map(task => ({ id: String(task.id), ownerId: String(task.ownerId ?? ''), title: String(task.title ?? task.subject ?? '').slice(0, 500), description: String(task.description ?? '').slice(0, 3000), status: String(task.status ?? '') })) };
}

function frameLength(buffer) {
  if (buffer.length < 5) return undefined;
  if (buffer.readUInt32LE(0) !== 0xfd2fb528) throw new Error('Invalid session compression frame');
  const descriptor = buffer[4];
  if (descriptor & 0x18) throw new Error('Invalid session compression header');
  const flag = descriptor >>> 6, single = Boolean(descriptor & 0x20), dict = descriptor & 3;
  let pos = 5 + (single ? 0 : 1) + (dict === 3 ? 4 : dict) + (flag === 0 ? (single ? 1 : 0) : 1 << flag);
  if (pos > buffer.length) return undefined;
  for (;;) {
    if (pos + 3 > buffer.length) return undefined;
    const header = buffer.readUIntLE(pos, 3); pos += 3;
    const type = (header >>> 1) & 3, size = header >>> 3;
    if (type === 3) throw new Error('Invalid session compression block');
    pos += type === 1 ? 1 : size;
    if (pos > buffer.length) return undefined;
    if (header & 1) break;
  }
  if (descriptor & 4) pos += 4;
  return pos <= buffer.length ? pos : undefined;
}

async function parseCompressed(row, sessionId) {
  if (row?.formatStatus && row.formatStatus !== 'current') return undefined;
  const path = row?.location?.path;
  if (row?.location?.kind !== 'jsonl' || typeof path !== 'string' || !path.endsWith('.zstd')) return undefined;
  let buffer = Buffer.alloc(0), pending = '';
  const events = [];
  for await (const chunk of createReadStream(path, { highWaterMark: 256 * 1024 })) {
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
    for (;;) {
      const length = frameLength(buffer);
      if (length === undefined) break;
      const text = pending + zstdDecompressSync(buffer.subarray(0, length)).toString('utf8');
      buffer = buffer.subarray(length);
      const lines = text.split('\n'); pending = lines.pop();
      for (const line of lines) {
        if (!/"(?:team\/member|team\/task|session\/title|model\/selection|request\/header)"/.test(line)) continue;
        const event = JSON.parse(line);
        if (['team/member', 'team/task', 'session/title', 'model/selection', 'request/header'].includes(event.type)) events.push(event);
      }
    }
  }
  return parseEvents(events, sessionId);
}

export async function readTeamDirectory(ctx, selectedSessionId, options = {}) {
  const persistence = service(ctx, 'sessionPersistence');
  if (!persistence?.list || !persistence?.open) throw new Error('会话存储服务不可用');
  const agents = service(ctx, 'agents'), sessions = service(ctx, 'sessions');
  const roots = (await persistence.list()).filter(item => item?.header?.id && (!selectedSessionId || item.header.id === selectedSessionId));
  const db = await openCache(options.cacheDir), teams = [], errors = [], recordedModels = new Map();
  let cursor = 0;
  try {
    await Promise.all(Array.from({ length: Math.min(2, roots.length) }, async () => {
      while (cursor < roots.length) {
        const row = roots[cursor++], sessionId = String(row.header.id);
        let handle;
        try {
          let active = false;
          try { active = Boolean(sessions?.get?.(sessionId)); } catch { active = true; }
          const revision = typeof row.revision === 'string' && row.revision ? `v2:${row.revision}` : undefined;
          let parsed;
          if (db && revision && !active) {
            try {
              const cached = db.prepare('SELECT data FROM sessions WHERE id = ? AND revision = ?').get(sessionId, revision);
              if (cached) parsed = JSON.parse(cached.data);
            } catch {}
          }
          if (!parsed) {
            if (!active) {
              try { parsed = await parseCompressed(row, sessionId); } catch { /* use the persistence service below */ }
            }
            if (!parsed && !selectedSessionId && !await mayContainTeam(row, active)) parsed = { title: '', rootModel: null, members: [], tasks: [] };
            if (!parsed) {
              handle = await persistence.open(sessionId, 'read');
              const { events } = await handle.read(0, undefined);
              parsed = parseEvents(events, sessionId);
            }
            if (db && revision && !active) {
              try { db.prepare('INSERT INTO sessions (id, revision, data) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision, data=excluded.data').run(sessionId, revision, JSON.stringify(parsed)); } catch {}
            }
          }
          if (parsed.rootModel) recordedModels.set(sessionId, parsed.rootModel);
          if (!parsed.members.length) continue;
          const modelOf = id => { try { return agents?.get?.(id)?.model?.current?.() ?? null; } catch { return null; } };
          teams.push({ id: sessionId, title: parsed.title || sessionId, cwd: row.header.cwd || '', createdAt: row.header.createdAt || 0, model: modelOf(sessionId) ?? parsed.rootModel, ...(selectedSessionId ? { tasks: parsed.tasks } : {}), members: parsed.members.map(member => ({ ...member, model: modelOf(member.id) })) });
        } catch (error) {
          errors.push({ sessionId, message: error instanceof Error ? error.message : String(error) });
        } finally { try { await handle?.close?.(); } catch (error) { errors.push({ sessionId, message: error instanceof Error ? error.message : String(error) }); } }
      }
    }));
  } finally { db?.close(); }
  for (const team of teams) {
    team.model ??= recordedModels.get(team.id) ?? null;
    for (const member of team.members) member.model ??= recordedModels.get(member.id) ?? null;
  }
  teams.sort((a, b) => b.createdAt - a.createdAt);
  return { teams, errors };
}
