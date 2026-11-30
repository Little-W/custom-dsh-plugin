import { inflateSync } from "node:zlib";
import { extractWorkflowParameters } from "./image-workflow-parameters.js";

export const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
export const MAX_METADATA_BYTES = 4 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function textChunk(type, data) {
  const zero = data.indexOf(0);
  if (zero < 1 || zero > 79) throw new Error("无效的 PNG 文本块。");
  const key = data.subarray(0, zero).toString("latin1");
  if (key !== "prompt" && key !== "workflow") return null;
  let value = data.subarray(zero + 1);
  if (type === "zTXt") {
    if (value[0] !== 0) throw new Error("不支持的 PNG 压缩方式。");
    value = inflateSync(value.subarray(1), { maxOutputLength: MAX_METADATA_BYTES });
  } else if (type === "iTXt") {
    if (value.length < 2 || value[0] > 1 || value[1] !== 0) throw new Error("无效的 PNG 国际文本块。");
    const compressed = value[0];
    const lang = value.indexOf(0, 2);
    const translated = lang < 0 ? -1 : value.indexOf(0, lang + 1);
    if (translated < 0) throw new Error("无效的 PNG 国际文本块。");
    value = value.subarray(translated + 1);
    if (compressed) value = inflateSync(value, { maxOutputLength: MAX_METADATA_BYTES });
  }
  if (value.length > MAX_METADATA_BYTES) throw new Error("图片元数据超过大小限制。");
  try {
    return [key, JSON.parse(value.toString("utf8"), (name, item, context) => {
      if (typeof item === "number" && Number.isInteger(item) && !Number.isSafeInteger(item)) {
        if (context?.source && /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(context.source)) return context.source;
        throw new Error("seed precision");
      }
      return item;
    })];
  } catch {
    throw new Error(`PNG ${key} 元数据不是有效的 JSON。`);
  }
}

function collectText(graph, link, seen = new Set()) {
  if (!Array.isArray(link) || link.length !== 2 || !["string", "number"].includes(typeof link[0]) || !Number.isInteger(link[1]) || link[1] < 0) return [];
  const id = String(link[0]);
  if (seen.has(id) || seen.size >= 4096) return [];
  seen.add(id);
  const node = graph[id];
  if (!node || typeof node !== "object") return [];
  const inputs = node.inputs && typeof node.inputs === "object" ? node.inputs : {};
  const result = [];
  for (const [key, value] of Object.entries(inputs)) {
    if (Array.isArray(value) && /^(text\d*|value|prompt|positive|negative|conditioning\d*|cond\d*)$/i.test(key)) result.push(...collectText(graph, value, seen));
    else if (typeof value === "string" && /^(text\d*|value|prompt|positive|negative)$/i.test(key) && value.trim()) {
      result.push({ nodeId: id, classType: node.class_type || "", text: value });
    }
  }
  return result;
}

function summarize(prompt, workflow) {
  let graph = prompt && typeof prompt === "object" && !Array.isArray(prompt) ? prompt : {};
  const models = [], samplers = [], positive = [], negative = [];
  const positives = new Set(), negatives = new Set();
  if (!Object.keys(graph).length && Array.isArray(workflow?.nodes)) {
    graph = {};
    const links = new Map((Array.isArray(workflow.links) ? workflow.links : []).filter(Array.isArray).map(link => [link[0], link]));
    for (const node of workflow.nodes) {
      if (!node || node.id == null) continue;
      const inputs = {};
      for (const input of Array.isArray(node.inputs) ? node.inputs : []) {
        const link = links.get(input?.link);
        if (link) inputs[input.name] = [String(link[1]), link[2]];
      }
      const widgets = Array.isArray(node.widgets_values) ? node.widgets_values : [];
      if (/CLIPTextEncode|PrimitiveString|CR Text/i.test(node.type || "") && typeof widgets[0] === "string" && !inputs.text) inputs.text = widgets[0];
      if (/loader/i.test(node.type || "")) {
        const name = widgets.find(value => typeof value === "string" && /\.(safetensors|ckpt|pt|pth|gguf)$/i.test(value));
        if (name) inputs.model_name = name;
      }
      graph[String(node.id)] = { class_type: node.type || "", inputs };
    }
  }
  for (const [id, node] of Object.entries(graph)) {
    if (!node || typeof node !== "object") continue;
    const inputs = node.inputs && typeof node.inputs === "object" ? node.inputs : {};
    for (const [key, value] of Object.entries(inputs)) {
      if (typeof value === "string" && /^(ckpt_name|unet_name|model_name|clip_name|vae_name|lora_name)$/i.test(key)) {
        models.push({ nodeId: id, classType: node.class_type || "", field: key, name: value });
      }
    }
    if (/sampler/i.test(node.class_type || "") && ("positive" in inputs || "negative" in inputs || "seed" in inputs || "noise_seed" in inputs)) {
      const settings = {};
      for (const key of ["seed", "noise_seed", "steps", "cfg", "sampler_name", "scheduler", "denoise"]) {
        if (["string", "number"].includes(typeof inputs[key])) settings[key] = inputs[key];
      }
      samplers.push({ nodeId: id, classType: node.class_type || "", ...settings });
      for (const [field, target, known] of [["positive", positive, positives], ["negative", negative, negatives]]) {
        for (const item of collectText(graph, inputs[field])) {
          if (!known.has(item.nodeId + "\0" + item.text)) { known.add(item.nodeId + "\0" + item.text); target.push(item); }
        }
      }
    }
  }
  return { models, positive, negative, samplers };
}

export function parseImageMetadata(buffer) {
  if (!Buffer.isBuffer(buffer)) throw new TypeError("图片数据必须为 Buffer。");
  if (buffer.length > MAX_IMAGE_BYTES) throw new Error("图片超过大小限制。");
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error("仅支持 PNG 图片。");
  let offset = 8, total = 0, width, height, ended = false;
  const metadata = Object.create(null);
  while (offset < buffer.length) {
    if (buffer.length - offset < 12) throw new Error("PNG 数据不完整。");
    const length = buffer.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > buffer.length) throw new Error("PNG 数据不完整。");
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (offset === 8 && (type !== "IHDR" || length !== 13)) throw new Error("无效的 PNG 文件头。");
    if (type === "IHDR") { width = data.readUInt32BE(0); height = data.readUInt32BE(4); }
    if (["tEXt", "zTXt", "iTXt"].includes(type)) {
      total += length;
      if (total > MAX_METADATA_BYTES) throw new Error("图片元数据超过大小限制。");
      const entry = textChunk(type, data);
      if (entry) {
        if (Object.hasOwn(metadata, entry[0])) throw new Error("PNG 元数据包含重复字段。");
        metadata[entry[0]] = entry[1];
      }
    }
    offset = end;
    if (type === "IEND") { if (length !== 0) throw new Error("无效的 PNG 结束块。"); ended = true; break; }
  }
  if (!ended) throw new Error("PNG 数据不完整。");
  if (!Object.hasOwn(metadata, "prompt") && !Object.hasOwn(metadata, "workflow")) {
    throw new Error("图片中未找到 ComfyUI 的 prompt 或 workflow 元数据。");
  }
  const prompt = metadata.prompt ?? null, workflow = metadata.workflow ?? null;
  const summary = summarize(prompt, workflow);
  return { format: "png", width, height, prompt, workflow, ...summary, structured: extractWorkflowParameters(prompt, summary.positive, workflow) };
}
