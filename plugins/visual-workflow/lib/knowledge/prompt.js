// src/host/knowledge/prompt.js
//
// 知识积累的模型可见措辞：常驻父代理提示词末尾的「知识积累规则」与
// wf_knowledge_recall({action:"guide"}) 返回的「自迭代指引」。
//
// 为什么正文集中在本文件：规则与指引描述的是同一套协议，只是详细程度不同。
// 任何一处单独改写都会让「提示词要求先召回、工具指引却要求先提交」这类矛盾出现。
import { isEnglishSystemLanguage } from '../system-language.js';
/** 常驻规则（精简版）：注入父代理编排/混合提示词与规划期提示词。 */
const KNOWLEDGE_RULE_ZH = `## 知识积累（构建与运行工作流时持续执行）

先在当前工具目录中查询 wf_knowledge_capture、wf_knowledge_recall 和 wf_knowledge_manage；宿主提供工具发现接口时，也应按准确名称查询，并通过返回的入口调用。按实际查询结果报告工具是否可用。技能的版本号和文件摘要以 read 返回的 revision/contentHash 为准。

1. 先召回：规划、改图或排错前，用 wf_knowledge_recall({action:"recall",query:当前目标}) 检索相关技能、已核验用户纠错与错误教训；摘要相关才 read 全文。协议不清楚时用 action:"guide" 查看指引。
2. 沉淀技能：当一套节点拓扑、提示词、工具组合或交接约定被验证可复用时，调 wf_knowledge_capture({kind:"workflow_skill", name, description, whenToUse, content, source})。技能名会自动加 wf- 前缀；正文写清适用场景、步骤、验收标准、反例与注意事项。一次性细节不要写成技能。
3. 沉淀教训：错误被定位并修复后，立即调 wf_knowledge_capture({kind:"error_lesson", problem, rootCause, resolution, optimization, context})，按「现象 → 根因 → 修复 → 优化方向」记录；相同问题会自动合并计数，不要新建重复条目。
4. 用户纠错：组件会将有明确纠错信号的用户消息保存为带来源的 pending 记忆；处理当前会话的待核验项，用 wf_knowledge_manage({action:"review",id,expectedRevision,status:"accepted"或"dismissed",summary,evidence}) 总结改进规则并保留原话。用户要求可以作为偏好证据，技术根因必须另行验证；一次性任务不提升为通用规则。自动识别未覆盖的纠错可用 capture(kind:"user_feedback",text) 补录。
5. 标题和主题：保存知识时生成概括内容的 title 和稳定、可复用的 topic；检索时可用 topic 精确筛选。按主题总结：每次工作流结束前，主动回顾本次运行和用户纠错，按主题总结已经验证的优化方向、可复用做法和经验教训。先检索已有条目，再调用 wf_knowledge_capture 或 wf_experience_learn 保存；没有可复用的新发现时明确说明。保留来源，不将猜测当作事实。当前流程通过验收后，抽象可复用的职责、拓扑、工具契约、参数、交接和门禁，先检索再原地修订已有 workflow_skill；从已核验反馈/教训提炼时用 manage(action:"promote",sourceIds,...)。技能是操作模板；需要保存可执行图模板时仍须通过 wf_graph_patch(scope:"template") 实际写入并读回 tpl-id/revision，不能声称 capture 技能等于保存工作流图。
6. 技能管理：用 manage(action:"list",query) 找准确 wf-* 名称，recall(action:"read") 读取 revision/contentHash；再用 manage(action:"update"或"delete",id,expectedRevision,expectedHash,...)。不要猜路径后用文件编辑工具修改全局技能；权限不足时遵守原生沙箱与审批，不能绕过。删除用户手写或未纳管技能不在本工具权限内。
7. 质量门槛：只保存与任务相关、可复用的知识，记录适用范围、来源和验收证据；不写密钥、个人信息、一次性日志或未经验证的根因。只有工具成功才报告已保存、已更新或已删除。`;
const KNOWLEDGE_RULE_EN = `## Knowledge accumulation (run continuously while building and operating workflows)

Look up wf_knowledge_capture, wf_knowledge_recall and wf_knowledge_manage in the current tool catalog. When the host provides tool discovery, search those exact names and invoke the returned entry points. Report availability from the actual lookup results. Use revision/contentHash returned by read for skill version and content checks.

1. Recall first: before planning, editing or debugging, use wf_knowledge_recall({action:"recall",query:currentGoal}) for relevant skills, accepted corrections and lessons. Read full entries only when relevant; use action:"guide" when the protocol is unclear.
2. Capture skills: once a node topology, prompt pattern, tool combo, or handoff convention is proven reusable, call wf_knowledge_capture({kind:"workflow_skill", name, description, whenToUse, content, source}). Names are automatically prefixed with wf-; the body must state the applicable situation, steps, acceptance criteria, counterexamples, and cautions. Never turn one-off details into a skill.
3. Capture lessons: immediately after an error is diagnosed and fixed, call wf_knowledge_capture({kind:"error_lesson", problem, rootCause, resolution, optimization, context}) in the form "symptom -> root cause -> fix -> optimization direction". Repeated occurrences merge into the same entry; do not create duplicates.
4. User corrections: the component saves recognizable correction messages as pending evidence with provenance. Review current-session items with wf_knowledge_manage(action:"review",id,expectedRevision,status:"accepted"|"dismissed",summary,evidence), retaining the original quote. Explicit requirements support preferences; technical root causes need verification. Do not generalize one-off tasks. Missed corrections can be captured with kind:"user_feedback" and text.
5. Title and topic: supply a descriptive title and a stable reusable topic when capturing knowledge; filter by topic when recalling. Summarize by topic: before finishing each workflow, review the run and user corrections; capture verified optimization opportunities, reusable practices and lessons. Search existing entries first and use wf_knowledge_capture or wf_experience_learn. If there is no reusable finding, say so. Preserve provenance and distinguish hypotheses from verified findings. After acceptance, generalize responsibilities, topology, tool contracts, parameters, handoffs and gates. Search first and update an existing workflow_skill in place; use manage(action:"promote",sourceIds,...) for accepted corrections or diagnosed lessons. A skill is a procedure template. A runnable graph template still needs wf_graph_patch(scope:"template") and readback of its tpl-id/revision; capturing a skill does not save a workflow graph.
6. Skill management: list by query, read the exact wf-* entry, then update/delete with its revision as expectedRevision and contentHash as expectedHash. Do not guess global skill paths and patch them directly. Native sandbox and approval rules still apply; never work around a denial. Unmanaged handwritten skills are outside this tool's deletion scope.
7. Quality gate: retain relevant reusable knowledge with applicability, provenance and verification evidence. No secrets, personal data, one-off logs or speculative root causes. Report saved/updated/deleted only after a successful tool result.`;
/** 常驻知识积累规则（纯函数；按系统语言二选一）。 */
export function knowledgeRuleOf(systemLanguage) {
    return isEnglishSystemLanguage(systemLanguage) ? KNOWLEDGE_RULE_EN : KNOWLEDGE_RULE_ZH;
}
/** 列表投影：空列表给「（无）」/ "(none)"，避免指引里出现空白行。 */
function listText(items, empty, limit = 8) {
    const rows = (Array.isArray(items) ? items : [])
        .map((item) => String(item ?? '').trim())
        .filter(Boolean);
    if (rows.length === 0)
        return empty;
    const shown = rows.slice(0, limit).join('、');
    return rows.length > limit ? `${shown}…` : shown;
}
function listTextEn(items, empty, limit = 8) {
    const rows = (Array.isArray(items) ? items : [])
        .map((item) => String(item ?? '').trim())
        .filter(Boolean);
    if (rows.length === 0)
        return empty;
    const shown = rows.slice(0, limit).join(', ');
    return rows.length > limit ? `${shown}...` : shown;
}
/**
 * 自迭代指引（guide 动作的正文）：把当前知识库事实投影成「下一步该做什么」。
 * 纯函数：同一输入必得同一输出；不做检索、不写盘。
 */
