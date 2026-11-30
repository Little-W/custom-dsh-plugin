import http from "node:http";
import { randomBytes } from "node:crypto";

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export function reverseOptions(params) {
  for (const key of ["mode", "adult"]) {
    if (params.getAll(key).length > 1) throw new Error(`参数 ${key} 只能提供一次。`);
  }
  const mode = params.get("mode") ?? "tag";
  const adultValue = params.get("adult");
  if (!["tag", "moss"].includes(mode)) throw new Error("mode 必须为 tag 或 moss。");
  if (adultValue !== null && !["true", "false"].includes(adultValue)) throw new Error("adult 必须为 true 或 false。");
  return { mode, adult: adultValue === "true", adultSpecified: adultValue !== null };
}

export function reversePrompt({ mode, adult }) {
  const safety = adult
    ? "Adult sexual content may be described only when all people involved are clearly adults and the activity is consensual. Never sexualize minors or ambiguous ages, or describe sexual violence, coercion, exploitation, or bestiality. If safety or age is unclear, omit sexual details."
    : "Produce SFW output only: omit explicit sexual content, nudity and sexualized descriptions; describe the remaining visible scene neutrally.";
  const format = mode === "moss"
    ? 'Return only a JSON object describing a MOSS-Image layout draft: {"summary":{"caption":"..."},"items":[{"label":"character|object|text","caption":"...","bbox":[x1,y1,x2,y2],"text":"..."}]}. Write detailed English natural-language captions based on visible subject, action, composition, foreground/background, viewpoint, light, colors, materials and style. Estimate each visible region as xyxy coordinates on a 0–1000 scale, with the top left at [0,0]. Use text items only for clearly legible actual text, retaining it exactly in the text field; omit text for other items. Use no artist names, quality slogans, negative prompts or invented details. If the image cannot be analyzed, return an empty items array.'
    : "Return only a JSON array of concise English image-generation tag strings. If you cannot analyze the image, return an empty array. Do not add headings or explanations.";
  return `Analyze only the supplied image. Describe visible details faithfully; omit uncertain or obscured details instead of guessing. ${safety} ${format}`;
}

export function parseReverseLayout(text, imageSize) {
  const width = Number(imageSize?.width), height = Number(imageSize?.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) throw new Error("无法确定图片尺寸，不能生成 MOSS 布局。");
  const scale = Math.min(1, 4096 / Math.max(width, height));
  const canvasWidth = Math.max(16, Math.round(width * scale / 16) * 16);
  const canvasHeight = Math.max(16, Math.round(height * scale / 16) * 16);
  let result;
  try { result = JSON.parse(text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1")); }
  catch { throw new Error("模型未返回有效的 MOSS 布局数据。"); }
  if (!result || typeof result.summary?.caption !== "string" || !result.summary.caption.trim() || !Array.isArray(result.items) || !result.items.length || result.items.length > 100) throw new Error("模型未返回有效的 MOSS 布局数据。");
  const items = result.items.map((item, index) => {
    const box = item?.bbox;
    if (!["character", "object", "text"].includes(item?.label) || typeof item.caption !== "string" || !item.caption.trim() || !Array.isArray(box) || box.length !== 4 || !box.every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1000) || box[0] >= box[2] || box[1] >= box[3] || (item.label === "text" && (typeof item.text !== "string" || !item.text.trim()))) throw new Error(`模型返回的第 ${index + 1} 个布局区域无效。`);
    const pixels = [box[0] * canvasWidth / 1000, box[1] * canvasHeight / 1000, box[2] * canvasWidth / 1000, box[3] * canvasHeight / 1000];
    return { label: item.label, caption: item.caption.trim(), bbox: pixels, ...(item.label === "text" ? { text: item.text } : {}) };
  });
  return { width: canvasWidth, height: canvasHeight, bbox_coord_space: "abs", bbox_format: "xyxy", summary: { caption: result.summary.caption.trim(), canvas: "single" }, items };
}

export function parseReverseTags(text) {
  let values;
  const content = text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1");
  try { values = JSON.parse(content); } catch { throw new Error("模型未返回有效的标签数组。"); }
  if (!Array.isArray(values) || !values.length || values.some((value) => typeof value !== "string" || !value.trim())) {
    throw new Error("模型未返回有效的标签数组。");
  }
  const tags = values.map((value) => ({ en: value.trim(), zh: value.trim() }));
  return { tags, text: tags.map((tag) => tag.en).join(", ") };
}

/** Send image bytes to a locally running prompt-workbench service. */
export async function interrogateImage(image, options = {}) {
  if (!(image instanceof Uint8Array) || image.byteLength === 0 || image.byteLength > MAX_IMAGE_BYTES) {
    throw new Error("图片必须为非空字节数据，且大小不得超过 20 MiB。");
  }
  const { port = 8901, polish = false, timeoutMs = 150000 } = options;
  if (!Number.isInteger(port) || port < 1 || port > 65535 ||
      typeof polish !== "boolean" || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600000) {
    throw new Error("图像反推参数无效。");
  }
  const boundary = `dsh-${randomBytes(24).toString("hex")}`;
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="image.png"\r\nContent-Type: image/png\r\n\r\n`),
    Buffer.from(image),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);

  return new Promise((resolve, reject) => {
    let settled = false;
    let timer;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error); else resolve(result);
    };
    const request = http.request({
      hostname: "127.0.0.1", port, method: "POST",
      path: `/api/reverse_upload?polish=${polish ? 1 : 0}`,
      headers: { "content-type": `multipart/form-data; boundary=${boundary}`, "content-length": body.length },
    }, (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        finish(new Error(`图像反推服务返回 HTTP ${response.statusCode}。`));
        return;
      }
      const chunks = [];
      let length = 0;
      response.on("data", (chunk) => {
        length += chunk.length;
        if (length > MAX_RESPONSE_BYTES) {
          response.destroy();
          finish(new Error("图像反推服务的响应过大。"));
        } else chunks.push(chunk);
      });
      response.on("error", (error) => finish(error));
      response.on("aborted", () => finish(new Error("图像反推服务中断了响应。")));
      response.on("end", () => {
        try {
          const result = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (result?.error) throw new Error(String(result.error));
          if (!Array.isArray(result?.tags) || typeof result.text !== "string" ||
              result.tags.some((tag) => !tag || typeof tag.en !== "string" || typeof tag.zh !== "string")) {
            throw new Error("图像反推服务返回了无效的数据。");
          }
          finish(null, { tags: result.tags.map(({ en, zh }) => ({ en, zh })), text: result.text });
        } catch (error) { finish(error); }
      });
    });
    request.on("error", (error) => finish(error));
    timer = setTimeout(() => {
      request.destroy();
      finish(new Error("图像反推服务请求超时。"));
    }, timeoutMs);
    request.end(body);
  });
}
