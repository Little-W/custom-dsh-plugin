import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createEngine } from "../lib/engine.js";
import { createProjectStore } from "../lib/projects.js";
import { compileManga } from "../lib/manga-layout.js";
import { polishLayout } from "../lib/layout-polish.js";
import { importLayout } from "../lib/layout-import.js";

const engine = createEngine(new URL("../data/", import.meta.url).pathname);
const source = JSON.parse(fs.readFileSync(new URL("../data/arona-example.json", import.meta.url), "utf8"));
const state = createProjectStore(path.join(os.tmpdir(), "unused-manga-example"), engine.layouts).get("example-arona").state;
const request = { ...state, projectMode: "manga", mode: "layout" };

test("阿罗娜示例以中文描述通过原漫画节点编译", () => {
  const actual = JSON.parse(engine.generate(request).layoutPrompt);
  const content = structuredClone(source.prompt);
  content.summary.caption = state.scene;
  content.items.forEach((item) => { item.caption = source.layout.panels[item.panel - 1].slotNotes[item.slot] + (item.label === "text" ? " Typography: center-aligned text." : ""); });
  const original = JSON.parse(compileManga(source.layout, content));
  assert.deepEqual(actual, original);
  assert.equal(actual.items.length, 14);
  assert.deepEqual(actual.summary.palette, source.prompt.summary.palette);
  assert.match(actual.summary.caption, /exactly 4 distinct comic panels/);
  assert.ok(!actual.summary.caption.includes("do not draw panel borders"));
});

test("漫画模型使用原节点说明和技能并保留真实槽位及文字", async () => {
  let response = `已按原意整理。\n\n\`\`\`json\n${JSON.stringify(source.prompt)}\n\`\`\``;
  let submitted;
  const settings = { get: () => ({ polish: { type: "default" } }), prepare: async () => ({ config: {}, async *stream(options) {
    if (options.messages[0].content[0].text.includes("<original>\n")) {
      yield { type: "text-delta", text: JSON.stringify({ additions: [], omissions: [] }) };
      yield { type: "finish", reason: { kind: "stop" } };
      return;
    }
    submitted = options.messages[0].content;
    yield { type: "text-delta", text: response };
    yield { type: "finish", reason: { kind: "stop" } };
  } }) };
  const actual = await polishLayout({ confirm: true, request }, engine, settings);
  const compiled = JSON.parse(actual.layoutPrompt);
  assert.equal(compiled.items.length, 14);
  assert.deepEqual(compiled.items.filter((item) => item.label === "text").map((item) => item.text), source.prompt.items.filter((item) => item.label === "text").map((item) => item.text));
  assert.deepEqual(compiled.items[8].bbox, [-1058, -772, 1112, 772]);
  assert.deepEqual(compiled.items[8].tags, ["arona (blue archive)"]);
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].type, "text");
  assert.match(submitted[0].text, /请结合用户最新要求、原文及下方版式描述/);
  assert.match(submitted[0].text, /MOSS 漫画参考图反推（通用版）/);
  assert.match(submitted[0].text, /1（position=top-waves）/);
  const given = JSON.parse(submitted[0].text.match(/<project>\n([\s\S]*?)\n<\/project>/)[1]);
  assert.equal(given.summary.caption, state.scene);
  assert.equal(given.items[0].caption, source.layout.panels[0].slotNotes.C);
  assert.match(compiled.items[0].caption, /energetic aqua and sky-blue waves/);
  const organized = structuredClone(source.prompt);
  organized.summary.caption = "An organized full-color comic page.";
  organized.items.forEach((item) => { item.caption = `Detailed scene for panel ${item.panel}, region ${item.slot}.`; });
  response = JSON.stringify(organized);
  const refined = JSON.parse((await polishLayout({ confirm: true, request }, engine, settings)).layoutPrompt);
  assert.match(refined.items[0].caption, /Detailed scene/);
  assert.ok(!refined.items[0].caption.includes(source.prompt.items[0].caption));
  assert.ok(!refined.summary.caption.includes(source.prompt.summary.caption));
  for (const change of [
    (copy) => { copy.items[9].text = "改写的台词"; },
    (copy) => { copy.items[1].slot = copy.items[0].slot; copy.items[1].panel = copy.items[0].panel; },
    (copy) => { copy.items[0].bbox = [0, 0, 1, 1]; },
    (copy) => { copy.items.pop(); },
    (copy) => { copy.summary.caption += " 中文描述"; },
    (copy) => { copy.items[0].caption += " 中文描述"; },
  ]) {
    const bad = structuredClone(source.prompt); change(bad); response = JSON.stringify(bad);
    await assert.rejects(() => polishLayout({ confirm: true, request }, engine, settings), { status: 422 });
  }
});

