import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ProjectError } from "./projects.js";
import { sceneMode, sceneCaption } from "./scene-panels.js";

const bridge = fileURLToPath(new URL("./moss-manga/bridge.py", import.meta.url));

function callCompiler(action, layout, content) {
  const run = spawnSync("python3", ["-B", bridge], {
    input: JSON.stringify({ action, layout, content }), encoding: "utf8", timeout: 15000, maxBuffer: 8 * 1024 * 1024,
  });
  if (run.error || run.status !== 0) {
    const detail = String(run.stderr || "").trim().split("\n").at(-1)?.replace(/^\w+Error:\s*/, "");
    throw new ProjectError(422, `漫画版式处理失败：${detail || "请检查 Python 3 和版式数据。"}`);
  }
  try { return JSON.parse(run.stdout).result; }
  catch { throw new ProjectError(500, "漫画版式处理结果无效。"); }
}

const centered = (bbox, width, height) => {
  const values = [bbox[1] - height / 2, bbox[0] - width / 2, bbox[3] - height / 2, bbox[2] - width / 2];
  if (values.some((value) => !Number.isInteger(value))) throw new ProjectError(400, "漫画方框坐标须为整数像素。");
  return values;
};

export function isManga(request, layout) {
  return (request.projectMode || layout?.mode || (String(layout?.id || "").startsWith("manga-") ? "manga" : "")) === "manga";
}

export function mangaRegistry(layout, draft) {
  const width = Number(layout.width), height = Number(layout.height);
  const original = Array.isArray(layout.sourcePanels) && layout.sourcePanels.length ? structuredClone(layout.sourcePanels) : null;
  const originalCount = original?.length || 0;
  const background = layout.panels.map((item, index) => ({ item, index })).filter(({ item }) => item.role === "panel" && sceneMode(item) !== "overlap");
  const removedFrames = new Set(layout.panels.filter((item) => item.sourceSlot === "F" && (item.role === "object" || (item.role === "panel" && sceneMode(item) === "overlap"))).map((item) => item.sourcePanel));
  const frameNumbers = new Map();
  const keptFrames = original?.filter((frame, index) => { if (removedFrames.has(index + 1)) return false; frameNumbers.set(index + 1, frameNumbers.size + 1); return true; });
  const frames = original ? keptFrames : (background.length ? background.map(({ item }, index) => ({ position: `frame-${index + 1}`, slots: { F: centered(item.bbox, width, height) } })) : [{ position: "canvas", slots: { F: [-height / 2, -width / 2, height / 2, width / 2] } }]);
  const addedFrames = new Map();
  if (original) background.forEach(({ item, index }) => {
    if (frameNumbers.has(item.sourcePanel) && typeof item.sourceSlot === "string" && (sceneMode(item) !== "separate" || item.sourceSlot === "F")) return;
    frames.push({ position: `added-frame-${index + 1}`, slots: { F: centered(item.bbox, width, height) } });
    addedFrames.set(index, frames.length);
  });
  const omitFullPageFrame = !frames.length || (!original && !background.length);
  if (!frames.length) frames.push({ position: "canvas", slots: { F: [-height / 2, -width / 2, height / 2, width / 2] } });
  frames.forEach((frame) => { delete frame.slotContents; });
  const used = new Set();
  const entries = layout.panels.map((panel, index) => {
    let n = Number.isInteger(panel.sourcePanel) && panel.sourcePanel > 0 && panel.sourcePanel <= originalCount ? (frameNumbers.get(panel.sourcePanel) || 0) : 0;
    let slot = n && typeof panel.sourceSlot === "string" && /^[A-Z]+(?:_[1-9]\d*)?$/.test(panel.sourceSlot) ? panel.sourceSlot : "";
    if (addedFrames.has(index)) { n = addedFrames.get(index); slot = "F"; }
    if (!n && !original && panel.role === "panel" && sceneMode(panel) !== "overlap") n = background.findIndex((entry) => entry.index === index) + 1;
    if (!n) {
      const [x1, y1, x2, y2] = centered(panel.bbox, width, height);
      let best = -1;
      frames.forEach((frame, i) => {
        const f = frame.slots.F || frame.slots.C;
        const overlap = f ? Math.max(0, Math.min(y2, f[2]) - Math.max(y1, f[0])) * Math.max(0, Math.min(x2, f[3]) - Math.max(x1, f[1])) : 0;
        if (overlap > best) { best = overlap; n = i + 1; }
      });
    }
    if (!slot && !original && panel.role === "panel" && sceneMode(panel) !== "overlap") slot = "F";
    if (!slot || used.has(`${n}:${slot}`)) {
      let i = index + 1;
      do { slot = `U_${i++}`; } while (frames[n - 1].slots[slot] || used.has(`${n}:${slot}`));
    }
    used.add(`${n}:${slot}`);
    const box = centered(panel.bbox, width, height);
    if (frames[n - 1].shapes?.[slot] && JSON.stringify(frames[n - 1].slots[slot]) !== JSON.stringify(box)) throw new ProjectError(400, "变形方框的位置已改变，请在原漫画版式编辑器中调整四角。 ");
    frames[n - 1].slots[slot] = box;
    const item = draft.items[index];
    return { panel: n, slot, label: item.label, caption: item.caption, ...(item.sceneMode ? { sceneMode: item.sceneMode } : {}), ...(item.label === "text" ? { text: item.text } : {}), ...(item.tags ? { tags: item.tags } : {}), ...(item.palette ? { palette: item.palette } : {}) };
  });
  const snapshot = { id: "prompt_studio", label: layout.name || "漫画版式", canvas: { width, height }, panels: frames, ...(omitFullPageFrame ? { omitFullPageFrame: true } : {}) };
  return { layout: snapshot, entries };
}

export function mangaInstructions(layout) {
  return callCompiler("instructions", layout);
}

export function compileManga(layout, content) {
  const prepared = structuredClone(content);
  for (const item of prepared.items || []) {
    item.caption = sceneCaption(item.caption, item.sceneMode);
    delete item.sceneMode;
  }
  return callCompiler("compile", layout, prepared);
}
