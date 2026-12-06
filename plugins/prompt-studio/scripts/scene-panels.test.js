import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { createEngine } from "../lib/engine.js";
import { polishLayout } from "../lib/layout-polish.js";
import { importLayout } from "../lib/layout-import.js";
import { mangaRegistry } from "../lib/manga-layout.js";

const engine = createEngine(new URL("../data/", import.meta.url).pathname);
const layout = { id: "weather", mode: "manga", width: 1024, height: 1024, panels: [
  { id: "sun", role: "panel", sceneMode: "separate", bbox: [0, 0, 512, 1024], desc: "Sunny left landscape" },
  { id: "rain", role: "panel", sceneMode: "separate", bbox: [512, 0, 1024, 1024], desc: "Rainy right landscape" },
  { id: "fog", role: "panel", sceneMode: "overlap", bbox: [200, 100, 800, 500], desc: "Overlapping fog" },
  { id: "subject", role: "character", bbox: [300, 100, 800, 900], desc: "A person crossing both panels" },
] };
const request = { target: "MOSS", mode: "layout", projectMode: "manga", scene: "Two weather scenes", layout };

test("non-character, non-text content boxes can change type without changing their content", () => {
  const source = fs.readFileSync(new URL("../client.js", import.meta.url), "utf8");
  const helpers = source.slice(source.indexOf("    function contentBoxType("), source.indexOf("    const PREVIEW_COLORS"));
  const { contentBoxType, contentBoxTypePatch } = vm.runInNewContext(`${helpers}\n({ contentBoxType, contentBoxTypePatch })`);
  const panel = { id: "a", role: "object", bbox: [10, 20, 30, 40], desc: "内容", sourcePanel: 1, sourceSlot: "F" };
  for (const type of ["legacy", "separate", "overlap", "object"]) {
    const changed = { ...panel, ...contentBoxTypePatch(panel, type) };
    assert.equal(contentBoxType(changed), type);
    assert.deepEqual(changed.bbox, panel.bbox);
    assert.equal(changed.desc, "内容");
    assert.equal(changed.sourceSlot, "F");
  }
  for (const role of ["character", "text", "bubble", "caption"]) assert.equal(contentBoxTypePatch({ role }, "object"), null);
});

test("separate and overlapping regions preserve geometry in manga and exports", () => {
  const result = engine.generate(request);
  const output = JSON.parse(result.layoutPrompt);
  assert.match(output.summary.caption, /exactly 2 distinct comic panels/);
  assert.match(output.summary.caption, /Foreground subjects may cross panel boundaries/);
  assert.deepEqual(output.items.map((item) => item.bbox), [[-512, -512, 512, 0], [-512, 0, 512, 512], [-412, -312, -12, 288], [-412, -212, 388, 288]]);
  assert.match(output.items[0].caption, /Sunny.*Independent scene background/);
  assert.match(output.items[1].caption, /Rainy.*Independent scene background/);
  assert.match(output.items[2].caption, /Overlapping background region/);
  assert.equal(result.layoutDraft.items[0].sceneMode, "separate");
  assert.equal(JSON.parse(engine.exportResult(result, "json")).layout.items[2].sceneMode, "overlap");
  assert.equal(engine.exportResult(result, "moss"), result.layoutPrompt);
});

test("MOSS layout import restores scene types and positions", async () => {
  const result = engine.generate(request);
  const imported = await importLayout({ text: result.layoutPrompt, width: 1024, height: 1024 }, null, engine);
  assert.deepEqual(imported.state.layout.panels.map((panel) => panel.sceneMode || null), ["separate", "separate", "overlap", null]);
  assert.deepEqual(imported.state.layout.panels.map((panel) => panel.bbox), layout.panels.map((panel) => panel.bbox));
  assert.deepEqual(imported.state.layout.panels.map((panel) => panel.role), ["panel", "panel", "panel", "character"]);
});

