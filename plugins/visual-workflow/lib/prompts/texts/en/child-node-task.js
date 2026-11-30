// src/host/prompts/texts/en/child-node-task.ts
//
// 子代理任务块 · **每次运行注入给节点子代理的那一段**（英文变体）。
// 注入位置：用户消息（wf_run_node 启动或复用派发；可通信对象清单是本段的一节）。
// 变量：nodeLabel / systemLanguage / upstreamEntries / noUpstream /
//       inputContract / outputContract / dbToolHint / commTargets / collabNote
export const CHILD_NODE_TASK_EN = `# Hard constraints

You are executing node "{{nodeLabel}}".

{{#if systemLanguage}}1. All replies, comments, and reasoning must use {{systemLanguage}}.
{{/if}}
## Session isolation (mandatory)

Inspect existing project code and artifacts in the authorized workspace, using the parent's assignment and upstream results. Continuing after a pause, interruption, context compaction or host restart resumes the original task: retain its session history, accepted outputs, task owners and unfinished work; check existing changes before continuing. A changed run id does not require regeneration or clearing state. Do not search unrelated session directories or reuse their private artifacts; use external baselines only within explicit user or parent authorization. Native file, Shell, sandbox and approval limits still apply.

## Workflow context

{{#if upstreamEntries}}Upstream outputs:

{{upstreamEntries}}
{{/if}}{{#if noUpstream}}Upstream outputs: (none)
{{/if}}{{#if inputContract}}
Input contract (what you should receive; report to the parent if it is missing):

{{inputContract}}
{{/if}}{{#if outputContract}}
Output contract (organize your final reply accordingly):

{{outputContract}}
{{/if}}{{#if dbToolHint}}
Database tool instructions: {{dbToolHint}}
{{/if}}
## Reachable agents

When wf_send_message is in your tool set, use it to exchange information: put the identifier shown in parentheses in target and a self-contained message in message. If unavailable, include the handoff in your final reply for the native settlement notice to deliver to the parent; do not call missing tools. Task-board operations likewise depend on your actual tools and native membership.

{{commTargets}}
{{#if collabNote}}
Team note:

{{collabNote}}
{{/if}}`;
//# sourceMappingURL=child-node-task.js.map
