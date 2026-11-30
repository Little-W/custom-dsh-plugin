import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { ProjectError } from "./projects.js";

const defaults = { reverse: { type: "wd14" }, polish: { type: "default" } };

function selection(value, reverse) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ProjectError(400, "模型设置无效。");
  const keys = Object.keys(value);
  if (value.type === (reverse ? "wd14" : "default") && keys.length === 1) return { type: value.type };
  if (value.type === "llm" && keys.every((key) => ["type", "provider", "model"].includes(key)) &&
      typeof value.provider === "string" && value.provider.trim() === value.provider && value.provider.length > 0 && value.provider.length <= 200 &&
      typeof value.model === "string" && value.model.trim() === value.model && value.model.length > 0 && value.model.length <= 200) {
    return { type: "llm", provider: value.provider, model: value.model };
  }
  throw new ProjectError(400, "模型设置无效。");
}

function validate(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).sort().join(",") !== "polish,reverse") throw new ProjectError(400, "请提供完整的逆推和润色设置。");
  return { reverse: selection(value.reverse, true), polish: selection(value.polish, false) };
}

export function createModelSettings(directory, services) {
  const file = path.join(directory, "model-settings.json");
  const get = () => {
    try { return validate(JSON.parse(fs.readFileSync(file, "utf8"))); }
    catch (error) { if (error.code === "ENOENT") return structuredClone(defaults); throw error; }
  };
  const llm = () => {
    const service = services("llm");
    if (!service) throw new ProjectError(503, "DSH 模型服务不可用。");
    return service;
  };
  async function prepare(choice, image = false) {
    const service = llm();
    const route = choice.type === "default" ? services("agentDefaultModel")?.currentSelection() : choice;
    if (!route?.provider || !route?.model) throw new ProjectError(400, "请先选择 DSH 默认模型。");
    const providers = service.listProviders();
    if (!providers.some((entry) => entry.id === route.provider)) throw new ProjectError(400, "提供商不可用。");
    const models = await service.listModels(route.provider);
    if (!models.some((entry) => entry.id === route.model)) throw new ProjectError(400, "模型不在提供商的模型列表中。");
    const prepared = await service.prepareCall({ provider: route.provider, model: route.model });
    if (image && !prepared.inputModalities?.includes("image")) throw new ProjectError(400, "该模型未明确声明支持图像输入。");
    return prepared;
  }
  return {
    get,
    async models() {
      const service = llm();
      const providers = await Promise.all(service.listProviders().map(async ({ id, name }) => ({ id, name, models: (await service.listModels(id)).map(({ id, name, inputModalities }) => ({ id, name, inputModalities: inputModalities || [] })) })));
      const current = services("agentDefaultModel")?.currentSelection();
      return { providers, defaultModel: current?.provider && current?.model ? { provider: current.provider, model: current.model } : null };
    },
    async put(input) {
      const value = validate(input);
      if (value.reverse.type === "llm") await prepare(value.reverse, true);
      if (value.polish.type === "llm") await prepare(value.polish);
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      const temp = path.join(directory, `.model-settings.${randomUUID()}.tmp`);
      try { fs.writeFileSync(temp, JSON.stringify(value), { flag: "wx", mode: 0o600 }); fs.renameSync(temp, file); }
      finally { try { fs.unlinkSync(temp); } catch (error) { if (error.code !== "ENOENT") throw error; } }
      return value;
    },
    prepare,
  };
}

export async function modelText(prepared, content) {
  let text = "";
  let finished = false;
  try {
    for await (const chunk of prepared.stream({ ...prepared.config, messages: [{ role: "user", content }] })) {
      if (chunk.type === "text-delta") text += chunk.text;
      if (text.length > 1024 * 1024) throw new Error("模型响应过大。");
      if (chunk.type === "finish") {
        if (chunk.reason.kind !== "stop") {
          const status = chunk.reason.failure?.status;
          const code = chunk.reason.failure?.code;
          const details = [Number.isInteger(status) && status >= 100 && status <= 599 ? `HTTP ${status}` : "", typeof code === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(code) ? code : ""].filter(Boolean).join("，");
          throw new ProjectError(502, `模型请求未成功完成${details ? `（${details}）` : ""}，请检查模型服务设置后重试。`);
        }
        finished = true;
      }
    }
  } catch (error) {
    if (/harness proxy failed/i.test(String(error?.message || error))) throw new ProjectError(502, "模型代理请求未成功，请稍后重试或更换模型。");
    throw error;
  }
  if (/^\s*harness proxy failed\b/i.test(text)) throw new ProjectError(502, "模型代理请求未成功，请稍后重试或更换模型。");
  if (!finished || !text.trim()) throw new Error("模型未返回完整文本。");
  return text.trim();
}

export function imageMediaType(data) {
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (data.length >= 3 && data[0] === 255 && data[1] === 216 && data[2] === 255) return "image/jpeg";
  if (data.length >= 12 && data.toString("ascii", 0, 4) === "RIFF" && data.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (data.length >= 6 && ["GIF87a", "GIF89a"].includes(data.toString("ascii", 0, 6))) return "image/gif";
  throw new ProjectError(400, "图片格式不受支持。");
}
