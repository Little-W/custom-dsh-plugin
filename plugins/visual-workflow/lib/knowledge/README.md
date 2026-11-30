# 知识积累组件（knowledge）

本组件在构建、运行和纠正工作流时积累知识：自动保存用户纠错的来源与原话，由代理核验并总结可复用规则；已验证的操作模式可升级为技能模板，供后续工作流检索、调整与复用。

## 它解决什么问题

工作流构建中的经验通常散落在对话历史里：某套节点拓扑为什么这样连、某个提示词为什么必须加约束、
某次报错的根因是什么，下一次运行往往重新踩坑。本组件区分三类知识：

| 知识类型 | 回答的问题 | 落盘形态 |
|---|---|---|
| `workflow_skill` | 这类工作流下次怎么构建/运行？ | 真实 DSH 技能：`$DSH_HOME/skills/<name>/SKILL.md` |
| `error_lesson` | 这次为什么错、下次怎么避免？ | JSON：`<dataDir>/knowledge/lessons/lesson-*.json` |
| `user_feedback` | 用户纠正了什么、哪些要求可复用？ | JSON：`<dataDir>/knowledge/feedback/feedback-*.json`，保留来源会话、消息 id、原话、摘要、证据与核验状态 |

生成技能统一加 `wf-` 前缀，避免与用户手写技能或其它插件技能重名；同时在插件数据目录维护
`knowledge/skills-index.json` 保存技能元数据（正文仍以 `SKILL.md` 为唯一来源）。

技能索引使用 `revision` 记录修改版本，使用 `contentHash` 保存技能文件的 SHA-256 摘要。组件初始化时会为已有记录补充版本信息，并保留技能正文、创建时间、更新时间和使用次数。调用 `read` 可获取当前版本号和文件摘要；更新与删除使用这两个值检查并发修改。

## 标题与主题

知识条目包含标题和主题。生成时可由智能体提供，未提供时根据条目内容和标签生成。知识库按照主题展示卡片，用户可修改标题和主题；调用 `wf_knowledge_recall` 或 `wf_knowledge_manage` 时可使用 `topic` 筛选。修改时使用当前 `revision`，已有工作流资料卡片保留放入时的内容。

## 三个模型侧工具

### 自动纠错记忆

组件默认监听原生用户消息与持久 inbox 入队事件。出现明确纠错或改进意见时，自动保存为 `pending` 记忆；同一消息的入队、提交与重放按原生消息 id 去重。原始消息提交发生在提示词装配之后，因此入队观察保证纠错能进入第一次模型请求。未核验原话只在来源会话中提示，不作为跨任务已验证事实召回；代理通过 `review` 保存摘要和证据后，`accepted` 条目才进入通用检索。一次性任务或错误推断可标为 `dismissed`。

组件设置 `autoCaptureFeedback: false` 可关闭自动收集；手动工具仍可使用。自动识别采用保守的纠错信号，普通任务、明确拒绝记忆的消息及可识别凭据会被跳过；遗漏的纠错可用 `capture(kind:"user_feedback",text)` 补录。不会为每条消息额外发起后台模型请求。

### `wf_knowledge_manage`

```jsonc
{ "action": "list", "kind": "user_feedback", "status": "pending" }
{ "action": "review", "id": "feedback-...", "expectedRevision": 1,
  "status": "accepted", "summary": "可复用的纠正规则", "evidence": "用户明确要求或实际检查结果" }
{ "action": "promote", "sourceIds": ["feedback-..."], "name": "review-pipeline",
  "description": "适用场景与能力", "whenToUse": "何时使用、何时不用", "content": "参数化流程、工具契约、交接和验收门禁" }
{ "action": "list", "kind": "workflow_skill", "query": "review" }
// 先通过 recall(action:"read") 获取准确名称、revision 和 contentHash
{ "action": "update", "id": "wf-review-pipeline", "expectedRevision": 1, "expectedHash": "...", "content": "修订后的完整正文" }
{ "action": "delete", "id": "wf-review-pipeline", "expectedRevision": 2, "expectedHash": "..." }
```

