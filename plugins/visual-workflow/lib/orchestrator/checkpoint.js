// Workflow recovery keeps native Session logs as the authority for messages,
// task boards and inboxes. These detached views provide a checkpoint/context,
// never replay old task revisions or messages back into the native journal.
import { parentPromptVariantOf } from './directive.js';
import { roleIdentityOf } from './role-identity.js';

export function conversationCheckpoint(sessionId, events, status = 'inactive', previous) {
    const seed = previous ? structuredClone(previous) : undefined;
    const members = new Map((seed?.team?.members ?? []).map(member => [member.id, member]));
    const tasks = new Map((seed?.team?.tasks ?? []).map(task => [task.id, task]));
    const messages = new Map((seed?.team?.messages ?? []).map(message => [message.id, message]));
    const inbox = seed?.inbox ?? { 'next-turn': [], 'next-step': [] };
    let todos = seed?.todos ?? [], lastTask = seed?.lastTask ?? '', lastOutput = seed?.lastOutput ?? '';
    for (const event of events) {
        const data = event.data ?? {};
        if (event.type === 'todo/write' && Array.isArray(data.todos)) todos = data.todos;
        if (event.type === 'agent/inbox/spliced' && inbox[data.target]) {
            inbox[data.target].splice(data.start, data.removedCount ?? 0, ...(data.inserted ?? []));
        }
        if (data.teamId === sessionId) {
            if (event.type === 'team/member' && data.member?.id) members.set(data.member.id, data.member);
            if (event.type === 'team/task' && data.task?.id) tasks.set(data.task.id, data.task);
            if (event.type === 'team/message/queued' && data.message?.id) messages.set(data.message.id, { ...data.message, delivered: false });
            if (event.type === 'team/message/delivered' && messages.has(data.messageId)) messages.get(data.messageId).delivered = true;
        }
        const text = (data.message?.content ?? data.content ?? []).filter(block => block.type === 'text').map(block => block.text).join('\n');
        if (event.type === 'user/message' && text && (data.message?.source ?? data.source)?.kind !== 'runtime-context') lastTask = text;
        if (event.type === 'assistant/message' && text) lastOutput = text;
    }
    return structuredClone({ sessionId, status, eventSeq: events.at(-1)?.seq ?? seed?.eventSeq ?? -1, todos,
        lastTask, lastOutput, inbox,
        team: { members: [...members.values()], tasks: [...tasks.values()], messages: [...messages.values()] },
    });
}

export function parentRoleContract(flow, mode) {
    const variant = parentPromptVariantOf(flow);
    const parent = flow.nodes.find(node => node.kind === 'parent');
    const responsibility = variant === 'orchestrator'
        ? '你是监管与调度者：把节点任务派给对应子智能体，监督验收、协调交接，不亲自代做成员任务。You supervise and delegate; do not replace the workers.'
        : variant === 'hybrid'
            ? `你负责监管调度；仅可执行父节点 ${parent?.id} 自身明确分配的任务，其他节点仍由对应子智能体完成。Delegate all other nodes; only execute your own parent-node assignment.`
            : '你是此流程的父执行节点；按该节点任务执行，不凭空创建其他角色。';
    return `## 工作流运行角色 / Persistent workflow role
workflowId=${flow.id}; mode=${mode}; role=${variant}
工作流：${flow.name ?? flow.id}
目标：${flow.description ?? ''}
${responsibility}
此职责在对话、压缩、暂停、宿主重启和续跑后继续有效。恢复时先读取 wf_org_catalog({ids:["instance"]}) 的保存状态，核对原子智能体、任务板、待处理消息和节点产出，再调度未完成的工作。
保留原任务的负责人、依赖、revision 和消息队列；不得把中断当作新任务、清空任务板、重复创建原成员或跳过验收。已完成节点不重跑；原子会话不在线代表需要冷恢复，不代表其历史已消失。
${mode === 'mode2' ? '使用 wf_run_node_wait 调度节点并等待完成。' : '使用 wf_run_node 异步调度，使用 wf_wait_agent 等待已有节点。'}
停止和审批边界由原生运行时执行；历史上 running 的子进程不能假称仍在运行，先核实实际状态。`;
}

