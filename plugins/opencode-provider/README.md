# OpenCode 模型服务

版本：0.1.32

连接并管理 OpenCode 提供的 AI 模型，可在工作台查看模型列表、选择模型和调整参数。Claude 模型可通过工作台内置的兼容方式接入。网络中断后，工作台会尝试从当前进度继续；关闭此插件后，仍可使用工作台自带的模型服务。

支持通过已连接且获准直接令牌共享的 ChatGPT OAuth 调用 OpenAI `web_search`，供网页搜索插件使用。流式响应按输出项合并来源、引用与正文，兼容最后完成事件不携带输出的响应格式。请求仅包含当前搜索词，并要求模型将网页内容视为外部资料。响应大小受到限制，优先保留回答引用的来源；流中断、接口失败或搜索调用未完成时会明确报错。

模型响应流中的 body/header/connect 超时、HTTP 5xx、`server_is_overloaded`、断线和嵌套网络异常会按类型交给 DSH 原生重试机制，最多重试 5 次，使用可取消的指数退避；响应头为 HTTP 200 也不代表响应体已完整读取。用户取消、认证失败和无效请求不作为瞬时断线重试。失败流不会提交为已完成的助手消息，也不会重放先前已经完成的工具步骤。

## 模型来源管理

提供商卡片中的“移除来源”会从可选模型列表移除该来源，并删除插件保存的该来源模型配置；关联账户凭据保留，可在账户管理中单独移除。重新连接提供商或再次添加同名自定义来源后，可恢复使用。

## 原生请求构造

常规模型请求经过嵌入运行时的 `SessionModelRequest.primary`，使用原生会话、缓存亲和、模型参数和 HTTP 请求钩子。DSH 会话 ID 映射到源码 `SessionID.create()` 生成的 ID，映射保存在数据目录 `opencode/global/dsh-native-sessions.json`，重启后继续复用；原始 DSH ID 不写入该文件。没有会话 ID 的独立请求各自生成原生 ID，避免共享一个全局缓存身份。

请求头中的 OpenCode 版本使用实际嵌入的运行时版本 `2.2.5`，插件版本 `0.1.20` 单独放在 `x-dsh-opencode-plugin-version`。客户端名称保持 `agent-studio-dsh`。

DSH 继续提供任务、角色、系统及 developer 指令和实际工具定义。请求只声明本次 DSH 可执行的工具，保留 `read`、`glob`、`grep`、`apply_patch` 等工具的实际名称和参数；原生提示词优化不会恢复已屏蔽的 `edit`、`write`，也不会增加不可执行的 `execute`。工具调用返回 DSH 执行，权限模式、审批和沙箱仍由 DSH 控制。常规路径的内部原生会话禁止原生工具执行；免费模型使用下述原生会话桥接路径。

在仓库根目录执行 `node scripts/test-opencode-native-request.mjs`，可通过桌面 Electron 运行时验证原生请求、工具参数定义、权限指令、会话复用、取消和 OpenAI 模型提示词兼容性；此测试不发送模型生成请求。

模型目录会定期刷新。提供商已连接但目录暂时不可用时，插件会保留现有提供商信息并继续尝试刷新；断开连接后，提供商会从可用列表中移除。

支持 OpenAI GPT-6.2 Sol 和 GPT-6.2 Astra 模型及其可用的快速模式。Responses 请求将系统指令放在输入消息之前，以支持提示词缓存。

## OpenAI 搜索与图片

OpenAI 的 ChatGPT 直接授权支持 Responses 网页搜索。使用 Codex 浏览器或设备码授权时，网页搜索通过 Codex 订阅服务执行，并可使用 `codex_image_generate` 生成和编辑图片。图片引用须来自当前会话，生成结果会保存为会话附件和原始图片。

## OpenAI 账户与额度

在模型与提供商设置中，可添加、重命名、切换和移除 OpenAI 账户。每个 Codex 订阅账户可单独查询使用额度、重置时间及可用 Credits，查询不会改变当前账户。

选择 Codex 订阅模型后，可在会话的模型选择菜单底部打开“查看用量”。面板显示当前账户的用量窗口、剩余比例和重置时间，并提供刷新按钮。

## GitHub Copilot Auto

连接 GitHub Copilot 后，可在模型选择器中选择 `Auto`。插件根据当前会话的用户消息请求 Copilot 选择模型，并在会话授权有效期内复用选择结果。取得结果后，会在模型选择器中显示 Auto 和实际模型名称。模型生成的工具调用仍由 DSH 执行，权限模式和沙箱设置继续生效。

## 免费模型的原生会话桥接

免费模型通过本机 OpenCode 原生服务调用。需要安装 OpenCode 2.2.7 或更新版本；可以使用桌面版的原生服务，也可以使用独立 CLI 服务。插件自动查找 `~/.config/ai.opencode.desktop/cli/*/opencode-cli`，也可用 `DSH_OPENCODE_BIN` 指向 CLI，最后尝试 PATH 中的 `opencode`。服务停止时，插件通过 `service start` 启动本机服务并等待就绪；并发请求共用一次启动操作。已运行的服务直接复用，每个模型步骤重新读取地址和认证信息。服务地址须为本机 HTTP 地址，启动失败、地址无效或认证信息缺失时会显示对应错误。

