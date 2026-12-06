import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const MAX_INPUT = 2 * 1024 * 1024;
const MAX_OUTPUT = 256 * 1024;
const MAX_NOTES = 40;
const MAX_MESSAGE = 500;
const TIMEOUT_MS = 5000;

function unavailable(reason) {
  return { available: false, notes: [{ level: "warn", message: `prompt-craft 检查不可用：${reason}` }] };
}

/** Check an engine layoutDraft and return notes suitable for result.notes. */
export async function checkPromptCraft(skills, layoutDraft) {
  let skill;
  try { skill = await skills?.get("prompt-craft"); }
  catch { return unavailable("无法读取技能。"); }
  if (!skill && process.env.DSH_HOME && path.isAbsolute(process.env.DSH_HOME)) {
    skill = { resourceBase: { kind: "directory", path: path.join(process.env.DSH_HOME, "skills", "prompt-craft") } };
  }
  const base = skill?.resourceBase;
  if (base?.kind !== "directory" || typeof base.path !== "string" || !path.isAbsolute(base.path) || base.path.includes("\0")) {
    return unavailable("技能没有本地资源目录。");
  }
  const script = path.join(base.path, "scripts", "lint.py");
  try {
    if (!fs.statSync(script).isFile()) return unavailable("缺少 scripts/lint.py。");
  } catch { return unavailable("缺少 scripts/lint.py。"); }
  if (!layoutDraft || layoutDraft.bbox_coord_space !== "abs" || layoutDraft.bbox_format !== "xyxy") {
    return unavailable("布局草稿必须使用 abs 和 xyxy 坐标。");
  }
  let serialized;
  try { serialized = JSON.stringify(layoutDraft); }
  catch { return unavailable("布局草稿无法序列化。"); }
  if (typeof serialized !== "string" || Buffer.byteLength(serialized) > MAX_INPUT) return unavailable("布局草稿过大或无效。");

  let dir;
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "prompt-craft-check-"));
    const input = path.join(dir, "draft.json");
    fs.writeFileSync(input, serialized, { encoding: "utf8", mode: 0o600, flag: "wx" });
    const result = spawnSync("python3", [script, input], { encoding: "utf8", timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT, windowsHide: true });
    if (result.error || result.signal || ![0, 1].includes(result.status)) return unavailable("检查程序执行失败或超时。");
    const output = result.stdout || "";
    const conclusion = output.match(/^结论：(不通过|通过)（(\d+) 项 FAIL）\s*$/m);
    const matches = [...output.matchAll(/^\s*\[(FAIL|WARN)\]\s*(.+)$/gm)];
    const failCount = matches.filter((match) => match[1] === "FAIL").length;
    if (!conclusion || Number(conclusion[2]) !== failCount || (result.status === 0) !== (failCount === 0) || (conclusion[1] === "通过") !== (failCount === 0)) {
      return unavailable("检查程序返回了无法识别的结果。");
    }
    const notes = matches.slice(0, MAX_NOTES).map((match) => ({ level: "warn", message: `prompt-craft ${match[1]}：${match[2].trim().slice(0, MAX_MESSAGE)}` }));
    if (matches.length > MAX_NOTES) notes.push({ level: "warn", message: `prompt-craft：另有 ${matches.length - MAX_NOTES} 项检查结果未显示。` });
    return { available: true, notes };
  } catch {
    return unavailable("无法创建临时文件或运行检查程序。");
  } finally {
    if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
  }
}
