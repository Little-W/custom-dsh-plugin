import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createEngine } from "../lib/engine.js";
import { importLayout } from "../lib/layout-import.js";

const dataDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../data");
const engine = createEngine(dataDir);
const presets = JSON.parse(fs.readFileSync(path.join(dataDir, "moss-presets.json"), "utf8"));
const layout = { id: "test", width: 1024, height: 1024, canvas: "single", panels: [{ id: "p1", role: "character", desc: "阿罗娜微笑", bbox: [0, 0, 512, 512] }] };

test("MOSS 预设以独立画风前缀生成并可重新导入", async () => {
  assert.equal(presets.length, 35);
  const preset = presets[0];
  assert.ok(engine.bootstrap().styles.some((item) => item.tag === preset.tag && item.prompt === preset.prompt));
  const req = { target: "MOSS", mode: "layout", style: preset.tag, layout };
  const result = engine.generate(req);
  const prefix = `<|style|> ${preset.prompt} <|/style|>`;
  assert.equal(result.stylePrefix, prefix);
  assert.ok(result.positive.startsWith(prefix));
  assert.ok(!JSON.parse(result.layoutPrompt).summary.caption.includes(preset.prompt));
  const exported = engine.exportResult(result, "moss");
  assert.equal(exported, `${prefix}\n${result.layoutPrompt}`);
  const imported = await importLayout({ text: exported, width: 1024, height: 1024 }, {}, engine);
  assert.equal(imported.state.style, preset.tag);
  assert.deepEqual(imported.state.layout.panels[0].bbox, layout.panels[0].bbox);
  const again = engine.generate({ ...imported.state, mode: "layout" });
  assert.equal(again.stylePrefix, prefix);
  const wai = engine.generate({ ...req, target: "WAI" });
  assert.equal(wai.stylePrefix, "");
  assert.ok(wai.positive.includes(preset.prompt));
  assert.ok(!wai.positive.includes("moss-preset:"));
});

test("保留导入的自定义 MOSS 画风", async () => {
  const result = engine.generate({ target: "MOSS", mode: "layout", layout });
  const imported = await importLayout({ text: `<|style|> custom watercolor <|/style|>\n${result.layoutPrompt}`, width: 1024, height: 1024 }, {}, engine);
  assert.equal(imported.state.style, "moss-custom:custom watercolor");
  assert.equal(engine.generate({ ...imported.state, mode: "layout" }).stylePrefix, "<|style|> custom watercolor <|/style|>");
});
