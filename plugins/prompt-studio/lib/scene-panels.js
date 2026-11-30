export function sceneMode(panel) {
  if (panel.sceneMode === undefined) return undefined;
  if (panel.role !== "panel" || !["separate", "overlap"].includes(panel.sceneMode)) throw new Error("sceneMode 仅适用于背景区域，取值须为 separate 或 overlap。");
  return panel.sceneMode;
}

export function sceneCaption(caption, mode, bbox) {
  const location = Array.isArray(bbox) ? ` at xyxy [${bbox.join(", ")}]` : "";
  if (mode === "separate") return `${caption} Independent scene background confined to this bounding box${location}; keep its environment and weather distinct from adjacent scene panels.`;
  if (mode === "overlap") return `${caption} Overlapping background region${location}; it may coexist with other background regions and does not create a separate scene panel.`;
  return caption;
}

export function extractSceneCaption(caption) {
  for (const mode of ["separate", "overlap"]) {
    const suffix = sceneCaption("", mode).trim();
    if (caption.endsWith(suffix)) return { desc: caption.slice(0, -suffix.length).trim(), sceneMode: mode };
  }
  return { desc: caption };
}

export function sceneGuide(items) {
  if (!items.some((item) => item.sceneMode === "separate")) return "";
  return "Compose the explicitly separate scene panels as distinct bounded images, with a sharp hard cut at each shared boundary. Keep each panel's background, buildings, lighting and weather confined to its own area; do not blend them across the boundary. Foreground subjects may cross panel boundaries and remain continuous.";
}

export function sceneSummary(summary, items) {
  if (!items.some((item) => item.sceneMode === "separate")) return summary;
  return `A composition with distinct scene backgrounds. ${items.map((item) => sceneCaption(item.caption, item.sceneMode)).join(" ")}`;
}
