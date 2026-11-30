// src/host/knowledge/tool.js
//
// wf_knowledge_capture / wf_knowledge_recall 的工具注册与模型可见契约。
//
// 职责边界：本文件只做「参数 schema → 领域服务 → 稳定输出」的适配；知识校验、
// 合并、检索与落盘全部在 knowledge/service.js。工具之间互不调用。
//
// 提示词规范：description 用官方标准英文，回答「何时调用 / 调用前需要什么 /
// 失败时会发生什么 / 是否产生副作用」，并给出字段预算作为生成引导。
import { DEFAULT_RECALL_LIMIT, KNOWLEDGE_KINDS, LESSON_SEVERITIES, MAX_LESSON_CONTEXT, MAX_LESSON_OPTIMIZATION, MAX_LESSON_PROBLEM, MAX_LESSON_RESOLUTION, MAX_LESSON_ROOT_CAUSE, MAX_READ_IDS, MAX_RECALL_LIMIT, MAX_SKILL_CONTENT, MAX_SKILL_DESCRIPTION, MAX_SKILL_NAME, MAX_SKILL_WHEN_TO_USE, MAX_SOURCE, MAX_TAGS, WF_KNOWLEDGE_CAPTURE, WF_KNOWLEDGE_RECALL, } from './constants.js';
import { defineTool } from '../tools/infrastructure/define-tool.js';
import { registerTool, requireToolsService } from '../tools/infrastructure/register-tool.js';
import { textRender } from '../tools/infrastructure/text-render.js';
import { nativeSkillIO } from './native-skill-io.js';
import { MAX_FEEDBACK_TEXT, MAX_FEEDBACK_SUMMARY, MAX_FEEDBACK_SOURCE_IDS, MAX_KNOWLEDGE_TITLE, MAX_KNOWLEDGE_TOPIC, FEEDBACK_STATUSES, WF_KNOWLEDGE_MANAGE } from './constants.js';

const mutationFields = {
    expectedRevision: { type: 'integer', description: 'For skill update/delete, feedback review, and update_metadata: current revision returned by read.' },
    expectedHash: { type: 'string', description: 'For skill update/delete: exact contentHash from a fresh wf_knowledge_recall(action="read"). External file edits invalidate it.' },
    sandbox_permissions: { type: 'string', enum: ['workspace-write', 'danger-full-access'], description: 'Only retry a native sandbox denial with the narrowest wider mode; native approval must grant this exact operation.' },
    justification: { type: 'string', description: 'Required with a wider sandbox mode: explain why this exact skill-file mutation needs approval.' },
};
function withMutationIO(ctx, service, args, exec, name, operation) {
    return service.store.skillIO.run(nativeSkillIO(ctx, exec, args, service.store.skillsRoot, name), operation);
}
/**
 * 注册 wf_knowledge_capture（全局层；ctx.tools.register）。
 * 返回 disposer：注销失败尽力而为。
 */