export function knowledgeGuideOf(input) {
    const english = isEnglishSystemLanguage(input?.systemLanguage);
    const skillCount = Number(input?.counts?.workflowSkill ?? 0);
    const lessonCount = Number(input?.counts?.errorLesson ?? 0);
    const skillNames = input?.skills ?? [];
    const recentLessons = input?.recentLessons ?? [];
    if (english) {
        return `## Knowledge library

- Workflow skills: ${skillCount}${skillCount > 0 ? ` (${listTextEn(skillNames, 'none')})` : ''}
- Error lessons: ${lessonCount}${lessonCount > 0 ? ` (latest: ${listTextEn(recentLessons, 'none', 5)})` : ''}
- Retrieval: lexical BM25 over Latin words and CJK bigrams; no embedding service required.

## Self-iteration steps

User feedback: use wf_knowledge_manage(action="list",kind="user_feedback",status="pending") to find correction candidates. Read exact feedback-* ids, then review with summary, evidence and expectedRevision. Accepted corrections become searchable; pending observations do not become verified facts automatically. Promote verified cross-workflow procedures into a parameterized skill with sourceIds. For skill update/delete, read its current revision/contentHash first and use native permission handling.

1. Recall before acting: search with the concrete goal, technology stack, and failure symptom; read full entries by id when a summary looks relevant.
2. Apply with verification: follow a recalled skill's steps, but re-check its \"when to use\" boundary and counterexamples against the current run. Treat a lesson as a hypothesis about the root cause, not a blind fix.
3. Capture while building: promote a proven topology, prompt pattern, tool combo, or handoff convention into a workflow_skill. Keep one skill per reusable capability and update it in place instead of creating near-duplicates.
4. Capture after fixing: record problem, rootCause, resolution, and optimization. A recurring problem must merge into the existing lesson so its occurrence count reflects reality.
5. Close the loop: before finishing, run guide again. Merge duplicate lessons, revise skills with new cautions, and delete or rewrite guidance that turned out to be wrong.
6. Quality gate: no secrets, personal data, one-off logs, or guesses. If nothing generalizes, stop without writing.

## Skill or lesson?

- Use workflow_skill when the knowledge answers \"how to build or operate this kind of workflow again\".
- Use error_lesson when the knowledge answers \"what went wrong, why, and how to prevent it next time\".
- When a lesson recurs in different workflows, keep the lesson and add a caution to the relevant skill; do not duplicate the whole story in both places.`;
    }
    return `## 知识库概况

- 工作流技能：${skillCount} 个${skillCount > 0 ? `（${listText(skillNames, '无')}）` : ''}
- 错误教训：${lessonCount} 条${lessonCount > 0 ? `（最近：${listText(recentLessons, '无', 5)}）` : ''}
- 检索方式：词法 BM25（拉丁词 + 中文二元组），不依赖嵌入服务。

## 自迭代步骤

用户纠错：用 wf_knowledge_manage(action="list",kind="user_feedback",status="pending") 找到待核验记忆，按 feedback-* id 读取原话，再用 summary、evidence 和 expectedRevision 核验。accepted 记忆进入检索，pending 不自动成为已验证事实。跨工作流的稳定做法通过 promote 与 sourceIds 升级为带参数的技能模板。更新/删除技能前读取 revision/contentHash，并遵守原生权限处理。

1. 行动前先召回：用具体目标、技术栈与故障现象检索；摘要相关时再按 id 读取全文，不要只凭标题猜内容。
2. 带验证地套用：按召回技能的步骤执行，但先用「适用场景」与反例核对本次运行；把教训当作对根因的假设，而不是盲目照搬修复。
3. 构建中沉淀：把已验证的拓扑、提示词模式、工具组合或交接约定升级为 workflow_skill。一个可复用能力只保留一个技能，优先原地修订，不要制造近似重复项。
4. 修复后沉淀：记录 problem、rootCause、resolution、optimization。同一问题复发必须合并到既有教训，让 occurrences 如实反映复发次数。
5. 收尾闭环：结束前再跑一次 guide。合并重复教训、把新注意事项补进技能，并改写已被证明错误的指引。
6. 质量门槛：不写密钥、个人信息、一次性日志与猜测；没有可泛化的内容就停止，不要为了写入而写入。

## 技能还是教训？

- 当知识回答「这类工作流下次怎么构建/运行」时，用 workflow_skill。
- 当知识回答「这次为什么错、下次怎么避免」时，用 error_lesson。
- 当同一教训跨工作流反复出现时，保留教训，并把注意事项补进相关技能；不要在两个地方各写一遍完整故事。`;
}
