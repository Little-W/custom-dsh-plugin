import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { apply } from "../index.js";
import { createProjectStore } from "../lib/projects.js";
import { createEngine } from "../lib/engine.js";

test("阿罗娜示例保留参考内容、元素顺序和跨格坐标", () => {
  const source = JSON.parse(fs.readFileSync(new URL("../data/arona-example.json", import.meta.url), "utf8"));
  const layouts = JSON.parse(fs.readFileSync(new URL("../data/layouts.json", import.meta.url), "utf8"));
  const store = createProjectStore(path.join(os.tmpdir(), "unused-prompt-projects"), layouts);
  const { state, builtin } = store.get("example-arona");
  const { layout, prompt } = source;
  assert.equal(builtin, true);
  assert.equal(state.scene, "彩色漫画页面，浪花、街景与小店构成背景，阿罗娜跨越背景格。");
  assert.deepEqual(state.layout.palette, prompt.summary.palette);
  assert.deepEqual(state.layout.sourcePanels, layout.panels);
  assert.equal(state.layout.panels.length, 14);
  assert.equal(state.layout.panels.length, prompt.items.length);
  for (const [index, item] of prompt.items.entries()) {
    const actual = state.layout.panels[index];
    const [y1, x1, y2, x2] = layout.panels[item.panel - 1].slots[item.slot];
    assert.deepEqual(actual.bbox, [x1 + layout.canvas.width / 2, y1 + layout.canvas.height / 2, x2 + layout.canvas.width / 2, y2 + layout.canvas.height / 2]);
    assert.equal(actual.role, item.label);
    assert.equal(actual.desc, layout.panels[item.panel - 1].slotNotes[item.slot]);
    assert.match(actual.desc, /[\u3400-\u9fff]/u);
    assert.equal(actual.text, item.text);
    assert.deepEqual(actual.tags, item.tags);
    assert.deepEqual(actual.palette, item.palette);
    assert.equal(actual.sourcePanel, item.panel);
    assert.equal(actual.sourceSlot, item.slot);
  }
  const foreground = state.layout.panels.find((item) => item.sourcePanel === 1 && item.sourceSlot === "S");
  assert.deepEqual(foreground.bbox, [60, 190, 1604, 2360]);
  state.layout.panels[0].desc = "changed";
  assert.equal(store.get("example-arona").state.layout.panels[0].desc, layout.panels[0].slotNotes.C);
});