test("converting a source frame to overlapping background removes only that frame", () => {
  const old = { ...layout, sourcePanels: [
    { position: "left", slots: { F: [-512, -512, 512, 0] } },
    { position: "right", slots: { F: [-512, 0, 512, 512] } },
  ], panels: [
    { ...layout.panels[0], sourcePanel: 1, sourceSlot: "F", sceneMode: "overlap" },
    { ...layout.panels[1], sourcePanel: 2, sourceSlot: "F" },
    { ...layout.panels[3], sourcePanel: 1, sourceSlot: "C" },
  ] };
  const result = mangaRegistry(old, { items: old.panels.map((panel) => ({ label: panel.role === "character" ? "character" : "object", caption: panel.desc, sceneMode: panel.sceneMode })) });
  assert.equal(result.layout.panels.length, 1);
  assert.equal(result.layout.panels[0].position, "right");
  assert.notEqual(result.entries[0].slot, "F");
  assert.equal(result.entries[1].slot, "F");
  assert.equal(result.entries[2].panel, 1);
});

test("converting a source frame to an object removes only its original frame", () => {
  const converted = { ...layout, sourcePanels: [
    { position: "left", slots: { F: [-512, -512, 512, 0] } },
    { position: "right", slots: { F: [-512, 0, 512, 512] } },
  ], panels: [
    { ...layout.panels[0], role: "object", sceneMode: undefined, sourcePanel: 1, sourceSlot: "F" },
    { ...layout.panels[1], sourcePanel: 2, sourceSlot: "F" },
  ] };
  const result = mangaRegistry(converted, { items: converted.panels.map((panel) => ({ label: "object", caption: panel.desc })) });
  assert.equal(result.layout.panels.length, 1);
  assert.equal(result.layout.panels[0].position, "right");
  assert.notEqual(result.entries[0].slot, "F");
  assert.equal(result.entries[1].slot, "F");
});

test("illustration and other targets carry scene semantics and allow split screens", () => {
  for (const target of ["MOSS", "WAI", "Pony", "Anima", "Krea"]) {
    const result = engine.generate({ ...request, target, projectMode: "illustration", layout: { ...layout, mode: "illustration" } });
    assert.ok(!result.negative.includes("split_screen"));
    if (target === "MOSS") {
      const parsed = JSON.parse(result.layoutPrompt);
      assert.match(parsed.summary.caption, /Foreground subjects may cross/);
      assert.match(parsed.items[0].caption, /Independent scene background/);
      assert.deepEqual(parsed.items[3].bbox, [-412, -212, 388, 288]);
    } else {
      assert.match(result.positive, /Independent scene background/);
      assert.match(result.positive, /xyxy \[0, 0, 512, 1024\]/);
    }
  }
});

test("scene mode validation and overlap warning apply only to explicit separate backgrounds", () => {
  const overlapping = structuredClone(layout);
  overlapping.panels[1].bbox[0] = 511;
  assert.ok(engine.generate({ ...request, layout: overlapping }).notes.some((note) => note.message.includes("独立场景区域")));
  assert.ok(!engine.generate(request).notes.some((note) => note.message.includes("独立场景区域")));
  overlapping.panels[0].sceneMode = "invalid";
  assert.throws(() => engine.generate({ ...request, layout: overlapping }), /sceneMode/);
  overlapping.panels[0].sceneMode = "separate";
  overlapping.panels[3].sceneMode = "overlap";
  assert.throws(() => engine.generate({ ...request, layout: overlapping }), /sceneMode/);
});

test("manga LLM cannot erase or alter scene semantics", async () => {
  let input, mutation = false;
  const settings = { get: () => ({ polish: {} }), prepare: async () => ({ config: {}, async *stream(options) {
    if (options.messages[0].content[0].text.includes("<original>\n")) { yield { type: "text-delta", text: '{"additions":[],"omissions":[]}' }; yield { type: "finish", reason: { kind: "stop" } }; return; }
    input = JSON.parse(options.messages[0].content[0].text.match(/<project>\n([\s\S]*?)\n<\/project>/)[1]);
    const items = input.items.map(({ sceneMode, ...item }) => ({ ...item, caption: `Detailed ${item.caption}` }));
    if (mutation) items[0].sceneMode = "overlap";
    yield { type: "text-delta", text: JSON.stringify({ summary: { caption: "Two weather scenes" }, items }) };
    yield { type: "finish", reason: { kind: "stop" } };
  } }) };
  const result = await polishLayout({ confirm: true, request }, engine, settings);
  assert.equal(input.items[0].sceneMode, "separate");
  assert.equal(input.items[2].sceneMode, "overlap");
  const output = JSON.parse(result.layoutPrompt);
  assert.match(output.summary.caption, /Foreground subjects may cross/);
  assert.match(output.items[0].caption, /Independent scene background/);
  assert.match(output.items[2].caption, /Overlapping background region/);
  mutation = true;
  await assert.rejects(() => polishLayout({ confirm: true, request }, engine, settings), { status: 422 });
});

