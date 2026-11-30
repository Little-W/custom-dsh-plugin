import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KnowledgeService } from '../lib/knowledge/service.js';
import { registerSafely, resolveDataDir } from '../lib/knowledge/component.js';

async function setup(t) {
    const directory = await mkdtemp(join(tmpdir(), 'workflow-knowledge-resilience-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    return {
        directory,
        dataDir: join(directory, 'data'),
        env: { DSH_HOME: join(directory, 'home') },
    };
}

test('service.start retries initialization after a transient failure', async t => {
    const { dataDir, env } = await setup(t);
    const service = new KnowledgeService({ dataDir, env });
    t.after(() => service.dispose());
    let attempts = 0;
    const init = service.store.init.bind(service.store);
    service.store.init = async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('EACCES: transient init failure');
        return init();
    };
    await assert.rejects(() => service.start(), /transient init failure/);
    await service.start();
    assert.equal(attempts, 2, 'a rejected init must not poison the cached ready promise');
    // 缓存恢复后仍应与后续调用共用同一次成功初始化。
    await service.start();
    assert.equal(attempts, 2);
});

test('registerSafely isolates a failing registration from the rest of the component', () => {
    const registered = [];
    const errors = [];
    const disposed = [];
    const ctx = {
        effect(callback) {
            const dispose = callback();
            disposed.push(dispose);
            return () => { if (typeof dispose === 'function') dispose(); };
        },
    };
    const logger = { error: message => errors.push(message) };
    const register = name => () => {
        if (name === 'wf_knowledge_recall') throw new Error('duplicate tool name');
        registered.push(name);
        return () => { };
    };
    for (const name of ['wf_knowledge_capture', 'wf_knowledge_recall', 'wf_knowledge_manage'])
        assert.doesNotThrow(() => registerSafely(ctx, logger, name, register(name)));
    assert.deepEqual(registered, ['wf_knowledge_capture', 'wf_knowledge_manage']);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /cannot register wf_knowledge_recall: duplicate tool name/);
    for (const dispose of disposed) dispose();
});

test('resolveDataDir prefers config and falls back to $DSH_HOME', async t => {
    const { env } = await setup(t);
    assert.equal(resolveDataDir({ dataDir: '/explicit/path' }, env), '/explicit/path');
    assert.equal(resolveDataDir({ dataDir: '' }, env), join(env.DSH_HOME, 'visual-workflow'));
    assert.equal(resolveDataDir({}, env), join(env.DSH_HOME, 'visual-workflow'));
    assert.equal(resolveDataDir({ dataDir: '  ' }, {}), '');
    assert.equal(resolveDataDir(undefined, {}), '');
});

test('attaching unchanged skills twice does not re-register them', async t => {
    const { dataDir, env } = await setup(t);
    const service = new KnowledgeService({ dataDir, env });
    t.after(() => service.dispose());
    await service.capture({
        kind: 'workflow_skill',
        name: 'stable-runtime-skill',
        description: 'A skill used to prove unchanged runtime skills are not re-registered.',
        whenToUse: 'When checking catalog churn for the knowledge component.',
        content: 'Read the stored skill, then keep the runtime contribution stable.',
    });
    const calls = [];
    const skills = { register(definition) { calls.push(definition.name); return () => { }; } };
    service.attachSkills(skills);
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual(calls, ['wf-stable-runtime-skill']);
    service.attachSkills(skills);
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual(calls, ['wf-stable-runtime-skill'], 'unchanged content must not churn the skill catalog');
});
