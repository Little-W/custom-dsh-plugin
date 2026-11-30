// Skill files use the same native filesystem, per-session sandbox policy and
// one-shot approval seam as DSH's file tools. Plugin indexes remain host state.
import { createHash } from 'node:crypto';
import { WfError } from '../orchestrator/errors.js';
import { ERR_KNOWLEDGE_ACCESS } from './constants.js';

export function nativeSkillIO(ctx, exec, args, skillsRoot, toolName) {
    let policyPromise;
    const policy = () => policyPromise ??= (async () => {
        exec?.signal?.throwIfAborted();
        const fs = ctx.get('fs');
        if (!fs || typeof fs.writeText !== 'function' || typeof fs.deleteFile !== 'function')
            throw new Error('native filesystem service is required to manage skill files');
        const resolver = ctx.get('sandboxPolicy');
        let standing = resolver?.resolve({ ...(exec?.agent ? { session: exec.agent.session } : {}) });
        if (fs.sandboxMode !== undefined && !standing) throw new Error('native sandboxPolicy is required');
        const requested = args.sandbox_permissions;
        if (requested !== undefined && requested !== standing?.mode) {
            const modes = ['read-only', 'workspace-write', 'danger-full-access'];
            if (!standing || !modes.includes(standing.mode) || !modes.includes(requested) || modes.indexOf(requested) <= modes.indexOf(standing.mode) || !args.justification?.trim())
                throw new Error('sandbox_permissions must be a strictly wider native mode with justification');
            const approval = ctx.get('approval');
            if (!exec?.agent || typeof approval?.request !== 'function') throw new Error('native approval channel is unavailable');
            const outcome = await approval.request({ agent: exec.agent, callId: exec.callId, toolName,
                reason: `escalate sandbox to ${requested}: ${args.justification}`, signal: exec.signal });
            if (outcome !== 'allowed-once') throw new Error(`native approval ${outcome}; this skill operation remains denied`);
            standing = { ...standing, mode: requested };
        } else if (args.justification?.trim() && requested === undefined) throw new Error('justification requires sandbox_permissions');
        return { fs, standing };
    })();
    const mutate = async (path, content, remove) => {
        try {
            const { fs, standing } = await policy();
            const root = await fs.resolve(skillsRoot, { signal: exec?.signal });
            const target = await fs.resolve(path, { signal: exec?.signal });
            if (typeof fs.contains !== 'function' || !fs.contains(root, target)) throw new Error('skill path escapes the managed skills root');
            const info = await fs.stat(target, exec?.signal);
            if (args.expectedHash) {
                const text = info ? await fs.readText(target, exec?.signal) : '';
                const hash = createHash('sha256').update(text).digest('hex');
                if (hash !== args.expectedHash) throw new Error('skill content changed; read it again before retrying');
            }
            exec?.signal?.throwIfAborted();
            if (remove) return await fs.deleteFile(target, info ? { version: info.version } : undefined, exec?.signal, standing);
            return await fs.writeText(target, content, info ? { kind: 'replaceIfVersion', version: info.version } : { kind: 'createIfAbsent' }, exec?.signal, standing);
        } catch (error) {
            if (exec?.signal?.aborted) throw exec.signal.reason;
            const sandboxDenied = error.code === 'FS_SANDBOX_DENIED' || /FS_SANDBOX_DENIED|file access denied under/.test(error.message);
            const hint = sandboxDenied
                ? 'Retry this exact operation with the narrowest wider sandbox_permissions and justification only when native approval is permitted.'
                : 'Keep the current permission boundary; do not repeat a rejected approval or change channels to bypass it. Read the current skill state before any authorized retry.';
            throw new WfError(`WF_KNOWLEDGE_ACCESS: native skill mutation failed: ${error.message}. ${hint}`, ERR_KNOWLEDGE_ACCESS);
        }
    };
    return { write: (path, text) => mutate(path, text, false), delete: path => mutate(path, undefined, true) };
}
