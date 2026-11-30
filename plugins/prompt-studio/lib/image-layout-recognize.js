import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { parseImageMetadata } from "./image-metadata.js";
import { generationSize, importLayout } from "./layout-import.js";

const run = promisify(execFile);
const SCRIPT = fileURLToPath(new URL("./image-layout-geometry.py", import.meta.url));

async function runGeometry(args) {
  const env = { ...process.env, PYTHONIOENCODING: "utf-8" };
  delete env.PYTHONPATH;
  delete env.PYTHONHOME;
  try { return await run("python3", ["-P", SCRIPT, ...args], { env, timeout: 30000, maxBuffer: 256 * 1024, windowsHide: true }); }
  catch (error) {
    if (error.code === "ENOENT") throw new Error("未找到 Python 3，无法分析图片。");
    if (String(error.stderr).includes("No module named 'PIL'")) throw new Error("Python 3 缺少 Pillow，无法分析图片。");
    if (error.killed) throw new Error("图片分析超时。");
    throw new Error("图片解码或标注失败，请检查 PNG、JPEG、WebP 数据和图片尺寸。");
  }
}

export async function analyzeImageGeometry(image) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "image-geometry-"));
  try {
    const source = path.join(dir, "source");
    await fs.writeFile(source, image, { mode: 0o600 });
    return JSON.parse((await runGeometry([source])).stdout);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}

export async function overlayImage(image, regions) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "image-layout-"));
  try {
    const source = path.join(dir, "source.png"), data = path.join(dir, "regions.json"), output = path.join(dir, "overlay.png");
    await Promise.all([fs.writeFile(source, image, { mode: 0o600 }), fs.writeFile(data, JSON.stringify(regions), { mode: 0o600 })]);
    await runGeometry([source, data, output]);
    const png = await fs.readFile(output);
    if (png.length > 32 * 1024 * 1024) throw new Error("标注图片超过大小限制。");
    return png.toString("base64");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

export async function recognizeImageLayout(image) {
  const metadata = parseImageMetadata(image);
  if (!metadata.width || !metadata.height || metadata.width * metadata.height > 16777216) throw new Error("图片尺寸无效或超过限制。");
  let imageSize = { width: metadata.width, height: metadata.height };
  const candidates = [];
  for (const entry of metadata.positive) {
    const content = entry.text.replace(/^\s*<\|style\|>[\s\S]*?<\|\/style\|>\s*/i, "");
    let parsed;
    try { parsed = JSON.parse(content); } catch {
      if (/"bbox_coord_space"|"bbox_format"/.test(content)) throw new Error("图片中的布局提示词不是有效的 JSON。");
      continue;
    }
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && ("bbox_coord_space" in parsed || "bbox_format" in parsed || "items" in parsed)) candidates.push({ entry, parsed });
  }
  if (!candidates.length) return { status: "no_layout", imageSize, message: "图片的正向提示词中未找到 MOSS 布局。" };
  if (candidates.length !== 1) throw new Error("图片包含多个布局提示词，无法确定应使用的布局。");
  const { entry, parsed } = candidates[0];
  if (parsed.bbox_coord_space !== "abs_centralized" || parsed.bbox_format !== "yxyx") throw new Error("仅支持 abs_centralized/yxyx 布局。");
  if (!parsed.summary || typeof parsed.summary.caption !== "string" || !parsed.summary.caption.trim() || !Array.isArray(parsed.items) || !parsed.items.length || parsed.items.length > 200) throw new Error("布局描述或区域列表无效。");
  for (const [index, item] of parsed.items.entries()) {
    const box = item?.bbox;
    if (!item || !["character", "object", "text"].includes(item.label) || typeof item.caption !== "string" || !item.caption.trim() || !Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite) || box[0] >= box[2] || box[1] >= box[3] || (item.label === "text" && (typeof item.text !== "string" || !item.text.trim()))) throw new Error(`区域 ${index + 1} 的描述或坐标无效。`);
  }
  const recorded = metadata.structured?.dimensions || [];
  const pairs = recorded.map(({ width, height }) => [width, height]);
  const validPair = (pair) => pair.every((value) => Number.isInteger(value) && value > 0 && value <= 16384 && value % 16 === 0);
  const distinct = [...new Set(pairs.filter(validPair).map((pair) => pair.join("x")))];
  const fromWorkflow = pairs.length && pairs.every(validPair) && distinct.length === 1 ? distinct[0].split("x").map(Number) : null;
  const dimensions = generationSize(metadata.prompt) || fromWorkflow;
  if (!dimensions) return { status: "unknown_generation_size", imageSize, layout: parsed, promptText: entry.text, source: { nodeId: entry.nodeId, classType: entry.classType }, message: "无法从生成元数据确定唯一的原始画布尺寸，无法投影区域。" };
  const [width, height] = dimensions;
  const imported = await importLayout({ text: entry.text, prompt: metadata.prompt, width, height });
  const geometry = await analyzeImageGeometry(image);
  imageSize = { width: geometry.width, height: geometry.height };
  const orientBox = ([x1, y1, x2, y2]) => {
    const w = metadata.width, h = metadata.height;
    const transform = ([x, y]) => {
      switch (geometry.orientation) {
        case 2: return [w - x, y];
        case 3: return [w - x, h - y];
        case 4: return [x, h - y];
        case 5: return [y, x];
        case 6: return [h - y, x];
        case 7: return [h - y, w - x];
        case 8: return [y, w - x];
        default: return [x, y];
      }
    };
    const points = [[x1, y1], [x2, y1], [x1, y2], [x2, y2]].map(transform);
    return [Math.min(...points.map((p) => p[0])), Math.min(...points.map((p) => p[1])), Math.max(...points.map((p) => p[0])), Math.max(...points.map((p) => p[1]))];
  };
  const regions = imported.state.layout.panels.map((panel, index) => ({
    ...parsed.items[index],
    generationBbox: panel.bbox,
    imageBbox: orientBox([panel.bbox[0] * metadata.width / width, panel.bbox[1] * metadata.height / height, panel.bbox[2] * metadata.width / width, panel.bbox[3] * metadata.height / height]),
  }));
  const warnings = Math.abs((metadata.width / metadata.height) / (width / height) - 1) > 0.01 ? ["图片与生成画布的宽高比不同，区域按横向和纵向比例分别映射；若图片经过裁剪，位置可能存在偏差。"] : [];
  let imageBase64;
  try { imageBase64 = await overlayImage(image, regions); }
  catch (error) { error.embeddedPreviewFailure = true; throw error; }
  return { status: "ok", imageSize, generationSize: { width, height }, source: { nodeId: entry.nodeId, classType: entry.classType }, layout: parsed, promptText: entry.text, regions, warnings, imageBase64 };
}
