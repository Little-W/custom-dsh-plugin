import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { apply } from "../index.js";
import { importLayout } from "../lib/layout-import.js";
import { parseImageMetadata } from "../lib/image-metadata.js";
import { createEngine } from "../lib/engine.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const engine = createEngine(path.join(here, "../data"));
const referenceImage = process.env.PROMPT_STUDIO_LAYOUT_SAMPLE || "";
const unstructuredImage = process.env.PROMPT_STUDIO_UNSTRUCTURED_SAMPLE || "";
const sample = { summary: { caption: "scene" }, bbox_coord_space: "abs_centralized", bbox_format: "yxyx", items: [{ label: "text", caption: "subtitle", text: "hello", bbox: [-100, -200, 100, 200] }] };
const request = (value = sample) => ({ text: JSON.stringify(value), width: 1024, height: 512 });

test("converts compiled coordinates and produces an editable engine layout", async () => {
  const result = await importLayout(request());
  assert.deepEqual(result.state.layout.panels[0].bbox, [312, 156, 712, 356]);
  assert.equal(result.state.layout.panels[0].text, "hello");
  const generated = engine.generate({ ...result.state, mode: "layout", tags: [] });
  assert.equal(generated.layoutDraft.items[0].text, "hello");
  assert.deepEqual(JSON.parse(generated.layoutPrompt).items[0].bbox, sample.items[0].bbox);
});

test("提示词集合内容进入生成和导出", () => {
  const base = { layoutId: "illustration-single", mode: "layout", promptSnippets: ["custom atmosphere"] };
  for (const target of ["MOSS", "WAI", "Pony", "Anima", "Krea"]) {
    const request = { ...base, target };
    assert.match(engine.generate(request).positive, /custom atmosphere/);
    assert.match(engine.exportPrompt(request, "json"), /custom atmosphere/);
    if (target === "MOSS") assert.match(engine.exportPrompt(request, "moss"), /custom atmosphere/);
  }
});

test("标签模型保留编辑的场景和区域描述", () => {
  const layout = { id: "custom", width: 1024, height: 512, panels: [{ id: "x", role: "object", bbox: [0, 0, 1024, 512], desc: "silver_hair" }] };
  for (const target of ["WAI", "Pony", "Anima", "Krea"]) {
    const input = { target, mode: "layout", layout, scene: "blue_sky" };
    assert.match(engine.generate(input).positive, /silver_hair/);
    assert.match(engine.exportPrompt(input, "txt"), /blue_sky/);
  }
});

test("rejects invalid dimensions, unsupported formats and invalid boxes", async () => {
  for (const input of [{ ...request(), width: 1023 }, { ...request(), height: undefined }, request({ ...sample, bbox_format: "xyxy" }), request({ ...sample, items: [{ ...sample.items[0], bbox: [-999, 0, 1, 2] }] }), request({ ...sample, items: [{ ...sample.items[0], text: "" }] })]) {
    await assert.rejects(importLayout(input));
  }
});

test("ordinary text requires explicit LLM choice and never sends image data", async () => {
  let content;
  const settings = { get: () => ({ polish: { type: "default" } }), prepare: async () => ({ config: {}, async *stream(req) { content = req.messages[0].content; yield { type: "text-delta", text: "a market" }; yield { type: "finish", reason: { kind: "stop" } }; } }) };
  await assert.rejects(importLayout({ text: "market", width: 1024, height: 512 }, settings));
  const result = await importLayout({ text: "market", width: 1024, height: 512, useLlm: true, image: "private" }, settings);
  assert.equal(content.length, 1);
  assert.equal(content[0].type, "text");
  assert.ok(!JSON.stringify(content).includes("private"));
  assert.equal(result.coordinateSource, "full-canvas-placeholder");
  const automatic = await importLayout({ text: "market", prompt: { 1: { class_type: "EmptyLatentImage", inputs: { width: 1024, height: 512 } } }, useLlm: true }, settings);
  assert.deepEqual(automatic.dimensions, { width: 1024, height: 512, source: "generation-metadata" });
  assert.deepEqual(automatic.state.layout.panels[0].bbox, [0, 0, 1024, 512]);
});