export function checkpointContext(snapshot) {
    if (!snapshot) return '';
    const saved = snapshot.checkpoint;
    const facts = {
        runId: snapshot.id, resumedFromRunId: snapshot.resumedFromRunId, status: snapshot.status,
        nodes: snapshot.nodes.map(node => ({ nodeId: node.nodeId, childId: node.childId, status: node.status,
            attempts: node.attempts, previousStatus: node.recovery?.previousStatus,
            outputSummary: node.outputSummary?.slice(0, 500), stopReason: node.stopReason })),
        decisions: snapshot.decisions ?? [],
        conversations: (saved?.conversations ?? []).map(view => ({ sessionId: view.sessionId, status: view.status,
            eventSeq: view.eventSeq, diagnostic: view.diagnostic, todos: view.todos,
            currentAssignment: view.lastTask?.slice(0, 1800), lastOutput: view.lastOutput?.slice(0, 700),
            inbox: Object.fromEntries(Object.entries(view.inbox ?? {}).map(([target, messages]) => [target,
                messages.map(message => ({ id: message.id, source: message.source,
                    text: (message.content ?? []).filter(block => block.type === 'text').map(block => block.text).join('\n').slice(0, 500) }))])),
            team: view.team ? { members: view.team.members,
                tasks: [...view.team.tasks].sort((a, b) => Number(a.status === 'completed') - Number(b.status === 'completed')),
                pendingMessages: view.team.messages.filter(message => !message.delivered).map(message => ({ id: message.id, senderId: message.senderId,
                    targetId: message.targetId, text: message.content?.filter(block => block.type === 'text').map(block => block.text).join('\n').slice(0, 600) })),
            } : undefined,
        })),
    };
    const text = JSON.stringify(facts);
    // The complete checkpoint is available through wf_org_catalog. Keep the
    // always-present context bounded without changing persisted/native data.
    return `## 工作流恢复状态 / Workflow checkpoint
这是保存状态的只读视图；不会再次投递历史消息或覆盖原生任务板。先核对任务与负责人，再继续调度。历史状态不证明进程仍在运行。
${text.length <= 32000 ? text : text.slice(0, 32000) + '\n[视图已截断；完整状态请通过 wf_org_catalog({ids:["instance"]}) 读取]'}
原始会话日志是消息、任务 revision 与队列的权威来源；不要根据此摘要重新创建或批量重发它们。`;
}

export async function captureWorkflowCheckpoint(runtime, entry) {
    const snapshot = entry.snapshot;
    const previous = new Map((snapshot.checkpoint?.conversations ?? []).map(item => [item.sessionId, item]));
    const read = runtime.deps.agents.captureSessionState;
    const ids = new Set([snapshot.sessionId, ...previous.keys(),
        ...(runtime.deps.agents.liveDescendantSessionIds?.(snapshot.sessionId) ?? []),
        ...snapshot.nodes.flatMap(node => node.childId ? [node.childId] : [])]);
    const conversations = [];
    if (typeof read === 'function') {
        const root = await read.call(runtime.deps.agents, snapshot.sessionId);
        if (root) {
            conversations.push(root); ids.delete(snapshot.sessionId);
            for (const member of root.team?.members ?? []) if (member.id) ids.add(member.id);
        }
        for (const id of ids) {
            try {
                const view = await read.call(runtime.deps.agents, id);
                if (view) {
                    conversations.push(view);
                    for (const member of view.team?.members ?? []) if (member.id) ids.add(member.id);
                }
                else if (previous.has(id)) conversations.push({ ...previous.get(id), status: 'unavailable' });
            } catch (error) {
                conversations.push({ ...(previous.get(id) ?? { sessionId: id }), status: 'unavailable', diagnostic: String(error.message ?? error) });
            }
        }
    } else conversations.push(...previous.values());
    snapshot.checkpoint = { version: 1, capturedAt: new Date(runtime.now()).toISOString(), conversations };
    snapshot.runtime = { callCount: entry.callCount, attempts: [...entry.attempts], loopCounters: [...entry.loopCounters] };
}

export function restoreChildBindings(runtime, entry) {
    const { snapshot, baseFlow: flow } = entry;
    const invalidated = new Set(snapshot.rollback?.invalidatedNodeIds ?? []);
    for (const node of snapshot.nodes) {
        if (!node.childId || invalidated.has(node.nodeId) || !flow.nodes.some(item => item.id === node.nodeId && item.kind === 'agent')) continue;
        const role = flow.nodes.find(item => item.id === node.nodeId);
        runtime.childIndex.set(node.childId, { sessionId: snapshot.sessionId, flowId: snapshot.flowId, nodeId: node.nodeId, ...roleIdentityOf(role) });
        runtime.childByNode.set(node.nodeId, node.childId);
        // Only actual live execution may retain running/inflight. A dead
        // process becomes pending with its old assignment/history preserved.
        if (runtime.deps.agents.getChildAgent?.(node.childId)?.status === 'running') {
            node.status = 'running'; entry.inflight.add(node.childId);
        }
    }
}