更新与删除需要新鲜的版本和文件摘要，检测到外部修改时拒绝覆盖。删除只作用于索引中纳管的生成技能：删除 `SKILL.md`、撤销本组件的运行期注册并保存删除标记，保留同目录辅助资源；重复删除幂等，普通自动捕获不会重新创建已删除技能。用户手写或未纳管技能受保护。

技能文件的写入与删除使用 DSH 原生 `fs`、当前会话的沙箱策略及版本保护，不直接绕过文件访问限制。原生沙箱拒绝时，可在允许审批的环境中对同一操作提供 `sandbox_permissions` 与 `justification`；只有原生审批返回 `allowed-once` 才扩大这一调用的模式。知识索引、纠错队列和教训是组件状态，继续保存在配置的 `dataDir`。并发修改通过磁盘锁串行。

技能是可复用的操作模板，不等同于可执行的工作流图。需要沉淀图模板时，代理仍须通过 `wf_graph_patch(scope:"template")` 保存并读回实际 `tpl-*` 与 revision，再在技能中记录适用范围和引用。未通过验收的单次配置不能自动提升成通用模板。

### `wf_knowledge_capture`

沉淀知识，按 `kind` 分派：

```jsonc
// 可复用的工作流技能
{
  "kind": "workflow_skill",
  "name": "parallel-review-pipeline",   // 自动归一为 wf-parallel-review-pipeline
  "description": "并行评审流水线：多评审者 + 汇总裁决",
  "whenToUse": "需要多个独立评审视角且必须给出统一结论时",
  "content": "## 适用场景 ...\n## 步骤 ...\n## 验收标准 ...\n## 反例 ...",
  "tags": ["review", "parallel"],
  "source": "content-review-flow"
}
```

```jsonc
// 已修复的错误教训
{
  "kind": "error_lesson",
  "problem": "节点子代理在第二轮丢失工具权限",
  "rootCause": "工具白名单在创建窗口之外安装，首轮后未重装",
  "resolution": "在 agent/created 创建窗口内安装 restrict，并在冷恢复时重装",
  "optimization": "把「创建窗口内安装」写进节点运行时技能的注意事项",
  "context": "DSH 0.2.x / subagent / combo 工具集",
  "severity": "high",
  "tags": ["subagent", "tool-filter"]
}
```

语义保证：

- 技能名归一为 lower-kebab-case 并自动加 `wf-`；超长/非法名字直接报错，不静默截断。
- 修改已有生成技能时，先 read，再提供 `expectedRevision` 和 `expectedHash`；相同内容的重复捕获幂等。
- 已存在且**不是本组件生成**的 `SKILL.md` 受保护：默认报 `WF_KNOWLEDGE_CONFLICT`，
  只有显式 `overwrite: true` 才覆盖。
- 教训 id 由 `problem + rootCause` 的 SHA-256 指纹决定；同一问题再次捕获会合并到同一文件并
  增加 `occurrences`，不会产生重复条目。
- 字段超预算报 `WF_KNOWLEDGE_VALIDATION`；参数形状错误报 `WF_KNOWLEDGE_BAD_ARGS`；
  文件系统失败报 `WF_KNOWLEDGE_IO`。
- 不写密钥、个人信息、一次性日志与未经验证的猜测。

### `wf_knowledge_recall`

```jsonc
{ "action": "guide" }                                  // 知识库概况 + 自迭代协议
{ "action": "recall", "query": "并行评审", "limit": 8 } // BM25 摘要检索
{ "action": "read", "ids": ["wf-parallel-review-pipeline", "lesson-0123456789abcdef"] }
```

- `guide` 返回计数、技能名、最近教训与分步协议；父代理在**规划前**与**收尾前**各调用一次。
- `recall` 用词法 BM25（拉丁词 + 中文二元组）排序，不依赖嵌入服务；省略 `query` 时按更新时间列出最近条目。
- `read` 按 id 读全文；未知 id 进入 `missing`，不会让整次调用失败。
- 工具只读，无副作用。
- `read` 也接受 `feedback-*`，返回原话、摘要、来源及核验状态；技能条目返回当前 `revision`、`contentHash` 和正文。

## 数据布局

