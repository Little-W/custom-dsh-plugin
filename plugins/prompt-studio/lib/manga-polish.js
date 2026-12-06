import fs from "node:fs";
import { ProjectError } from "./projects.js";
import { modelText } from "./model-settings.js";
import { mangaRegistry, mangaInstructions, compileManga } from "./manga-layout.js";
import { extractTypography, typographyDescription } from "./text-typography.js";
import { requireEnglishProse } from "./layout-polish.js";
import { sceneGuide, sceneSummary } from "./scene-panels.js";
import { checkFidelity } from "./fidelity-check.js";

function validText(value) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 10000 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
}

function readSkill() {
  try {
    const root = new URL("../data/moss-manga-skill/", import.meta.url);
    return ["SKILL.md", "references/layout-rules.md", "references/node-contract.md"]
      .map((name) => fs.readFileSync(new URL(name, root), "utf8")).join("\n\n");
  } catch { throw new ProjectError(503, "无法读取 MOSS 漫画版式技能。 "); }
}

function parseContent(output) {
  const markers = output.match(/^[ \t]*```[^\r\n]*/gm) || [];
  let json = output.trim();
  if (markers.length) {
    const match = output.match(/^[ \t]*```(?:json)?[ \t]*\r?\n([\s\S]*?)^[ \t]*```[ \t]*(?:\r?\n|$)/im);
    if (markers.length !== 2 || !match) throw new ProjectError(422, "漫画模型需返回一个完整的 JSON 代码块。 ");
    json = match[1];
  }
  try { return JSON.parse(json); }
  catch { throw new ProjectError(422, "漫画模型返回的 JSON 无效。 "); }
}

export async function polishManga(request, result, settings) {
  const registry = mangaRegistry(request.layout, result.layoutDraft);
  const inputs = registry.entries;
  const geometry = registry.layout.panels.map(({ position, slots, shapes, layer }) => ({ position, slots, ...(shapes ? { shapes } : {}), ...(layer !== undefined ? { layer } : {}) }));
  const prompt = `${mangaInstructions(registry.layout)}\n\n【漫画技能】\n${readSkill()}\n\n【当前项目与输出范围】\n以下内容及槽位来自用户当前画布。每个输入项都是已定位的画面元素；逐项保留其 panel、slot 和 label，全部各输出一次。sceneMode 为 separate 的背景限制在自身区域，环境和天气独立；overlap 为可重叠的背景区域，不新增分格。前景人物可连续跨越分格。sceneMode 可省略或原样返回，不能更改。准确文字的 text 必须逐字保留，包括空格和换行；不得增删人物、文字或元素，不得更改任何坐标。未列出的辅助槽位是版式参考，不要输出。带 U 编号的槽位是用户自由绘制的区域标识，不代表独立分格。geometry 中的槽位使用中心坐标 yxyx，供理解构图和遮挡，不写入输出。请使用上文原节点的 summary/items JSON 格式，保留已有角色身份、外貌、服饰、动作、神态、色彩、环境、接触与遮挡等具体信息，并以充分、连贯的英文画面描述表达；可合并重复内容，不得以概括句替代具体事实，也不附加输入原文作为重复段落。此调用不能运行工具，不要声称执行了脚本或采样。\n\n<project>\n${JSON.stringify({ summary: result.layoutDraft.summary, items: inputs, style: result.stylePrefix || request.style, width: result.width, height: result.height, geometry })}\n</project>`;
  let raw;
  const fonts = inputs.map((item, index) => ({ panel: item.panel, slot: item.slot, fontFamily: result.layoutDraft.items[index].fontFamily })).filter((item) => item.fontFamily);
  try { raw = await modelText(await settings.prepare(settings.get().polish), [{ type: "text", text: `${prompt}\n\n技能仅可用于校验用户提供的内容，不得从技能中增加任何描述。禁止增加用户未提供的外貌、服饰、动作、场景或其他事实。请主动综合当前画布中的各区域、内容和位置关系生成 summary.caption；用户场景文字是补充要求，即使其为空也要依据画布生成。保持跨格关系，不编造未提供的具体细节；人物动作留在对应人物区域，不写进全局环境描述。对于以下列出的文字元素，额外返回 fontStyle 字段，用英文准确描述其字体；其他元素不得返回 fontStyle。caption 不要包含 Typography 字段。字体列表：${JSON.stringify(fonts)}` }]); }
  catch (error) { if (error instanceof ProjectError) throw error; throw new ProjectError(502, "漫画模型调用失败，请检查模型服务和网络。 "); }
  const parsed = parseContent(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !parsed.summary || !validText(parsed.summary.caption) || !Array.isArray(parsed.items) || parsed.items.length !== inputs.length) throw new ProjectError(422, "漫画模型返回的页面或元素数量无效。 ");
  const allowedRoot = new Set(["summary", "items", "layout"]);
  const allowedSummary = new Set(["caption", "canvas", "palette", "meta"]);
  if (Object.keys(parsed).some((key) => !allowedRoot.has(key)) || Object.keys(parsed.summary).some((key) => !allowedSummary.has(key))) throw new ProjectError(422, "漫画模型返回了不支持的字段。 ");
  for (const key of ["palette", "meta"]) {
    if (parsed.summary[key] !== undefined && (!Array.isArray(parsed.summary[key]) || parsed.summary[key].some((part) => !validText(part)))) throw new ProjectError(422, "漫画模型返回的页面属性无效。 ");
  }
  const found = new Map();
  const allowedItem = new Set(["panel", "slot", "label", "caption", "text", "tags", "palette", "sceneMode", "fontStyle"]);
  for (const item of parsed.items) {
    if (!item || typeof item !== "object" || Array.isArray(item) || Object.keys(item).some((key) => !allowedItem.has(key)) || !Number.isInteger(item.panel) || typeof item.slot !== "string" || !validText(item.caption)) throw new ProjectError(422, "漫画模型返回的元素无效。 ");
    const key = `${item.panel}:${item.slot}`;
    if (found.has(key)) throw new ProjectError(422, "漫画模型返回了重复槽位。 ");
    found.set(key, item);
  }
  const items = inputs.map((input, index) => {
    const item = found.get(`${input.panel}:${input.slot}`);
    if (!item || item.label !== input.label || (item.sceneMode !== undefined && item.sceneMode !== input.sceneMode) || (input.label === "text" ? item.text !== input.text : item.text !== undefined)) throw new ProjectError(422, "漫画模型更改或遗漏了区域类型或准确文字。 ");
    const fontFamily = result.layoutDraft.items[index].fontFamily;
    if (fontFamily ? !validText(item.fontStyle) : item.fontStyle !== undefined) throw new ProjectError(422, "漫画模型返回的字体描述无效。 ");
    requireEnglishProse(item.caption, input.tags || []);
    if (fontFamily) requireEnglishProse(item.fontStyle);
    const identityPrefix = result.layoutDraft.items[index].identityPrefix;
    const caption = input.label === "text" ? `${extractTypography(item.caption.trim()).desc} ${typographyDescription(result.layoutDraft.items[index], item.fontStyle?.trim())}` : identityPrefix && !item.caption.toLowerCase().includes(identityPrefix.toLowerCase()) ? `${identityPrefix}. ${item.caption.trim()}` : item.caption.trim();
    return { ...input, caption };
  });
  requireEnglishProse(parsed.summary.caption, inputs.flatMap((item) => item.tags || []));
  await checkFidelity(settings, { request, summary: result.layoutDraft.summary, items: inputs, geometry }, parsed);
  const summary = { ...result.layoutDraft.summary, caption: sceneSummary(parsed.summary.caption.trim(), items) };
  const compiled = compileManga(registry.layout, { summary: { ...summary, caption: [summary.caption, sceneGuide(result.layoutDraft.items)].filter(Boolean).join(" ") }, items });
  const draft = structuredClone(result.layoutDraft);
  draft.summary = summary;
  draft.items.forEach((item, index) => { item.caption = items[index].caption; });
  result.layoutDraft = draft;
  result.layoutPrompt = compiled;
  result.caption = [summary.caption, sceneGuide(result.layoutDraft.items)].filter(Boolean).join(" ");
  result.positive = [result.stylePrefix, result.caption].filter(Boolean).join("\n");
  return result;
}