test("项目 HTTP 接口保存完整状态，示例可复制且只读", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prompt-studio-projects-"));
  let handler;
  const ctx = { inject(deps, callback) {
    if (deps[0] === "webServer") callback({ effect: (fn) => fn(), webServer: { register: (route) => { handler = route.handler; } } });
  } };
  apply(ctx, { projectsDir: dir });
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); fs.rmSync(dir, { recursive: true, force: true }); });
  const root = `http://127.0.0.1:${server.address().port}/prompt-studio/api/projects`;
  const request = async (suffix = "", method = "GET", body) => {
    const response = await fetch(root + suffix, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() };
  };
  const listed = await request();
  assert.equal(listed.status, 200);
  assert.equal(listed.body.projects.length, 5);
  const example = (await request("/example-arona")).body;
  assert.equal(example.state.layout.id, "manga-arona_wave_cutout");
  assert.equal((await request("/example-arona", "DELETE")).status, 403);
  assert.equal((await request("/example-arona", "PUT", { name: "x", state: {} })).status, 403);
  assert.equal((await request("", "POST", { name: "", state: {} })).status, 400);
  assert.equal((await request("/not-an-id")).status, 404);
  const generation = { version: 1, usedLlm: true, request: JSON.stringify({ target: "MOSS", scene: "测试" }), result: { positive: "模型整理后的提示词", negative: "", notes: [], layoutPrompt: "{\"items\":[]}" } };
  const promptHistory = Array.from({ length: 10 }, (_, index) => ({ ...generation, source: index ? "generated" : "embedded", result: { ...generation.result, positive: `版本 ${index + 1}` } }));
  const state = { ...example.state, arbitrary: { nested: [1, "文字"] }, generation, promptHistory };
  const created = await request("", "POST", { name: "我的副本", state });
  assert.equal(created.status, 201);
  const id = created.body.id;
  assert.deepEqual((await request(`/${id}`)).body.state, state);
  const updated = await request(`/${id}`, "PUT", { name: "已修改", state: { layout: state.layout } });
  assert.equal(updated.status, 200);
  assert.notEqual(updated.body.updatedAt, created.body.updatedAt);
  const stale = await request(`/${id}`, "PUT", { name: "过期修改", state, expectedUpdatedAt: created.body.updatedAt });
  assert.equal(stale.status, 409);
  assert.deepEqual((await request(`/${id}`)).body, updated.body);
  const longText = "画".repeat(150000);
  const longHistory = Array.from({ length: 10 }, () => ({ ...generation, result: { ...generation.result, positive: longText } }));
  const largeState = { ...example.state, promptHistory: longHistory };
  const largeProject = await request("", "POST", { name: "较长提示词", state: largeState });
  assert.equal(largeProject.status, 201);
  assert.equal((await request(`/${largeProject.body.id}`)).body.state.promptHistory[9].result.positive, longText);
  assert.equal((await request(`/${largeProject.body.id}`, "PUT", { name: "较长提示词", state: largeState })).status, 200);
  assert.equal((await request(`/${largeProject.body.id}`, "DELETE")).status, 200);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), "utf8")).name, "已修改");
  const layouts = JSON.parse(fs.readFileSync(new URL("../data/layouts.json", import.meta.url), "utf8"));
  assert.deepEqual(createProjectStore(dir, layouts).get(id), updated.body);
  assert.equal((await request()).body.projects.length, 6);
  assert.equal((await request(`/${id}`, "DELETE")).status, 200);
  assert.equal((await request(`/${id}`)).status, 404);
  assert.equal((await request("/example-pink-street")).body.state.scene, "街景逆光，粉发粉瞳，单手拈花。");
});

test("智能体项目工具支持局部更新并拒绝过期版本", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prompt-studio-tool-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tools = new Map();
  apply({ inject(deps, callback) {
    if (deps[0] === "tools") callback({ effect: (fn) => fn(), tools: { register: (tool) => tools.set(tool.name, tool) } });
  } }, { projectsDir: dir });
  const tool = tools.get("prompt_studio_project");
  const example = await tool.execute({ action: "read", id: "example-arona" });
  const saved = await tool.execute({ action: "create", name: "项目", state: example.state });
  const edited = await tool.execute({ action: "update", id: saved.id, expectedUpdatedAt: saved.updatedAt, state: { scene: "新场景" } });
  assert.equal(edited.state.scene, "新场景");
  assert.deepEqual(edited.state.layout, example.state.layout);
  await assert.rejects(() => tool.execute({ action: "update", id: saved.id, expectedUpdatedAt: "过期", state: {} }), /重新读取/);
  await assert.rejects(() => tool.execute({ action: "update", id: example.id, expectedUpdatedAt: "x", state: {} }), /只读/);
});

test("内置项目均可恢复并生成提示词", () => {
  const engine = createEngine(new URL("../data", import.meta.url).pathname);
  const store = createProjectStore(path.join(os.tmpdir(), "unused-prompt-projects"), engine.layouts);
  for (const id of ["example-arona", "example-toki", "example-chibi-beach", "example-pink-street", "example-white-window"]) {
    const { state } = store.get(id);
    const result = engine.generate({ ...state, mode: "layout", layoutId: state.layout.id, tags: state.selectedTags });
    assert.ok(result.positive, `${id} 缺少正向提示词`);
    assert.equal(result.notes.filter((item) => item.level === "error").length, 0, `${id} 包含布局错误`);
    if (state.target === "MOSS") assert.ok(result.layoutPrompt, `${id} 缺少布局`);
  }
});
