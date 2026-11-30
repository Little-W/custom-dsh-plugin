import assert from 'node:assert/strict';
import test from 'node:test';
import { fork } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

for (const grouped of [false, true]) test(`SIGKILL then native restart restores ${grouped ? 'grouped Team member' : 'ordinary worker'}, supervisor delegation and original board`, {
    skip: !process.env.DSH_WORKFLOW_TEST_ENTRY, timeout: 45000,
}, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'workflow-crash-recovery-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const spawn = mode => {
        const child = fork(fileURLToPath(new URL('./recovery-runtime.mjs', import.meta.url)), [mode, directory], {
            execPath: process.execPath, execArgv: [], env: { ...process.env, DSH_RECOVERY_GROUPED: grouped ? '1' : '0', ELECTRON_RUN_AS_NODE: '1' }, silent: true,
        });
        let output = '';
        child.stdout.on('data', data => { output += data; }); child.stderr.on('data', data => { output += data; if (process.env.DSH_RECOVERY_DEBUG) process.stderr.write(data); });
        t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
        const result = Promise.race([once(child, 'message').then(([value]) => value), once(child, 'exit').then(([code]) => { throw new Error(`native ${mode} exited ${code}: ${output}`); })]);
        return { child, result };
    };
    const seed = spawn('seed'); const saved = await seed.result;
    assert.equal(saved.ok, true);
    const exited = once(seed.child, 'exit'); seed.child.kill('SIGKILL'); await exited;
    const resumed = await spawn('resume').result;
    assert.equal(resumed.workerId, saved.workerId);
    assert.equal(resumed.boardPreserved, true); assert.equal(resumed.roleRestored, true); assert.equal(resumed.delegatedAfterRestart, true);
});
