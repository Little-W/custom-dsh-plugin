import { readFile } from 'node:fs/promises';
import { join, basename, isAbsolute } from 'node:path';

const terminal = new Set(['completed', 'failed', 'cancelled', 'timed_out', 'interrupted']);

export function parseSubmittedJob(value, owner) {
  const block = value?.content?.find(item => item?.type === 'text');
  if (!block) throw new Error('EDA job response does not contain a job record');
  const job = JSON.parse(block.text);
  if (!/^[0-9a-f-]{36}$/i.test(job.id) || !isAbsolute(job.directory) || basename(job.directory) !== job.id || job.ownerSessionId !== owner)
    throw new Error('EDA job response has an invalid identity or owner');
  return job;
}

export function registerEdaBackgroundJob({ registry, job, owner, toolCall, cancel, intervalMs = 500, read = readFile }) {
  let timer, wake, cancelled = false;
  const pause = () => new Promise(resolve => { wake = resolve; timer = setTimeout(resolve, intervalMs); timer.unref?.(); });
  return registry.start({
    kind: 'eda', label: `EDA ${job.tool} · ${job.id}`, owner, toolCall,
    run(handle) {
      handle.updateProgress(`EDA ${job.id} · running`);
      const done = (async () => {
        let errors = 0;
        for (;;) {
          try {
            const current = JSON.parse(await read(join(job.directory, 'job.json'), 'utf8'));
            if (current.id !== job.id || current.ownerSessionId !== owner) throw new Error('EDA job identity changed');
            errors = 0;
            if (terminal.has(current.status)) {
              const status = current.status === 'completed' ? 'completed' : current.status === 'cancelled' ? 'killed' : 'failed';
              const result = JSON.stringify({ edaJobId: job.id, status: current.status, directory: job.directory,
                exitCode: current.exitCode ?? null, acceptance: current.acceptance, error: current.error });
              return { status, detail: `EDA ${job.id}: ${current.status}`, result };
            }
            if (current.status !== 'running') throw new Error(`Unknown EDA job status: ${current.status}`);
            try { process.kill(current.ownerPid, 0); } catch (error) {
              if (error.code === 'ESRCH') return { status: 'failed', detail: `EDA ${job.id}: owner process exited; inspect retained job files` };
            }
          } catch (error) {
            if (++errors >= 60) return { status: 'failed', detail: `EDA ${job.id}: unable to observe job status: ${String(error)}` };
          }
          await pause();
        }
      })().catch(error => ({ status: 'failed', detail: `EDA ${job.id}: ${String(error)}` }));
      return { done, cancel: () => {
        if (cancelled) return;
        cancelled = true;
        void Promise.resolve().then(cancel).catch(error => handle.append(`EDA cancellation request failed: ${String(error)}\n`, {channel: 'log'}));
        clearTimeout(timer); wake?.();
      } };
    },
  });
}
