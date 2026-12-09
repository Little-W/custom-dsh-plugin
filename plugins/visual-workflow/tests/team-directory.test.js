import test from 'node:test';
import assert from 'node:assert/strict';
import { readTeamDirectory } from '../lib/team/directory.js';
import { registerRoutes } from '../lib/api/routes.js';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';

test('uses recorded model selections for inactive team members', async () => {
  const persistence = {
    async list() { return [{ header: { id: 'root' } }, { header: { id: 'child' } }]; },
    async open(id) { return { async read() { return { events: id === 'root'
      ? [{ type: 'team/member', data: { member: { id: 'child', name: '工程师' } } }, { type: 'request/header', data: { header: { config: { provider: 'root-provider', model: 'root-model' } } } }]
      : [{ type: 'request/header', data: { header: { config: { provider: 'old', model: 'old' } } } }, { type: 'model/selection', data: { provider: 'provider', model: 'selected', reasoningEffort: 'high' } }] }; }, async close() {} }; },
  };
  const result = await readTeamDirectory({ get: name => name === 'sessionPersistence' ? persistence : undefined });
  assert.deepEqual(result.teams[0].model, { provider: 'root-provider', model: 'root-model' });
  assert.deepEqual(result.teams[0].members[0].model, { provider: 'provider', model: 'selected', reasoningEffort: 'high' });
});

test('discovers compressed team histories and refreshes the persistent cache when revisions change', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wf-team-cache-'));
  try {
    const path = join(dir, 'session.v4.jsonl.zstd');
    const save = async name => writeFile(path, Buffer.concat([zstdCompressSync(Buffer.from('{"type":"session"}\n')), zstdCompressSync(Buffer.from(JSON.stringify({ type: 'team/member', data: { member: { id: 'child', name } } }) + '\n'))]));
    await save('工程师');
    let revision = 'one', name = '工程师', reads = 0;
    const persistence = {
      async list() { return [{ header: { id: 'root' }, revision, location: { kind: 'jsonl', path } }]; },
      async open() { reads++; return { async read() { return { events: [{ type: 'team/member', data: { member: { id: 'child', name } } }] }; }, async close() {} }; },
    };
    const ctx = { get: key => key === 'sessionPersistence' ? persistence : undefined };
    assert.equal((await readTeamDirectory(ctx, undefined, { cacheDir: dir })).teams[0].members[0].name, '工程师');
    assert.equal((await readTeamDirectory(ctx, undefined, { cacheDir: dir })).teams[0].members[0].name, '工程师');
    assert.equal(reads, 0);
    revision = 'two'; name = '设计师'; await save(name);
    assert.equal((await readTeamDirectory(ctx, undefined, { cacheDir: dir })).teams[0].members[0].name, '设计师');
    assert.equal(reads, 0);
    assert.equal((await readTeamDirectory(ctx, 'root', { cacheDir: dir })).teams[0].members[0].name, '设计师');
    assert.equal(reads, 0);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('reads team logs and active sessions while avoiding unrelated stored histories', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wf-team-directory-'));
  try {
    const plain = join(dir, 'plain.jsonl'), team = join(dir, 'team.jsonl');
    await writeFile(plain, '{"type":"message"}\n');
    await writeFile(team, ' '.repeat(256 * 1024 - 5) + 'team/member');
    const opened = [];
    const rows = ['plain', 'team', 'active'].map(id => ({ header: { id }, location: { kind: 'jsonl', path: id === 'team' ? team : plain } }));
    const persistence = { async list() { return rows; }, async open(id) { opened.push(id); return { async read() { return { events: [{ type: 'team/member', data: { member: { id: 'child' } } }] }; }, async close() {} }; } };
    const ctx = { get(name) { return name === 'sessionPersistence' ? persistence : name === 'sessions' ? { get: id => id === 'active' ? {} : undefined } : undefined; } };
    const result = await readTeamDirectory(ctx);
    assert.deepEqual(opened.sort(), ['active', 'team']);
    assert.equal(result.teams.length, 2);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('lists team sessions and their latest roster while closing every session', async () => {
  const closed = [];
  const logs = {
    root: [{ type: 'session/title', data: { title: '设计项目' } }, { type: 'team/member', data: { member: { id: 'child', name: '设计师', phase: 'provisioning' } } }, { type: 'team/member', data: { member: { id: 'child', name: '设计师', phase: 'active' } } }],
    empty: [], child: [],
  };
  const persistence = {
    async list() { return [{ header: { id: 'root', cwd: '/project', createdAt: 3 } }, { header: { id: 'empty' } }, { header: { id: 'child', parentSession: 'root' } }]; },
    async open(id) { return { async read() { return { events: logs[id] }; }, async close() { closed.push(id); } }; },
  };
  const ctx = { get(name) { return name === 'sessionPersistence' ? persistence : name === 'agents' ? { get(id) { return id === 'child' ? { model: { current: () => ({ provider: 'test', model: 'small', reasoningEffort: 'high' }) } } : undefined; } } : undefined; } };
  const result = await readTeamDirectory(ctx);
  assert.deepEqual(result.errors, []);
  assert.equal(result.teams.length, 1);
  assert.equal(result.teams[0].title, '设计项目');
  assert.equal(result.teams[0].members[0].phase, 'active');
  assert.equal(result.teams[0].members[0].model.reasoningEffort, 'high');
  assert.deepEqual(closed.sort(), ['child', 'empty', 'root']);
});

test('reports unreadable sessions and preserves other teams', async () => {
  const persistence = { async list() { return [{ header: { id: 'bad' } }, { header: { id: 'good' } }]; }, async open(id) { if (id === 'bad') throw Error('读取失败'); return { async read() { return { events: [{ type: 'team/member', data: { member: { id: 'member' } } }] }; }, async close() {} }; } };
  const result = await readTeamDirectory({ get: name => name === 'sessionPersistence' ? persistence : undefined });
  assert.equal(result.teams[0].id, 'good');
  assert.equal(result.errors[0].sessionId, 'bad');
});

test('workflow HTTP endpoint returns the team directory', async () => {
  const persistence = { async list() { return [{ header: { id: 'root' } }]; }, async open() { return { async read() { return { events: [{ type: 'team/member', data: { member: { id: 'child', name: '工程师' } } }] }; }, async close() {} }; } };
  let handler;
  const web = { register(route) { handler = route.handler; return () => {}; } };
  const ctx = { get(name) { return name === 'webServer' ? web : name === 'sessionPersistence' ? persistence : undefined; } };
  registerRoutes(ctx, {});
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/visual-workflow/team-directory`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ args: {} }) });
    assert.equal(response.status, 200);
    const value = await response.json();
    assert.equal(value.ok, true);
    assert.equal(value.value.teams[0].members[0].name, '工程师');
  } finally { await new Promise(resolve => server.close(resolve)); }
});