export function registerWfKnowledgeCapture(ctx, service) {
    const tools = requireToolsService(ctx, WF_KNOWLEDGE_CAPTURE);
    const definition = defineTool({
        name: WF_KNOWLEDGE_CAPTURE,
        description: 'Accumulate durable knowledge while building or running a workflow. Three kinds: '
            + 'kind="workflow_skill" stores a proven reusable capability (node topology, prompt pattern, tool combo, or handoff convention) as a real DSH skill; it requires name, description and content, and accepts optional whenToUse, tags, source and overwrite. The name is normalized to lower kebab-case and automatically prefixed with "wf-"; the skill is written to $DSH_HOME/skills/<name>/SKILL.md and registered as a runtime skill when the skills service is available. An existing SKILL.md that this tool did not create is protected: the call fails with WF_KNOWLEDGE_CONFLICT unless you explicitly pass overwrite:true after reviewing it. '
            + 'kind="error_lesson" stores a problem that was diagnosed and fixed; it requires problem, rootCause and resolution, and accepts optional optimization, context, severity, tags and source. The id is deterministic from problem+rootCause, so capturing the same problem again merges into the same entry and increments occurrences instead of creating a duplicate. '
            + 'kind="user_feedback" stores the user\'s correction text as pending evidence, not a verified root cause; the caller session is recorded automatically. Review it through wf_knowledge_manage. Existing managed skills require expectedRevision and expectedHash from read before changing them. Skill-file writes use the native filesystem and sandbox; this tool does not grant access to global files. '
            + 'Preconditions: capture only reusable, verified knowledge. Never store secrets, personal data, one-off logs, or unverified guesses. A workflow_skill should answer "how to build or operate this kind of workflow again"; an error_lesson should answer "what went wrong, why, and how to prevent it next time". '
            + 'Failure semantics: missing or malformed fields fail with WF_KNOWLEDGE_BAD_ARGS; over-budget fields fail with WF_KNOWLEDGE_VALIDATION (nothing is silently truncated); an untracked name collision fails with WF_KNOWLEDGE_CONFLICT; filesystem failures fail with WF_KNOWLEDGE_IO. '
            + 'Side effects: a successful call writes files under $DSH_HOME (skills) and the plugin data directory (knowledge index and lessons), and may update a runtime skill registration. Repeated lessons are merged, not appended as new files.',
        parameters: {
            title: { type: 'string', description: `Concise descriptive title, up to ${MAX_KNOWLEDGE_TITLE} characters; generated from content if omitted.` },
            topic: { type: 'string', description: `Reusable subject category, up to ${MAX_KNOWLEDGE_TOPIC} characters; defaults to a tag or 通用.` },
            kind: {
                type: 'string',
                required: true,
                enum: [...KNOWLEDGE_KINDS],
                description: 'workflow_skill: a reusable procedure/template; error_lesson: a verified diagnosis/fix; user_feedback: a pending user correction to review.',
            },
            text: { type: 'string', description: `For user_feedback: exact user correction, up to ${MAX_FEEDBACK_TEXT} characters; do not include credentials.` },
            summary: { type: 'string', description: `For user_feedback: optional provisional summary, up to ${MAX_FEEDBACK_SUMMARY} characters.` },
            ...mutationFields,
            // ── workflow_skill ────────────────────────────────────────────
            name: {
                type: 'string',
                description: `Only for workflow_skill. Capability name; normalized to lower kebab-case and prefixed with "wf-" automatically. Aim for at most ${MAX_SKILL_NAME} characters including the prefix.`,
            },
            description: {
                type: 'string',
                description: `Only for workflow_skill. One-sentence description used by skill discovery. Aim for at most ${MAX_SKILL_DESCRIPTION} characters.`,
            },
            whenToUse: {
                type: 'string',
                description: `Only for workflow_skill. Recognizable future signals that should make an agent load this skill. Aim for at most ${MAX_SKILL_WHEN_TO_USE} characters.`,
            },
            content: {
                type: 'string',
                description: `Only for workflow_skill. Full Markdown body: applicable situation, steps, acceptance criteria, counterexamples and cautions. Aim for at most ${MAX_SKILL_CONTENT} characters.`,
            },
            // ── error_lesson ──────────────────────────────────────────────
            problem: {
                type: 'string',
                description: `Only for error_lesson. The observable symptom or failure. Aim for at most ${MAX_LESSON_PROBLEM} characters.`,
            },
            rootCause: {
                type: 'string',
                description: `Only for error_lesson. The verified root cause, not a guess. Aim for at most ${MAX_LESSON_ROOT_CAUSE} characters.`,
            },
            resolution: {
                type: 'string',
                description: `Only for error_lesson. The concrete fix that was applied and verified. Aim for at most ${MAX_LESSON_RESOLUTION} characters.`,
            },
            optimization: {
                type: 'string',
                description: `Only for error_lesson. The forward-looking optimization direction that prevents recurrence. Aim for at most ${MAX_LESSON_OPTIMIZATION} characters.`,
            },
            context: {
                type: 'string',
                description: `Only for error_lesson. The workflow/module/stack context needed to judge whether the lesson applies. Aim for at most ${MAX_LESSON_CONTEXT} characters.`,
            },
            severity: {
                type: 'string',
                enum: [...LESSON_SEVERITIES],
                description: 'Only for error_lesson. Impact level; defaults to "medium" when omitted.',
            },
            // ── shared ────────────────────────────────────────────────────
            tags: {
                type: 'array',
                items: { type: 'string', description: 'A short retrieval tag.' },
                description: `Optional retrieval tags shared by both kinds. At most ${MAX_TAGS} tags; at most 64 characters each; duplicates are removed.`,
            },
            source: {
                type: 'string',
                description: `Optional provenance: the workflow name or module where the knowledge was learned. Aim for at most ${MAX_SOURCE} characters.`,
            },
            overwrite: {
                type: 'boolean',
                description: 'Only for workflow_skill. Explicitly replace an untracked file or restore a deleted skill after the user requests it. Do not set this automatically to defeat a collision/deletion. Managed edits still require a fresh revision/hash.',
            },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: true,
                description: 'kind="workflow_skill": id/name/created/updated/overwroteUntracked/occurrences/path/skillsRoot/runtimeRegistered. kind="error_lesson": id/created/merged/occurrences/severity/path.',
            },
            render: textRender,
        },
        async execute(args, exec) {
            const input = { ...args, ...(args?.kind === 'user_feedback' ? { sessionId: String(exec?.agent?.id ?? '') } : {}) };
            return withMutationIO(ctx, service, input, exec, WF_KNOWLEDGE_CAPTURE, () => service.capture(input));
        },
    });
    return registerTool(tools, definition);
}
/**
 * 注册 wf_knowledge_recall（全局层；ctx.tools.register）。
 * 返回 disposer：注销失败尽力而为。
 */
