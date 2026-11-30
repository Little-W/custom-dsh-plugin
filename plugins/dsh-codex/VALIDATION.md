# 验证记录

## 0.3.1 文件编辑气泡（2026-11-10）

- `npm run check` 通过；`npm test`：50 通过、0 失败，2 个可选宿主测试未配置而跳过。
- 新增 7 个测试，覆盖多文件、新建/删除/移动、流式参数、失败与中断、历史无调用窗口、Windows 路径、PTC 子调用、原始数据不可变，以及客户端晚注册和卸载。
- 浏览器中使用 DSH 0.2.2-rc.1 的真实 `FileMutationRow`、`ToolRow`、`DiffBlock` 与真实 `PartialArguments` 渲染隔离夹具；修改、新建、删除分别显示 `+1 -1`、`+2 -0`、`+0 -2`，路径点击传入正确绝对路径，展开后显示原生 diff。
- 这是原生组件的隔离浏览器检查，不是用户运行中的真实会话端到端检查；本次仅修改客户端投影，工具执行器及权限不变。

## 0.3.0 验证记录

日期：2026-11-10

## 本次结果

在 Node.js v24.22.1、npm 11.9.0 环境执行了 JavaScript 语法检查、插件行为测试，以及使用真实 DSH 服务的集成测试。

```text
npm run check
exit code: 0

npm test
52 tests
50 passed
0 failed
2 skipped
```

| 检查组 | 结果 | 主要覆盖 |
| --- | --- | --- |
| 全局行为与通用模板 | 8 通过，1 跳过 | 保留 persona/原生工具/模式/上下文，PTC 与无工具场景、重复组装、角色过滤后的恢复、全局清单。 |
| 提示词来源与渲染 | 14 通过 | 默认不读取外部模板，精确模型/缓存/别名，风格导入，缺失工具，原生/PTC 调用，幂等，所有 10 个快照的渲染。 |
| 工具运行时 | 20 通过 | 不重复注册，晚注册与 scope，定义/模式限制，卸载恢复，正则原义，文件诊断，补丁源/目标观察，实际 SVG 转 PNG。 |
| 真实 DSH 服务 | 8 通过 | 7 个集成场景与外层测试组均成功；使用真实注册表、作用域、SystemPrompt 和 NativeToolExecutor。 |
| Desktop agent loop | 1 跳过 | 完整 Desktop 安装未提供。 |

## 真实服务检查

`tests/host` 固定 Cordis 4.1.0 与 DSH 0.2.2-rc.1。集成测试实际经过 NativeToolExecutor 执行读取、目录与补丁能力，并检查：

- 全局和后注册工具得到增强，原生参数与返回结果保持一致。
- 作用域内工具覆盖与限制，以及每一步的工具准入集合保持有效。
- 原生 executor 从 `definitions()` 生成的模型声明不再暴露 `edit`、`write`。
- 后注册的 scoped 补丁工具正确记录观察信息，不把工具泄露到全局作用域。
- 插件卸载恢复执行函数和工具投影，不删除其他组件的 scoped 工具。
- 多个真实插件实例共用增强时，首个实例卸载后能力继续可用，最后一个卸载后恢复原状。
- 完整自定义 persona 在 DSH 最终提示词组装中保持权威。

测试使用受控文件系统和工具定义夹具，覆盖真实服务与执行框架的接合。它不是对完整 Desktop UI、所有具体宿主文件系统后端或每一种 DSH 版本的端到端验证。

## 两项跳过说明

1. 附件未包含外部 `visual-workflow` 插件。跨插件真实角色过滤检查明确跳过；插件自身的角色保留与过滤行为已由独立测试和真实 SystemPrompt 验证。
2. 附件未包含完整 DSH Desktop 安装。实际 agent loop 的失败恢复/取消集成检查明确跳过，可设置 `DSH_WORKFLOW_TEST_ENTRY` 后运行。

没有将上述跳过项记为通过，也没有声称已在用户桌面环境中完成安装、激活或界面验证。

## 复现

在源码目录中执行：

```bash
npm ci --ignore-scripts
npm run check
npm ci --prefix tests/host --ignore-scripts
npm test
```

仅运行真实服务检查：

```bash
npm run test:host
```

原始检查输出保存在 `validation-check.log` 与 `validation-test.log`。源码包未携带 `node_modules`；依赖版本由源码附带的锁文件固定；根目录的 pnpm 锁文件也已同步补齐依赖。
