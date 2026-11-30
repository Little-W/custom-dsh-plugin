// 组件装配期的两个纯逻辑帮手：数据目录解析与单点注册隔离。
// 单独成文件是为了可测：index.js 还依赖宿主提供的 @deepseek-ai/schemastery，
// 在插件目录里无法直接 import，装配期逻辑因此单独抽出。
import { join } from 'node:path';

/**
 * 解析知识数据目录：优先使用显式配置，其次回退到 $DSH_HOME/visual-workflow。
 *
 * 为什么需要回退：cordis.patch.yml 用 `dshHomePath('visual-workflow')` 计算该值，
 * 配置求值失败或返回空串时组件原本会整体退出，模型侧三个工具随之消失（表现为
 * 「工具时有时无」）。回退到环境变量能把这种配置抖动降级为可用目录，而不是让
 * 工具从可用列表中消失。
 */
export function resolveDataDir(config, env = process.env) {
    const configured = String(config?.dataDir ?? '').trim();
    if (configured)
        return configured;
    const home = String(env?.DSH_HOME ?? '').trim();
    return home ? join(home, 'visual-workflow') : '';
}

/**
 * 注册一个工具/钩子：单点失败只记日志并降级为空 disposer。
 *
 * 为什么必须隔离：cordis 在 apply 抛错时会回滚本 fiber 已注册的一切，一个工具
 * 注册失败（如 tools 服务形状漂移或同名注册冲突）会让其余工具一起消失，直到
 * fiber 被重新 apply。隔离后组件始终健康，剩余工具继续可用。
 */
export function registerSafely(ctx, logger, label, register) {
    ctx.effect(() => {
        try {
            return register();
        }
        catch (error) {
            logger.error?.(`[visual-workflow] knowledge: cannot register ${label}: ${error?.message ?? error}`);
            return () => { };
        }
    }, `visualWorkflowKnowledge.${label}`);
}