export function registerWfKnowledgeRecall(ctx, service) {
    const tools = requireToolsService(ctx, WF_KNOWLEDGE_RECALL);
    const definition = defineTool({
        name: WF_KNOWLEDGE_RECALL,
        description: 'Read the workflow knowledge base and its self-iteration protocol. '
            + 'action="guide" returns the library overview, generated workflow-skill names, recent error lessons, and the step-by-step accumulation/self-iteration protocol; call it before planning or editing a workflow and again before finishing a round. '
            + 'action="recall" returns summary hits scored by lexical BM25 (Latin words plus CJK bigrams); query is optional (omit it to list recent entries), kind optionally filters to workflow_skill or error_lesson, and limit is capped at ' + MAX_RECALL_LIMIT + '. '
            + 'action="read" returns full entries by exact ids: wf-* skills with current revision/contentHash, lesson-* diagnoses, and feedback-* corrections with review status; at most ' + MAX_READ_IDS + ' ids per call. Pending feedback is excluded from general recall until accepted. '
            + 'Preconditions: use recall before read; only read full entries whose summaries look relevant, so context is not flooded. '
            + 'Failure semantics: a missing or unknown action, a malformed query/kind/limit, or an empty/oversized ids array fails with WF_KNOWLEDGE_BAD_ARGS; filesystem failures fail with WF_KNOWLEDGE_IO. Unknown ids are reported in missing instead of failing the whole call. '
            + 'Side effects: none; this tool is read-only.',
        parameters: {
            action: {
                type: 'string',
                required: true,
                enum: ['guide', 'recall', 'read'],
                description: 'guide = library overview + self-iteration protocol; recall = summary hits; read = full entries by ids.',
            },
            topic: { type: 'string', description: 'Optional exact subject category for recall.' },
            query: {
                type: 'string',
                description: 'Only for recall. Concrete goal, technology stack, or failure symptom. Omit it to list recent entries instead of searching.',
            },
            kind: {
                type: 'string',
                enum: [...KNOWLEDGE_KINDS],
                description: 'Only for recall. Optional filter: workflow_skill or error_lesson. Omit to search both.',
            },
            limit: {
                type: 'integer',
                description: `Only for recall. Maximum number of hits; defaults to ${DEFAULT_RECALL_LIMIT} and is capped at ${MAX_RECALL_LIMIT}.`,
            },
            ids: {
                type: 'array',
                items: { type: 'string', description: 'A generated skill name (wf-* or the bare name) or a lesson-* id.' },
                description: `Only for read. Non-empty list of ids to load in full; at most ${MAX_READ_IDS} per call.`,
            },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: true,
                description: 'action="guide": counts/skills/recentLessons/protocol. action="recall": query/kind/total/source/hits. action="read": entries/missing.',
            },
            render: textRender,
        },
        async execute(args) {
            return service.recall(args ?? {});
        },
    });
    return registerTool(tools, definition);
}