test("non-manga LLM retains scene semantics for all text targets", async () => {
  let input;
  const settings = { get: () => ({ polish: {} }), prepare: async () => ({ config: {}, async *stream(options) {
    if (options.messages[0].content[0].text.includes("<original>\n")) { yield { type: "text-delta", text: '{"additions":[],"omissions":[]}' }; yield { type: "finish", reason: { kind: "stop" } }; return; }
    input = JSON.parse(options.messages[0].content[0].text.match(/<input>\n([\s\S]*?)\n<\/input>/)[1]);
    yield { type: "text-delta", text: JSON.stringify({ summary: "Two distinct weather scenes", panels: input.panels.map((panel) => ({ id: panel.id, caption: `Detailed ${panel.caption}` })) }) };
    yield { type: "finish", reason: { kind: "stop" } };
  } }) };
  const skills = { get: async () => ({ content: "Test prompt guidance" }) };
  for (const target of ["WAI", "Pony", "Anima", "Krea"]) {
    const result = await polishLayout({ confirm: true, request: { ...request, target, projectMode: "illustration", layout: { ...layout, mode: "illustration" } } }, engine, settings, skills);
    assert.equal(input.panels[0].sceneMode, "separate");
    assert.equal(input.panels[2].sceneMode, "overlap");
    assert.match(result.positive, /Independent scene background/);
    assert.match(result.positive, /Overlapping background region/);
    assert.match(result.positive, /Foreground subjects may cross/);
  }
});

test("overlapping-only background regions do not create manga frames", () => {
  const only = { ...layout, panels: [layout.panels[2], layout.panels[3]] };
  const result = JSON.parse(engine.generate({ ...request, layout: only }).layoutPrompt);
  assert.doesNotMatch(result.summary.caption, /distinct comic panels/);
  assert.match(result.items[0].caption, /Overlapping background region/);
  assert.deepEqual(result.items[1].bbox, [-412, -212, 388, 288]);
});

test("MOSS illustration retains explicit scene separation in model and direct output", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "scene-skill-"));
  try {
    fs.mkdirSync(path.join(root, "references"));
    fs.writeFileSync(path.join(root, "references", "moss-pages.md"), "Reference");
    const skills = { get: async () => ({ content: "Guidance", resourceBase: { kind: "directory", path: root } }) };
    const settings = { get: () => ({ polish: {} }), prepare: async () => ({ config: {}, async *stream(options) {
      if (options.messages[0].content[0].text.includes("<original>\n")) { yield { type: "text-delta", text: '{"additions":[],"omissions":[]}' }; yield { type: "finish", reason: { kind: "stop" } }; return; }
      const input = JSON.parse(options.messages[0].content[0].text.match(/<input>\n([\s\S]*?)\n<\/input>/)[1]);
      yield { type: "text-delta", text: JSON.stringify({ summary: "One continuous rainy city", panels: input.panels.map((panel) => ({ id: panel.id, caption: panel.caption })) }) };
      yield { type: "finish", reason: { kind: "stop" } };
    } }) };
    const illustration = { ...request, projectMode: "illustration", layout: { ...layout, mode: "illustration" } };
    for (const result of [engine.generate(illustration), await polishLayout({ confirm: true, request: illustration }, engine, settings, skills)]) {
      assert.match(result.positive, /Sunny left landscape/);
      assert.match(result.positive, /Rainy right landscape/);
      assert.match(result.positive, /sharp hard cut/);
      assert.doesNotMatch(result.positive, /One continuous rainy city/);
      assert.match(JSON.parse(result.layoutPrompt).summary.caption, /sharp hard cut/);
    }
    const legacy = { ...illustration, layout: { ...illustration.layout, panels: illustration.layout.panels.map(({ sceneMode, ...panel }) => panel) } };
    const result = await polishLayout({ confirm: true, request: legacy }, engine, settings, skills);
    assert.equal(result.caption, "One continuous rainy city");
    assert.match(result.negative, /split_screen/);
    assert.doesNotMatch(result.positive, /sharp hard cut/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
