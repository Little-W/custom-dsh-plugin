import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_PIXELS = 4096 * 4096;
const ALIGN_SCRIPT = path.join(os.homedir(), ".codex", "skills", "prompt-craft", "scripts", "align_bboxes.py");
const PYTHON = `import sys, warnings, runpy, json
from PIL import Image
Image.MAX_IMAGE_PIXELS = 16777216
warnings.simplefilter('error', Image.DecompressionBombWarning)
with Image.open(sys.argv[2]) as im:
    if im.format not in ('PNG', 'JPEG', 'WEBP') or im.width * im.height > 16777216:
        raise ValueError('Unsupported image format or dimensions')
    with open(sys.argv[3], encoding='utf-8') as f:
        draft = json.load(f)
    if abs(im.width / im.height / (draft['width'] / draft['height']) - 1) > 0.01:
        print('[ALIGN] 参考图片与画布的宽高比不同，预览图片已拉伸以适配画布。')
    im.verify()
sys.argv = [sys.argv[1], 'verify', sys.argv[3], '--ref', sys.argv[2], '--out-draft', sys.argv[4], '--out-overlay', sys.argv[5]]
runpy.run_path(sys.argv[0], run_name='__main__')`;

function validateDraft(draft) {
  if (!draft || typeof draft !== "object" || Array.isArray(draft)) throw new Error("Layout 草稿必须是 JSON 对象。");
  const { width, height, items } = draft;
  if (![width, height].every((n) => Number.isSafeInteger(n) && n >= 16 && n <= 4096 && n % 16 === 0) || width * height > MAX_PIXELS) {
    throw new Error("画布宽高必须是 16 至 4096 之间的 16 的倍数。");
  }
  if (draft.bbox_coord_space !== "abs" || draft.bbox_format !== "xyxy" || !draft.summary || typeof draft.summary !== "object" || Array.isArray(draft.summary) || typeof draft.summary.caption !== "string") {
    throw new Error("Layout 草稿需要 abs、xyxy 坐标和 summary.caption。");
  }
  if (!Array.isArray(items) || items.length < 1 || items.length > 128) throw new Error("Layout 草稿须包含 1 至 128 个区域。");
  for (const [index, item] of items.entries()) {
    const b = item?.bbox;
    if (!item || typeof item !== "object" || !["character", "object", "text"].includes(item.label) || typeof item.caption !== "string" ||
      (item.label === "text" && (typeof item.text !== "string" || !item.text.trim())) ||
      (item.text !== undefined && typeof item.text !== "string") ||
      !Array.isArray(b) || b.length !== 4 || !b.every(Number.isSafeInteger) || b[0] < 0 || b[1] < 0 || b[0] >= b[2] || b[1] >= b[3] || b[2] > width || b[3] > height) {
      throw new Error(`区域 ${index + 1} 的字段或坐标无效。`);
    }
  }
  const json = JSON.stringify(draft);
  if (Buffer.byteLength(json) > 1024 * 1024) throw new Error("Layout 草稿不得超过 1 MiB。");
  return json;
}

/** Create a local PNG preview and return the separately aligned draft. */
export async function createLayoutPreview(draft, image) {
  const json = validateDraft(draft);
  if (!(image instanceof Uint8Array) || image.byteLength === 0 || image.byteLength > MAX_IMAGE_BYTES) {
    throw new Error("参考图片必须为非空字节数据，且不得超过 20 MiB。");
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "prompt-layout-"));
  try {
    const ref = path.join(dir, "reference");
    const source = path.join(dir, "draft.json");
    const aligned = path.join(dir, "aligned.json");
    const overlay = path.join(dir, "overlay.png");
    await Promise.all([fs.writeFile(ref, image, { mode: 0o600 }), fs.writeFile(source, json, { mode: 0o600 })]);
    const env = { ...process.env, PYTHONIOENCODING: "utf-8" };
    delete env.PYTHONPATH;
    delete env.PYTHONHOME;
    let stdout;
    try {
      ({ stdout } = await run("python3", ["-P", "-c", PYTHON, ALIGN_SCRIPT, ref, source, aligned, overlay], { env, timeout: 30000, maxBuffer: 256 * 1024, windowsHide: true }));
    } catch (error) {
      if (error.code === "ENOENT") throw new Error("未找到 Python 3，无法生成 Layout 预览。");
      if (error.killed) throw new Error("生成 Layout 预览超时。");
      if (String(error.stderr).includes("No module named 'PIL'")) throw new Error("Python 3 缺少 Pillow，无法生成 Layout 预览。");
      if (String(error.stderr).includes("align_bboxes.py") && String(error.stderr).includes("No such file")) throw new Error("未找到 prompt-craft 的 align_bboxes.py。");
      throw new Error("生成 Layout 预览失败，请检查参考图片和草稿格式。");
    }
    const [draftText, png] = await Promise.all([fs.readFile(aligned, "utf8"), fs.readFile(overlay)]);
    if (png.length > MAX_IMAGE_BYTES) throw new Error("生成的预览图片超过 20 MiB。");
    return { draft: JSON.parse(draftText), imageBase64: png.toString("base64"), warnings: stdout.split(/\r?\n/).filter((line) => line.startsWith("[ALIGN] ")).map((line) => line.slice(8)) };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