export function registerWfKnowledgeManage(ctx, service) {
    const tools = requireToolsService(ctx, WF_KNOWLEDGE_MANAGE);
    return registerTool(tools, defineTool({
        name: WF_KNOWLEDGE_MANAGE,
        description: 'Manage the owned workflow knowledge library by exact id. list is read-only: filter by kind/query/status/sessionId, then read relevant ids with wf_knowledge_recall. '
            + 'update_metadata changes title and topic for any managed entry using expectedRevision. list and recall can filter by exact topic. '
            + 'review summarizes a feedback-* correction as accepted or dismissed with evidence and expectedRevision; it preserves the user quote and provenance. '
            + 'promote creates/updates a reusable workflow skill from accepted feedback or diagnosed lessons: supply verified sourceIds, name, description, applicability (whenToUse), and a parameterized content body with steps, tool contracts and acceptance gates. '
            + 'update changes a managed wf-* skill in place; delete removes only its SKILL.md, records a tombstone and unregisters this component\'s runtime contribution; supporting resources are preserved. '
            + 'update/delete require expectedRevision and expectedHash from a current read. Untracked user skills are never deleted. Skill-file mutations use native filesystem policy and native one-shot approval on escalation; never use this tool to bypass a denial. Tool results are the evidence for successful memory changes.',
        parameters: {
            action: { type: 'string', required: true, enum: ['list', 'review', 'promote', 'update', 'update_metadata', 'delete'] },
            id: { type: 'string', description: 'Exact feedback-* id for review or exact managed wf-* name for update/delete; obtain it from list/read, not filesystem guesses.' },
            kind: { type: 'string', enum: [...KNOWLEDGE_KINDS], description: 'Optional list filter.' },
            query: { type: 'string', description: 'Optional name/description/summary substring filter for list.' },
            title: { type: 'string', description: `Knowledge title, up to ${MAX_KNOWLEDGE_TITLE} characters.` },
            topic: { type: 'string', description: `Exact subject category filter, or new topic for update_metadata, up to ${MAX_KNOWLEDGE_TOPIC} characters.` },
            status: { type: 'string', enum: [...FEEDBACK_STATUSES], description: 'Feedback list filter or accepted/dismissed review decision.' },
            sessionId: { type: 'string', description: 'Optional list filter for correction provenance.' },
            limit: { type: 'integer', description: `List page size, up to ${MAX_RECALL_LIMIT}.` },
            offset: { type: 'integer', description: 'List pagination offset; follow nextOffset to browse more matches.' },
            summary: { type: 'string', description: `Review: reusable correction, up to ${MAX_FEEDBACK_SUMMARY} characters.` },
            evidence: { type: 'string', description: `Review: observed verification or explicit user requirement supporting the summary; up to ${MAX_FEEDBACK_SUMMARY} characters.` },
            sourceIds: { type: 'array', items: { type: 'string' }, description: `Promote: 1..${MAX_FEEDBACK_SOURCE_IDS} accepted feedback-* or diagnosed lesson-* ids.` },
            name: { type: 'string', description: `Promote: capability name, wf-* lower-kebab-case, up to ${MAX_SKILL_NAME}.` },
            description: { type: 'string', description: `Skill discovery description, up to ${MAX_SKILL_DESCRIPTION} characters.` },
            whenToUse: { type: 'string', description: `Skill applicability and exclusions, up to ${MAX_SKILL_WHEN_TO_USE} characters.` },
            content: { type: 'string', description: `Full reusable skill body, up to ${MAX_SKILL_CONTENT} characters. Parameterize project paths/roles; do not present one run's details as universal rules.` },
            tags: { type: 'array', items: { type: 'string' }, description: `Optional skill retrieval tags, up to ${MAX_TAGS}.` },
            ...mutationFields,
        },
        output: { schema: { type: 'object', additionalProperties: true }, render: textRender },
        execute: (args, exec) => withMutationIO(ctx, service, args, exec, WF_KNOWLEDGE_MANAGE, () => service.manage(args)),
    }));
}
