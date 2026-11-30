import { isAbsolute } from 'node:path';
import { httpError } from '../api/http.js';

const queues = new WeakMap();
const activeError = () => httpError(409, '请先停止此会话、子智能体、后台任务和工作流，再切换工作目录。', 'WF_SESSION_ACTIVE');

/** Read durable native state without starting an agent just to open its inspector. */
export async function instanceDirectory(ctx, host, sessionId) {
    const agent = ctx.get('agents')?.get?.(sessionId);
    const session = agent?.session ?? ctx.get('sessions')?.get?.(sessionId);
    if (session) return ctx.get('workingDirectory')?.get?.(session) ?? session.header?.cwd ?? null;
    const persistence = ctx.get('sessionPersistence');
    if (persistence?.open) {
        const handle = await persistence.open(sessionId, 'read');
        try {
            const snapshot = await handle.read();
            const events = snapshot.events ?? snapshot;
            const latest = Array.isArray(events) ? events.findLast(event => event.type === 'working-directory/change') : undefined;
            return latest?.data?.cwd ?? handle.header?.cwd ?? null;
        } finally { await handle.close(); }
    }
    return await host.sessionCwdOf?.(sessionId) ?? null;
}

async function sessionFamily(ctx, sessionId) {
    const rows = await ctx.get('sessionPersistence')?.list?.() ?? [];
    const headers = rows.map(row => row.header).filter(Boolean);
    for (const agent of ctx.get('agents')?.list?.() ?? [])
        if (!headers.some(header => header.id === agent.id)) headers.push({ ...agent.session.header, id: agent.id });
    const ids = new Set([sessionId]);
    let size;
    do {
        size = ids.size;
        for (const header of headers)
            if (header.origin === 'subagent' && ids.has(header.parentSession)) ids.add(header.id);
    } while (size !== ids.size);
    return [...ids];
}

async function assertIdle(ctx, host, ids) {
    for (const id of ids) {
        const activity = typeof ctx.waterfall === 'function'
            ? await ctx.waterfall('workspace/session-activity', { sessionId: id }, async () => []) : [];
        if (activity?.length || ctx.get('agents')?.get?.(id)?.status === 'running'
            || host.orchestrator?.activeRunsForSession?.(id)?.length) throw activeError();
        for (const service of await host.store?.listServices?.(id) ?? []) {
            if (service.status === 'running' || host.serviceManager?.starting?.has?.(service.id)) throw activeError();
        }
    }
}

/** Native directory events preserve identity, history, permissions and workflow checkpoints. */
export function switchInstanceDirectory(ctx, host, sessionId, directory) {
    const previous = queues.get(ctx) ?? Promise.resolve();
    const result = previous.then(async () => {
        if (typeof directory !== 'string' || !isAbsolute(directory.trim()))
            throw httpError(400, '请选择已有工作区，或填写已存在的绝对目录路径。', 'WF_DIRECTORY_INVALID');
        const directories = ctx.get('workingDirectory');
        const controller = ctx.get('sessionController');
        if (typeof directories?.set !== 'function' || typeof controller?.resolveAgent !== 'function')
            throw httpError(501, '当前宿主不支持修改会话工作目录。', 'WF_DIRECTORY_UNAVAILABLE');
        const ids = await sessionFamily(ctx, sessionId);
        await assertIdle(ctx, host, ids);
        // Resolve the whole family before writing, including inactive persisted children.
        const agents = [];
        for (const id of ids) {
            const live = ctx.get('agents')?.get?.(id);
            const resolved = live ? { agent: live } : await controller.resolveAgent(id);
            if (!resolved?.agent) throw httpError(409, resolved?.error?.message ?? `无法打开会话：${id}`);
            agents.push(resolved.agent);
        }
        await assertIdle(ctx, host, ids);
        const changed = [];
        try {
            for (const agent of agents) {
                await assertIdle(ctx, host, ids);
                const before = directories.get(agent.session);
                const after = await directories.set(agent, directory.trim());
                changed.push({ agent, before });
                if (typeof after !== 'string') throw new Error('宿主未返回有效工作目录');
            }
            await ctx.get('sessionPersistence')?.flush?.();
        } catch (error) {
            const rollbackErrors = [];
            for (const { agent, before } of changed.reverse()) {
                try { await directories.set(agent, before); } catch (rollback) { rollbackErrors.push(String(rollback)); }
            }
            await ctx.get('sessionPersistence')?.flush?.();
            if (rollbackErrors.length) throw httpError(500, `${String(error)}；部分目录未能恢复，请刷新检查：${rollbackErrors.join('; ')}`);
            throw error;
        }
    });
    queues.set(ctx, result.catch(() => {}));
    return result;
}
