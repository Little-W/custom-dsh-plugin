import { MAX_KNOWLEDGE_TITLE, MAX_KNOWLEDGE_TOPIC } from './constants.js';
import { WfError } from '../orchestrator/errors.js';
const short = (value, max) => String(value ?? '').replace(/\s+/gu, ' ').trim().slice(0, max);
export function knowledgeMetadata(entry) {
    return { title: short(entry.title || entry.summary || entry.problem || entry.description || entry.text || entry.name || entry.id, MAX_KNOWLEDGE_TITLE) || '未命名知识',
        topic: short(entry.topic || entry.tags?.[0], MAX_KNOWLEDGE_TOPIC) || '通用' };
}
export function validateKnowledgeMetadata(input) {
    const out = {};
    for (const [key, limit] of [['title', MAX_KNOWLEDGE_TITLE], ['topic', MAX_KNOWLEDGE_TOPIC]]) {
        if (input[key] === undefined) continue;
        const value = String(input[key] ?? '').replace(/\s+/gu, ' ').trim();
        if (!value || value.length > limit) throw new WfError(`WF_KNOWLEDGE_VALIDATION: ${key} must be 1..${limit} characters`, 'WF_KNOWLEDGE_VALIDATION');
        out[key] = value;
    }
    if (!Object.keys(out).length) throw new WfError('WF_KNOWLEDGE_BAD_ARGS: supply a title or topic', 'WF_KNOWLEDGE_BAD_ARGS');
    return out;
}
