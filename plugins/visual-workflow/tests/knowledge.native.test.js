import assert from 'node:assert/strict';
import test from 'node:test';
import { fork } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

test('native AgentLoop lists mixed knowledge, learns feedback and manages a skill with sandbox approval', { skip: !process.env.DSH_WORKFLOW_TEST_ENTRY, timeout: 20000 }, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'workflow-knowledge-native-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const child = fork(fileURLToPath(new URL('./knowledge-runtime.mjs', import.meta.url)), [directory], {
        execPath: process.execPath, execArgv: [], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, silent: true,
    });
    t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
    let output = ''; child.stdout.on('data', data => { output += data; }); child.stderr.on('data', data => { output += data; });
    const result = await Promise.race([once(child, 'message').then(([message]) => message), once(child, 'exit').then(([code]) => { throw new Error(`native knowledge exited ${code}: ${output}`); })]);
    assert.deepEqual(result, { ok: true, nativeSkill: true, automaticFeedback: true, sandboxDenial: true, auditedApproval: true, losslessLists: true });
});
