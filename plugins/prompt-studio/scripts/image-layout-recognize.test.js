import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { apply } from "../index.js";
import { recognizeImageLayout } from "../lib/image-layout-recognize.js";
import { importLayout } from "../lib/layout-import.js";

const sample = new URL("../../ref/f93e42d2bea7c7652f1252e0ca012091227002703.png", import.meta.url);
const layout = { summary: { caption: "scene" }, bbox_coord_space: "abs_centralized", bbox_format: "yxyx", items: [{ label: "text", caption: "title", text: "原文", bbox: [-100, -200, 100, 200] }] };
function synthetic(text, dimensions = true) {
  const graph = { 1: { class_type: "KSampler", inputs: { positive: [2, 0] } }, 2: { class_type: "CLIPTextEncode", inputs: { text } } };
  if (dimensions) graph[3] = { class_type: "EmptyLatentImage", inputs: { width: 1024, height: 512 } };
  const chunk = (type, data) => { const size = Buffer.alloc(4); size.writeUInt32BE(data.length); return Buffer.concat([size, Buffer.from(type), data, Buffer.alloc(4)]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(512); header.writeUInt32BE(256, 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("tEXt", Buffer.from(`prompt\0${JSON.stringify(graph)}`)), chunk("IEND", Buffer.alloc(0))]);
}

test("reports absent layouts, missing generation size, and malformed data", async () => {
  assert.equal((await recognizeImageLayout(synthetic("ordinary text"))).status, "no_layout");
  const unknown = await recognizeImageLayout(synthetic(`<|style|>anime<|/style|>${JSON.stringify(layout)}`, false));
  assert.equal(unknown.status, "unknown_generation_size");
  assert.equal(unknown.layout.items[0].text, "原文");
  assert.match(unknown.promptText, /^<\|style\|>anime<\|\/style\|>/);
  const restored = await importLayout({ text: unknown.promptText, width: 1024, height: 512 });
  assert.equal(restored.state.style, "moss-custom:anime");
  assert.equal(restored.state.layout.panels[0].text, "原文");
  assert.equal(unknown.imageBase64, undefined);
  await assert.rejects(recognizeImageLayout(synthetic(JSON.stringify({ ...layout, items: [{ ...layout.items[0], bbox: [0, 0, 0, 2] }] }), false)), /坐标无效/);
  await assert.rejects(recognizeImageLayout(synthetic('{"bbox_coord_space":')), /有效的 JSON/);
  await assert.rejects(recognizeImageLayout(synthetic(JSON.stringify({ ...layout, bbox_format: "xyxy" }))), /abs_centralized/);
  await assert.rejects(recognizeImageLayout(Buffer.from("bad")), /PNG/);
});

test("recognizes the supplied PNG and projects exact source coordinates", { skip: !fs.existsSync(sample) }, async () => {
  const result = await recognizeImageLayout(fs.readFileSync(sample));
  assert.equal(result.status, "ok");
  assert.deepEqual(result.imageSize, { width: 1552, height: 2192 });
  assert.deepEqual(result.generationSize, { width: 976, height: 1376 });
  assert.equal(result.regions.length, 7);
  assert.deepEqual(result.regions[0].generationBbox, [166, 509, 459, 1060]);
  assert.deepEqual(result.regions[0].imageBbox, [166 * 1552 / 976, 509 * 2192 / 1376, 459 * 1552 / 976, 1060 * 2192 / 1376]);
  assert.equal(result.regions.find(item => item.label === "text").text, "SCHALE 制作");
  assert.deepEqual(Buffer.from(result.imageBase64, "base64").subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
});

test("recognizes dimensions from a workflow-only PNG", async () => {
  const workflow = {
    nodes: [
      { id: 1, type: "EmptyLatentImage", inputs: [{ name: "width", widget: { name: "width" } }, { name: "height", widget: { name: "height" } }], widgets_values: [1024, 512] },
      { id: 2, type: "KSampler", inputs: [{ name: "positive", link: 1 }, { name: "latent_image", link: 2 }] },
      { id: 3, type: "CLIPTextEncode", widgets_values: [JSON.stringify(layout)] },
    ],
    links: [[1, 3, 0, 2, 0, "CONDITIONING"], [2, 1, 0, 2, 3, "LATENT"]],
  };
  const python = "import json,sys\nfrom PIL import Image,PngImagePlugin\nim=Image.new('RGB',(128,64),'white')\ninfo=PngImagePlugin.PngInfo()\ninfo.add_text('workflow',sys.argv[1])\nim.save(sys.stdout.buffer,format='PNG',pnginfo=info)";
  const image = execFileSync("python3", ["-c", python, JSON.stringify(workflow)]);
  const result = await recognizeImageLayout(image);
  assert.equal(result.status, "ok");
  assert.deepEqual(result.generationSize, { width: 1024, height: 512 });
  assert.equal(result.regions[0].text, "原文");
  assert.deepEqual(result.regions[0].imageBbox, [39, 19.5, 89, 44.5]);
});

test("HTTP endpoint reads PNG and leaves project files unchanged", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "layout-recognize-test-"));
  let handler;
  apply({ inject(deps, callback) { if (deps[0] === "webServer") callback({ effect: fn => fn(), webServer: { register: route => { handler = route.handler; } } }); } }, { projectsDir: dir });
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); fs.rmSync(dir, { recursive: true, force: true }); });
  const url = `http://127.0.0.1:${server.address().port}/prompt-studio/api/image/layout-recognize`;
  const png = execFileSync("python3", ["-c", "from PIL import Image; import sys; Image.new('RGB',(128,64),'white').save(sys.stdout.buffer,format='PNG')"]);
  const response = await fetch(url, { method: "POST", headers: { "content-type": "image/png" }, body: png });
  assert.equal(response.status, 200);
  const fallback = await response.json();
  assert.equal(fallback.status, "vision_required");
  assert.equal(fallback.reason, "no_model");
  assert.deepEqual(fs.readdirSync(dir), []);
  const invalid = await fetch(url, { method: "POST", body: Buffer.from("bad") });
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error, /图片/);
  if (fs.existsSync(sample)) {
    const real = await fetch(url, { method: "POST", headers: { "content-type": "image/png" }, body: fs.readFileSync(sample) });
    assert.equal(real.status, 200);
    const result = await real.json();
    assert.equal(result.status, "ok");
    assert.equal(result.regions.length, 7);
    assert.deepEqual(result.generationSize, { width: 976, height: 1376 });
    assert.deepEqual(fs.readdirSync(dir), []);
  }
});
