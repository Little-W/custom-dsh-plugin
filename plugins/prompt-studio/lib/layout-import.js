import { ProjectError } from "./projects.js";
import { modelText } from "./model-settings.js";
import { extractTypography } from "./text-typography.js";
import { extractSceneCaption } from "./scene-panels.js";

const fail = (message) => { throw new ProjectError(400, message); };
const validSize = (n) => Number.isInteger(n) && n > 0 && n <= 16384 && n % 16 === 0;

export function generationSize(graph) {
  if (!graph || typeof graph !== "object" || Array.isArray(graph)) return null;
  function resolve(value, seen = new Set()) {
    if (!Array.isArray(value)) return value;
    if (value.length !== 2 || !Number.isInteger(value[1]) || seen.has(String(value[0]))) return null;
    const id = String(value[0]);
    const node = graph[id];
    if (!node || seen.size >= 64) return null;
    seen.add(id);
    if (node.class_type === "ResolutionPreset" && (value[1] === 0 || value[1] === 1)) {
      try {
        const resolution = JSON.parse(node.inputs?.resolution_json);
        return value[1] === 0 ? resolution.width : resolution.height;
      } catch { return null; }
    }
    if (node.class_type === "PrimitiveInt" && value[1] === 0) return resolve(node.inputs?.value, seen);
    return null;
  }
  const candidates = [];
  for (const node of Object.values(graph)) {
    if (!/^Empty.*LatentImage$/i.test(String(node?.class_type || ""))) continue;
    const input = node.inputs || {};
    const width = resolve(input.width), height = resolve(input.height);
    if (!validSize(width) || !validSize(height)) return null;
    if (validSize(width) && validSize(height)) candidates.push([width, height]);
  }
  const unique = [...new Set(candidates.map((v) => v.join("x")))];
  return unique.length === 1 ? unique[0].split("x").map(Number) : null;
}

function layoutState(width, height, caption, panels, canvas = "single") {
  const mode = canvas === "multi_panel" ? "manga" : /\b(?:poster|magazine cover|book cover)\b|海报|封面/i.test(caption) ? "poster" : "illustration";
  return {
    mode, layout: { id: "imported-layout", name: "导入的布局", mode, width, height, canvas, panels },
    selectedId: panels[0].id, selectedTags: [], characters: [], target: "MOSS", style: "anime style", scene: caption,
    density: "normal", negative: "full", nsfw: false,
  };
}

export async function importLayout(input, settings, engine) {
  if (input && typeof input === "object" && !Array.isArray(input) && input.layout !== undefined) {
    if (!input.layout || typeof input.layout !== "object" || Array.isArray(input.layout)) fail("布局数据无效。");
    input = { ...input, text: JSON.stringify(input.layout), useLlm: false };
  }
  if (!input || typeof input !== "object" || Array.isArray(input) || typeof input.text !== "string" || !input.text.trim() || input.text.length > 100000) fail("请选择不超过 100000 个字符的提示词文本。");
  const styleMatch = input.text.match(/^\s*<\|style\|>\s*([\s\S]*?)\s*<\|\/style\|>\s*/i);
  const content = styleMatch ? input.text.slice(styleMatch[0].length) : input.text;
  const style = styleMatch ? (engine?.bootstrap().styles.find((item) => item.prompt === styleMatch[1].trim())?.tag || `moss-custom:${styleMatch[1].trim()}`) : "";
  if (styleMatch && (!styleMatch[1].trim() || styleMatch[1].length > 10000 || /<\|(?:style|\/style)\|>/i.test(styleMatch[1]))) fail("画风提示词无效。");
  let parsed;
  try { parsed = JSON.parse(content); } catch {}
  const looksStructured = parsed && typeof parsed === "object" && !Array.isArray(parsed) && ("bbox_coord_space" in parsed || "bbox_format" in parsed || "items" in parsed);
  if (looksStructured) {
    if (parsed.bbox_coord_space !== "abs_centralized" || parsed.bbox_format !== "yxyx") fail("仅支持 abs_centralized/yxyx 布局。");
    const dimensions = input.width !== undefined || input.height !== undefined ? [input.width, input.height] : generationSize(input.prompt);
    if (!dimensions || !dimensions.every(validSize)) fail("请提供原始生成画布的宽度和高度，须为 16 的正整数倍且不超过 16384。");
    const [width, height] = dimensions;
    if (typeof parsed.summary?.caption !== "string" || !parsed.summary.caption.trim() || !Array.isArray(parsed.items) || !parsed.items.length || parsed.items.length > 200) fail("布局描述或元素列表无效。");
    const panels = parsed.items.map((item, index) => {
      if (!item || !["character", "object", "text"].includes(item.label) || typeof item.caption !== "string" || !item.caption.trim() || !Array.isArray(item.bbox) || item.bbox.length !== 4 || !item.bbox.every(Number.isFinite)) fail(`第 ${index + 1} 个布局元素无效。`);
      const [y1, x1, y2, x2] = item.bbox;
      const bbox = [x1 + width / 2, y1 + height / 2, x2 + width / 2, y2 + height / 2];
      if (!(bbox[0] >= 0 && bbox[0] < bbox[2] && bbox[2] <= width && bbox[1] >= 0 && bbox[1] < bbox[3] && bbox[3] <= height)) fail(`第 ${index + 1} 个布局元素超出原始生成画布。`);
      if (item.label === "text" && (typeof item.text !== "string" || !item.text.trim())) fail(`第 ${index + 1} 个文字元素缺少文字。`);
      const typography = item.label === "text" ? extractTypography(item.caption) : item.label === "object" ? extractSceneCaption(item.caption) : { desc: item.caption };
      return { id: `import-${index + 1}`, role: typography.sceneMode ? "panel" : item.label, bbox, ...typography, ...(typeof item.text === "string" ? { text: item.text } : {}), ...(Array.isArray(item.tags) ? { tags: item.tags } : {}), ...(Array.isArray(item.palette) ? { palette: item.palette } : {}) };
    });
    const canvas = parsed.summary.canvas === "multi_panel" ? "multi_panel" : "single";
    const state = layoutState(width, height, parsed.summary.caption, panels, canvas);
    if (style) state.style = style;
    return { source: "embedded-layout", coordinateSource: "embedded-layout", dimensions: { width, height, source: input.width !== undefined || input.height !== undefined ? "provided" : "generation-metadata" }, state, warnings: ["区域坐标来自生成提示词，请确认后保存。"] };
  }
  if (input.useLlm !== true) fail("提示词不包含可解析的布局；可选择使用模型整理文本。");
  const provided = input.width !== undefined || input.height !== undefined;
  const dimensions = provided ? [input.width, input.height] : generationSize(input.prompt);
  if (!dimensions || !dimensions.every(validSize)) fail("请提供画布宽度和高度，须为 16 的正整数倍且不超过 16384。");
  const [width, height] = dimensions;
  const prepared = await settings.prepare(settings.get().polish);
  const summary = await modelText(prepared, [{ type: "text", text: `请整理以下用户选择的图像提示词，保留原意，只返回简洁的画面描述，不要输出坐标：\n\n${content}` }]);
  const panels = [{ id: "import-1", role: "object", bbox: [0, 0, width, height], desc: summary }];
  const state = layoutState(width, height, summary, panels);
  if (style) state.style = style;
  return { source: "llm-text", coordinateSource: "full-canvas-placeholder", dimensions: { width, height, source: provided ? "provided" : "generation-metadata" }, state, warnings: ["区域为整幅画布占位框，请手动编辑；模型未接收图片。"] };
}