```
<dataDir>/knowledge/
  skills-index.json          # 生成技能元数据（name/description/whenToUse/tags/时间/occurrences）
  lessons/
    lesson-<sha256-16>.json  # 教训本体 + 合并历史（最多 5 条）
  feedback/
    feedback-<sha256-16>.json # 原生用户纠错与核验记录
$DSH_HOME/skills/
  wf-<name>/SKILL.md         # 真实 DSH 技能；frontmatter 含 name/description/whenToUse
```

`$DSH_HOME` 解析与官方 `@deepseek-ai/dsh-home-paths` 同口径：显式 `DSH_HOME` 优先，否则 `~/.dsh`。

## 装配方式

本组件是 `cordis.patch.yml` 中的一条独立 `insert` 行，因此会作为独立组件出现在
DSH 的「包含的组件」列表中，并可单独启停：

```yaml
- insert:
    - id: visual-workflow-knowledge
      name: dsh-visual-workflow/knowledge
      inject: [tools]
      config:
        dataDir: !!js dshHomePath('visual-workflow')
```

`package.json` 的 `exports` 提供 `./knowledge` → `lib/knowledge/index.js` 作为模块入口，
`dataDir` 与 visual-workflow 主组件同源。主组件入口不再用 `ctx.plugin` 挂载本组件，
避免同一工具被注册两次。

本组件声明 `inject: ['tools']`；`skills` 是可选服务，经 `ctx.inject(['skills'], ...)` 接入：

- 接入成功：已生成技能立即注册为运行期技能；每次 capture 后更新同名的运行期注册。
- 接入失败/缺失：知识仍落盘，技能文件由官方 skill-filesystem 在下一次刷新时发现。
- 组件卸载：三个工具、自动记忆观察器与全部运行期技能随 fiber 撤销。

## 提示词接线

`knowledgeRuleOf(systemLanguage)` 的中英文正文集中在 `prompt.js`，被追加到：

- `buildOrchestratorPrompt`（纯编排父代理）
- `buildHybridPrompt`（编排 + 自执行父代理）
- `buildOrgPlanPrompt`（`/arrange` 规划期父代理）

组件还通过原生提示词装配链路，在知识工具可用的模式下持续提供记忆和技能管理协议；关闭角色人设散文不会删除这些操作规则。待核验纠错只注入原会话，不扩散到其他会话，也不重放原消息。

追加发生在模板渲染之后，因此正文可以自由使用 Markdown 与工具名，不会与 `renderTemplate`
的 `{{...}}` 语法冲突。

## 文件职责

| 文件 | 职责 |
|---|---|
| `constants.js` | 知识类型、工具名、字段预算、错误码、路径与 DSH home 解析 |
| `prompt.js` | 常驻规则与自迭代指引（中英双语，纯函数） |
| `store.js` | 教训/索引/SKILL.md 的原子读写与进程内串行 |
| `service.js` | 校验、技能名归一、教训合并、BM25 检索、运行期技能注册 |
| `tool.js` | `wf_knowledge_capture` / `wf_knowledge_recall` 的 schema 与注册 |
| `feedback.js` / `learning.js` | 纠错信号、带来源的去重记录、原生消息观察与当前会话提示词接线 |
| `management.js` | 技能和纠错的查询、核验、晋升、版本保护更新及删除 |
| `native-skill-io.js` | 原生文件系统、沙箱策略、单次审批与文件版本保护 |
| `index.js` | 独立组件入口与可选 skills 接入 |
| `locale/{en,zh}.json` | 组件在 DSH「包含的组件」列表中的名称与说明 |
| `icon.svg` | 组件列表中使用的独立图标 |

## 维护约束

- 新增知识类型时，必须同时更新 `KNOWLEDGE_KINDS`、工具 enum、`service.capture` 分派与检索投影；
  只改一处会让模型看到无法写入的枚举。
- 字段上限只在 `constants.js` 维护；工具描述里的数字从常量插值，不手写。
- 不要改用静默截断「修复」超限：模型会把截断后的内容误认为完整入库。
- 生成技能正文以 `SKILL.md` 为准，索引只存元数据；不要把正文复制进索引形成第二份真相。
