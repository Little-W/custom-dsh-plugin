// Lifecycle operations apply only to knowledge owned by this component.
// File hashes guard edits made outside the index; native IO enforces sandbox.
import { knowledgeMetadata, validateKnowledgeMetadata } from './metadata.js';
import { createHash } from 'node:crypto';
import { WfError } from '../orchestrator/errors.js';
import { MAX_FEEDBACK_SUMMARY, MAX_FEEDBACK_SOURCE_IDS, MAX_RECALL_LIMIT } from './constants.js';

export const skillHash = text => createHash('sha256').update(text).digest('hex');
const fail = (code, message) => { throw new WfError(`${code}: ${message}`, code); };

export async function manageKnowledge(service, input) {
    const action = String(input.action ?? '');
    if (action === 'list') {
        const kind = input.kind;
        const skills = !kind || kind === 'workflow_skill' ? await service.store.listSkillEntries() : [];
        const lessons = !kind || kind === 'error_lesson' ? await service.store.listLessons() : [];
        let feedback = !kind || kind === 'user_feedback' ? await service.store.listFeedback() : [];
        if (input.sessionId) feedback = feedback.filter(item => item.sessionId === input.sessionId);
        if (input.status) feedback = feedback.filter(item => item.status === input.status);
        const limit = input.limit ?? MAX_RECALL_LIMIT;
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_RECALL_LIMIT) fail('WF_KNOWLEDGE_BAD_ARGS', `limit must be 1..${MAX_RECALL_LIMIT}`);
        const offset = input.offset ?? 0;
        if (!Number.isSafeInteger(offset) || offset < 0) fail('WF_KNOWLEDGE_BAD_ARGS', 'offset must be a non-negative integer');
        const query = String(input.query ?? '').trim().toLowerCase();
        const topic = String(input.topic ?? '').trim().toLocaleLowerCase();
        const rows = [...skills.map(item => ({ ...item, id: item.name })), ...lessons, ...feedback]
            .filter(item => (!topic || knowledgeMetadata(item).topic.toLocaleLowerCase() === topic) && (!query || [item.name, item.description, item.problem, item.summary, item.text, knowledgeMetadata(item).title, knowledgeMetadata(item).topic].filter(Boolean).join('\n').toLowerCase().includes(query)));
        return { action, total: rows.length, offset, nextOffset: offset + limit < rows.length ? offset + limit : null,
            entries: rows.slice(offset, offset + limit).map(({ id, kind, name, description, summary, problem, title, topic, tags,
            revision, contentHash, status, updatedAt, source, sessionId }) => Object.fromEntries(Object.entries({ id, kind, name, description, ...knowledgeMetadata({id, name, description, summary, problem, title, topic, tags}),
                summary: summary || problem, revision: revision ?? 1, contentHash, status, updatedAt, source, sessionId })
                .filter(([, value]) => value !== undefined))), truncated: offset + limit < rows.length };
    }
    const id = String(input.id ?? input.name ?? '').trim();
    if (action === 'update_metadata') {
        const patch = validateKnowledgeMetadata(input);
        const isSkill = id.startsWith('wf-'), isLesson = id.startsWith('lesson-');
        const lock = isSkill ? `skill:${id}` : isLesson ? `lesson:${id}` : id;
        return service.store._withLock(lock, async () => {
            const entry = isSkill ? await service.store.getSkillEntry(id) : isLesson ? await service.store.getLesson(id) : await service.store.getFeedback(id);
            if (!entry || entry.deletedAt) fail('WF_KNOWLEDGE_NOT_FOUND', `knowledge ${id} was not found`);
            if (input.expectedRevision !== (entry.revision ?? 1)) fail('WF_KNOWLEDGE_CONFLICT', 'knowledge revision changed; read it again');
            const next = { ...entry, ...knowledgeMetadata(entry), ...patch, revision: (entry.revision ?? 1) + 1, updatedAt: new Date(service.now()).toISOString() };
            if (isSkill) await service.store.putSkillEntry(next); else if (isLesson) await service.store.writeLesson(next); else await service.store.writeFeedback(next);
            return { id, kind: next.kind, ...knowledgeMetadata(next), revision: next.revision };
        });
    }
    if (action === 'review') {
        return service.store._withLock(id, async () => {
            const entry = await service.store.getFeedback(id);
            if (!entry) fail('WF_KNOWLEDGE_NOT_FOUND', `feedback ${id} was not found; list it first`);
            if (input.expectedRevision !== entry.revision) fail('WF_KNOWLEDGE_CONFLICT', 'feedback revision changed; read it again');
            if (!['accepted', 'dismissed'].includes(input.status)) fail('WF_KNOWLEDGE_BAD_ARGS', 'review status must be accepted or dismissed');
            const summary = String(input.summary ?? '').trim(), evidence = String(input.evidence ?? '').trim();
            if (!summary || !evidence || summary.length > MAX_FEEDBACK_SUMMARY || evidence.length > MAX_FEEDBACK_SUMMARY)
                fail('WF_KNOWLEDGE_VALIDATION', `review needs summary and evidence within ${MAX_FEEDBACK_SUMMARY} characters each`);
            const next = { ...entry, status: input.status, summary, evidence, revision: entry.revision + 1, updatedAt: new Date(service.now()).toISOString() };
            await service.store.writeFeedback(next);
            return next;
        });
    }
    if (action === 'promote') {
        const ids = input.sourceIds;
        if (!Array.isArray(ids) || !ids.length || ids.length > MAX_FEEDBACK_SOURCE_IDS) fail('WF_KNOWLEDGE_BAD_ARGS', `promote needs 1..${MAX_FEEDBACK_SOURCE_IDS} verified sourceIds`);
        for (const sourceId of ids) {
            const source = String(sourceId).startsWith('feedback-') ? await service.store.getFeedback(sourceId) : await service.store.getLesson(sourceId);
            if (!source || (source.kind === 'user_feedback' && source.status !== 'accepted')) fail('WF_KNOWLEDGE_VALIDATION', `source ${sourceId} must be an accepted feedback or diagnosed lesson`);
        }
        return service.capture({ ...input, kind: 'workflow_skill', source: String(ids[0]) });
    }
    if (action === 'update') {
        const entry = await service.store.getSkillEntry(id);
        if (!entry || entry.deletedAt) fail('WF_KNOWLEDGE_NOT_FOUND', 'update requires an exact managed wf-* name; list/read it first');
        return service.capture({ ...entry, ...input, kind: 'workflow_skill', name: id });
    }
    if (action !== 'delete') fail('WF_KNOWLEDGE_BAD_ARGS', 'action must be list, review, promote, update or delete');
    return service.store._withLock(`skill:${id}`, async () => {
        const entry = await service.store.getSkillEntry(id);
        if (!entry) fail('WF_KNOWLEDGE_NOT_FOUND', 'delete only manages indexed generated skills; list/read the exact wf-* name first');
        if (entry.deletedAt) return { id, deleted: true, alreadyDeleted: true, revision: entry.revision };
        const exists = await service.store.hasSkillFile(id);
        const hash = exists ? skillHash(await service.store.readSkillMarkdown(id)) : entry.contentHash;
        if (input.expectedRevision !== (entry.revision ?? 1) || input.expectedHash !== hash)
            fail('WF_KNOWLEDGE_CONFLICT', 'delete requires expectedRevision and expectedHash from a current read');
        if (exists) await service.store.deleteSkillMarkdown(id); // failure leaves index and runtime registration untouched
        const next = { ...entry, deletedAt: new Date(service.now()).toISOString(), revision: (entry.revision ?? 1) + 1 };
        await service.store.putSkillEntry(next);
        service.runtimeDisposers.get(id)?.();
        service.runtimeDisposers.delete(id);
        return { id, deleted: true, revision: next.revision, path: entry.path };
    });
}