test("resolves supported generation dimensions and rejects ambiguous graphs", async () => {
  const text = JSON.stringify(sample);
  const latent = (width, height) => ({ class_type: "EmptyLatentImage", inputs: { width, height } });
  const graphs = [
    { 1: latent(1024, 512) },
    { 1: latent([2, 0], [3, 0]), 2: { class_type: "PrimitiveInt", inputs: { value: 1024 } }, 3: { class_type: "PrimitiveInt", inputs: { value: 512 } } },
    { 1: latent([2, 0], [2, 1]), 2: { class_type: "ResolutionPreset", inputs: { resolution_json: '{"width":1024,"height":512}' } } },
  ];
  for (const prompt of graphs) assert.deepEqual((await importLayout({ text, prompt })).dimensions, { width: 1024, height: 512, source: "generation-metadata" });
  for (const prompt of [
    { 1: latent(1024, 512), 2: latent(1536, 1024) },
    { 1: latent(1024, 512), 2: latent([3, 0], 512), 3: { class_type: "Unknown", inputs: { value: 1024 } } },
    { 1: latent([2, 0], 512), 2: { class_type: "PrimitiveInt", inputs: { value: [2, 0] } } },
    { 1: latent([2, 1], [2, 0]), 2: { class_type: "ResolutionPreset", inputs: { resolution_json: "bad" } } },
  ]) await assert.rejects(importLayout({ text, prompt }), /请提供原始生成画布/);
  assert.deepEqual((await importLayout({ text, prompt: { 1: latent(1536, 1024) }, width: 1024, height: 512 })).dimensions, { width: 1024, height: 512, source: "provided" });
});

test("extracts original generation dimensions from actual PNG metadata", { skip: !fs.existsSync(referenceImage) }, async () => {
  const metadata = parseImageMetadata(fs.readFileSync(referenceImage));
  const text = metadata.positive.find((entry) => entry.text.includes("abs_centralized")).text;
  const result = await importLayout({ text, prompt: metadata.prompt });
  assert.deepEqual(result.dimensions, { width: 1536, height: 1024, source: "generation-metadata" });
  assert.deepEqual(result.state.layout.panels[0].bbox, [120, 40, 720, 360]);
  assert.ok(result.state.layout.panels[3].text);
  assert.equal(result.state.mode, "illustration");
  const rebuilt = engine.generate({ ...result.state, mode: "layout", tags: [] });
  assert.ok(rebuilt.layoutPrompt);
  const compiled = JSON.parse(rebuilt.layoutPrompt);
  assert.equal(compiled.items[0].text, result.state.layout.panels[0].text);
  assert.deepEqual(compiled.items[0].bbox, JSON.parse(text).items[0].bbox);
});

test("imports actual unstructured image prompt with generation dimensions", { skip: !fs.existsSync(unstructuredImage) }, async () => {
  const metadata = parseImageMetadata(fs.readFileSync(unstructuredImage));
  const text = metadata.positive.map(item => item.text).join(", ");
  const settings = { get: () => ({ polish: {} }), prepare: async () => ({ config: {}, async *stream() { yield { type: "text-delta", text: "garden scene" }; yield { type: "finish", reason: { kind: "stop" } }; } }) };
  const result = await importLayout({ text, prompt: metadata.prompt, useLlm: true }, settings);
  assert.deepEqual(result.dimensions, { width: 1536, height: 1024, source: "generation-metadata" });
  assert.equal(result.coordinateSource, "full-canvas-placeholder");
  assert.deepEqual(result.state.layout.panels[0].bbox, [0, 0, 1536, 1024]);
});

test("漫画和海报布局保留项目类型", async () => {
  const manga = await importLayout(request({ ...sample, summary: { caption: "story", canvas: "multi_panel" } }));
  assert.equal(manga.state.mode, "manga");
  assert.equal(manga.state.layout.canvas, "multi_panel");
  const poster = await importLayout(request({ ...sample, summary: { caption: "A typographic poster", canvas: "single" } }));
  assert.equal(poster.state.mode, "poster");
});

test("HTTP import returns a draft and saves only through the project endpoint", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "layout-import-"));
  let handler;
  apply({ inject(deps, callback) { if (deps[0] === "webServer") callback({ effect: (fn) => fn(), webServer: { register: (route) => { handler = route.handler; } } }); } }, { projectsDir: dir });
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); fs.rmSync(dir, { recursive: true, force: true }); });
  const root = `http://127.0.0.1:${server.address().port}/prompt-studio/api`;
  const post = (route, body) => fetch(root + route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const response = await post("/image/layout-import", request());
  assert.equal(response.status, 200);
  const draft = await response.json();
  assert.deepEqual(fs.readdirSync(dir), []);
  const saved = await post("/projects", { name: "导入", state: draft.state });
  assert.equal(saved.status, 201);
  assert.deepEqual((await saved.json()).state, draft.state);
  assert.equal((await post("/image/layout-import", { text: "ordinary" })).status, 400);
  const image = referenceImage;
  if (fs.existsSync(image)) {
    const response = await fetch(root + "/image/metadata", { method: "POST", headers: { "content-type": "image/png" }, body: fs.readFileSync(image) });
    assert.equal(response.status, 200);
    const metadata = await response.json();
    const text = metadata.positive.find(item => item.text.includes("abs_centralized")).text;
    const imported = await post("/image/layout-import", { text, prompt: metadata.prompt, useLlm: false });
    assert.equal(imported.status, 200);
    assert.deepEqual((await imported.json()).dimensions, { width: 1536, height: 1024, source: "generation-metadata" });
  }
});
