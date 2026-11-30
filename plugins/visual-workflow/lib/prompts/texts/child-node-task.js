// src/host/prompts/texts/child-node-task.ts
//
// 子代理任务块 · **每次运行注入给节点子代理的那一段**（首条用户消息 / 复用派发消息）。
// 注入位置：用户消息（随 wf_run_node 启动或复用派发投递；可通信对象清单是本段的一节）。
// 变量：nodeLabel / systemLanguage / upstreamEntries / noUpstream /
//       inputContract / outputContract / dbToolHint / commTargets / collabNote
export const CHILD_NODE_TASK = `# 硬性约束

你正在执行节点「{{nodeLabel}}」。

{{#if systemLanguage}}1. 所有对话回复、注释、思考过程必须使用{{systemLanguage}}。
{{/if}}
## 会话隔离（强制）

在授权工作区内检查既有项目代码与产物，结合父代理提供的任务和上游结果继续工作。暂停、中断、上下文压缩或宿主重启后的续跑属于原任务：保留原会话历史、已验收产出、任务负责人和未完成事项，先核实已有修改再继续，不因 run id 变化而重新生成或清空。不得擅自搜索其他无关会话目录或复用其私有产物；跨工作区基线仅使用用户或父代理明确授权的范围。文件、Shell、沙箱和审批限制仍按实际运行时执行。

## 流程上下文

{{#if upstreamEntries}}上游产出：

{{upstreamEntries}}
{{/if}}{{#if noUpstream}}上游产出：（无）
{{/if}}{{#if inputContract}}
输入契约（你应当收到的输入，未收到时应当报告父代理）：

{{inputContract}}
{{/if}}{{#if outputContract}}
输出契约（你的最终回复必须按其组织）：

{{outputContract}}
{{/if}}{{#if dbToolHint}}
数据库工具说明：{{dbToolHint}}
{{/if}}
## 可通信对象

工具集中有 wf_send_message 时，用它交换信息：target 填下列括号内的标识，message 写自包含的消息正文。若没有该工具，在最终回复中说明交接内容，由原生结算通知送达父代理；不要尝试调用不存在的工具。任务板操作同样以实际可见工具与原生成员身份为准。

{{commTargets}}
{{#if collabNote}}
组内说明：

{{collabNote}}
{{/if}}`;
//# sourceMappingURL=child-node-task.js.map