test("自由编辑的漫画方框使用实际坐标生成槽位", async () => {
  const layout = { id: "manual", mode: "manga", width: 1024, height: 1024, canvas: "multi_panel", panels: [
    { id: "a", role: "panel", bbox: [0, 0, 512, 1024], desc: "left" },
    { id: "b", role: "panel", bbox: [512, 0, 1024, 1024], desc: "right" },
    { id: "c", role: "character", bbox: [300, 100, 900, 900], desc: "one figure crosses the border" },
    { id: "t", role: "text", bbox: [40, 80, 400, 240], desc: "caption", text: "  原文\n台词  " },
  ] };
  const custom = { target: "MOSS", mode: "layout", projectMode: "manga", layout };
  let given;
  const settings = { get: () => ({ polish: { type: "default" } }), prepare: async () => ({ config: {}, async *stream(options) {
    if (options.messages[0].content[0].text.includes("<original>\n")) {
      yield { type: "text-delta", text: JSON.stringify({ additions: [], omissions: [] }) };
      yield { type: "finish", reason: { kind: "stop" } };
      return;
    }
    given = JSON.parse(options.messages[0].content[0].text.match(/<project>\n([\s\S]*?)\n<\/project>/)[1]);
    const items = given.items.map((item) => ({ ...item, caption: `Detailed ${item.caption}` }));
    yield { type: "text-delta", text: JSON.stringify({ summary: { caption: "A two-panel color comic" }, items }) };
    yield { type: "finish", reason: { kind: "stop" } };
  } }) };
  const result = await polishLayout({ confirm: true, request: custom }, engine, settings);
  const compiled = JSON.parse(result.layoutPrompt);
  assert.equal(compiled.items.length, 4);
  assert.match(compiled.summary.caption, /exactly 2 distinct comic panels/);
  assert.deepEqual(compiled.items[2].bbox, [-412, -212, 388, 388]);
  assert.equal(compiled.items[3].text, "  原文\n台词  ");
  assert.equal(given.items[0].slot, "F");
  assert.equal(given.items[1].slot, "F");
});

test("漫画润色独立核查新增和遗漏，并在核查不可用时拒绝", async () => {
  let check = JSON.stringify({ additions: [], omissions: [] });
  let polished = structuredClone(source.prompt);
  let calls = 0;
  const settings = { get: () => ({ polish: {} }), prepare: async () => ({ config: {}, async *stream(options) {
    calls++;
    const checking = options.messages[0].content[0].text.includes("<original>\n");
    if (checking && check instanceof Error) throw check;
    yield { type: "text-delta", text: checking ? check : JSON.stringify(polished) };
    yield { type: "finish", reason: { kind: "stop" } };
  } }) };
  await polishLayout({ confirm: true, request }, engine, settings);
  assert.equal(calls, 2);
  polished.items[8].caption = "A character wears a blue jacket.";
  for (const [answer, message, status] of [
    [JSON.stringify({ additions: ["a blue jacket"], omissions: [] }), /新增.*blue jacket/, 422],
    [JSON.stringify({ additions: [], omissions: ["red scarf"] }), /遗漏.*red scarf/, 422],
    ["{}", /格式/, 422],
    [new Error("unavailable"), /核查模型不可用/, 502],
  ]) {
    check = answer;
    await assert.rejects(() => polishLayout({ confirm: true, request }, engine, settings), { status, message });
  }
});

test("漫画润色翻译字体描述并保留可导入的字体和文字", async () => {
  const custom = { target: "MOSS", mode: "layout", projectMode: "manga", layout: { width: 1024, height: 1024, panels: [
    { id: "t", role: "text", bbox: [40, 80, 400, 240], desc: "Speech bubble", text: "  原文\n台词  ", textAlign: "right", writingMode: "vertical", fontFamily: '黑体 "标题"' },
  ] } };
  let fontStyle = "bold Chinese sans-serif lettering";
  const settings = { get: () => ({ polish: {} }), prepare: async () => ({ async *stream(options) {
    if (options.messages[0].content[0].text.includes("<original>\n")) {
      yield { type: "text-delta", text: JSON.stringify({ additions: [], omissions: [] }) };
      yield { type: "finish", reason: { kind: "stop" } };
      return;
    }
    const input = JSON.parse(options.messages[0].content[0].text.match(/<project>\n([\s\S]*?)\n<\/project>/)[1]);
    const item = { ...input.items[0], caption: "A speech bubble", fontStyle };
    yield { type: "text-delta", text: JSON.stringify({ summary: { caption: "A comic page" }, items: [item] }) };
    yield { type: "finish", reason: { kind: "stop" } };
  } }) };
  const result = await polishLayout({ confirm: true, request: custom }, engine, settings);
  const item = JSON.parse(result.layoutPrompt).items[0];
  assert.equal(item.text, "  原文\n台词  ");
  assert.match(item.caption, /bold Chinese sans-serif lettering/);
  assert.doesNotMatch(item.caption, /黑体/);
  assert.doesNotMatch(item.caption, /original font:|\\u[0-9a-f]{4}/i);
  const imported = await importLayout({ text: result.layoutPrompt, width: 1024, height: 1024 }, null, engine);
  assert.equal(imported.state.layout.panels[0].fontFamily, "bold Chinese sans-serif lettering");
  assert.equal(imported.state.layout.panels[0].text, item.text);
  fontStyle = "中文字体";
  await assert.rejects(() => polishLayout({ confirm: true, request: custom }, engine, settings), { status: 422 });
  fontStyle = undefined;
  await assert.rejects(() => polishLayout({ confirm: true, request: custom }, engine, settings), { status: 422 });
});

test("在参考版式中新建分格时保留原版式并增加分格", () => {
  const layout = structuredClone(state.layout);
  layout.panels.push({ id: "new-frame", role: "panel", bbox: [100, 100, 300, 300], desc: "An added panel" });
  const result = JSON.parse(engine.generate({ ...request, layout }).layoutPrompt);
  assert.match(result.summary.caption, /exactly 5 distinct comic panels/);
  assert.equal(result.items.length, 15);
  assert.deepEqual(result.items.at(-1).bbox, [-1148, -732, -948, -532]);
});

test("漫画整页描述保留角色、标签和提示词条目", () => {
  const result = JSON.parse(engine.generate({ ...request, tags: [{ en: "night_sky" }], promptSnippets: ["A red scarf flutters in the wind"] }).layoutPrompt);
  assert.match(result.summary.caption, /night_sky/);
  assert.match(result.summary.caption, /A red scarf flutters in the wind/);
});