首次使用时自动安装本机工具桥到 `~/.config/opencode/plugins/dsh-model-bridge`（遵循 `XDG_CONFIG_HOME`），并等待激活；不需要重新编译 DSH 桌面端。工具桥只修改明确绑定的 DSH 临时会话，其他 OpenCode 会话保留原有工具和提示词。模型请求使用实际原生运行时自己的身份和协议，不伪装请求头。调用前同时检查 DSH 与原生目录中的模型价格，只有输入、输出价格均为零时才使用此路径。

每个 DSH 模型步骤创建一个临时原生子会话，导入 DSH 当前保留的对话、真实工具结果、图片和最新 system/developer 指令。历史工具不会重新执行；缺失结果明确标为未知。工作流的监管角色、任务进度和权限说明随每一步更新。稳定父会话只提供亲和身份，不保存另一份工作流状态；其映射保存在 `opencode/global/dsh-native-engine-sessions.json`，重启后复用。

原生会话中的 `read`、`glob`、`grep`、`shell` 有真实 DSH 执行适配；`read.path` 转成 DSH 的 `read.file_path`，`shell` 转成 DSH `bash`。原来的 `bash` 也保留，用于 DSH 专用权限、沙箱等参数。`apply_patch` 与 `bash` 保持直接可调用；工作流、MCP、知识库等其余 DSH 工具保留真实定义，注册进原生 Code Mode 目录，模型通过 `execute` 内的 `search` 发现后按返回的路径调用。一次绑定包含 128 个 DSH 工具时，模型顶层只声明 7 个工具；工具并未删除，DSH 最终仍收到原来的工具名和参数。原生文件、进程、网络和子智能体工具默认拒绝；原生 `execute` 仅能在受限 CodeMode 中计算或编排，不获得额外权限。

任务清单工具 `todo_write` 可直接调用；`todowrite` 使用相同的参数并交给 DSH 执行，使任务状态显示在当前会话中。

模型提出 DSH 工具调用后，传输层收齐当前并行调用、停止原生步骤，再把调用交回 DSH 执行。下一步只导入 DSH 的真实结果，包括错误和权限拒绝。传输层不执行文件或 Shell 操作，不伪造成功结果；因此 DSH 的权限模式、审批和沙箱继续生效。用户取消会中断当前临时会话；结束、异常和取消均清理桥接与临时子会话，不重启或关闭用户的 OpenCode 服务。

[OpenCode 官方文档](https://opencode.ai/docs/console/models/#endpoints)说明免费聊天模型要求在 OpenCode 中使用。原生服务仍可能因额度或服务状态拒绝请求；`Free usage limit reached`、`QuotaExceeded` 等归类为 `QUOTA`，保留原文、HTTP 状态和等待时间，不作为瞬时限流反复重试。普通 HTTP 429、5xx、断线和空响应仍交给 DSH 对应的重试策略。绑定会话关闭原生重复重试，由 DSH 统一持久化和恢复，避免两层重试叠加。每一步重新发现本机服务地址与认证信息，以适应原生服务重启。

## 实际调用验证

在仓库根目录执行：

```sh
# 验证已安装插件，携带真实 DSH 工具定义
node scripts/test-opencode-free-models.mjs --with-dsh-tools --model=deepseek-v4.1-flash-free

# 验证工具移交、真实结果续接、拒绝结果续接和取消
node scripts/test-opencode-free-models.mjs --exercise-tools --model=deepseek-v4.1-flash-free

# 使用已保存的首轮请求验证当前模型
node scripts/test-opencode-free-models.mjs --session=session-UUID --model=deepseek-v4.1-flash-free --exercise-tools

# 安装前使用仓库源码运行相同测试
node scripts/test-opencode-free-models.mjs --source --exercise-tools --model=deepseek-v4.1-flash-free
```

脚本使用桌面 Electron 运行时和实际插件，只调用目录确认免费的模型，不创建 DSH 生产会话。默认只测试短文本；`--with-dsh-tools` 加入安装中真实 `read`、`glob`、`grep`、`bash` 定义。`--exercise-tools` 明确创建自己的临时文本文件，等待模型把读取调用交回测试执行端，由测试执行端读取该文件并回传结果；另外注入拒绝结果并检查模型继续响应，最后验证取消。测试不执行模型发出的任意 Shell 命令，不输出凭据、启动 token 或随机文件内容。成功退出码为 0，失败为 2；失败报告包含阶段。

在包目录执行 `npm run test:recovery`。真实桌面重试集成测试需要使用桌面端 Electron 的 Node 模式，并设置 `DSH_RETRY_TEST_ENTRY` 为该安装中 `@deepseek-ai/dsh-llm-retry/lib/index.js` 的路径。
