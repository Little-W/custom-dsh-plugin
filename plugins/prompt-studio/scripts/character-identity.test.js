import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createEngine } from "../lib/engine.js";
import { polishLayout } from "../lib/layout-polish.js";

const data = path.join(path.dirname(fileURLToPath(import.meta.url)), "../data");
const engine = createEngine(data);
const layout = (descriptions) => ({ width: 1024, height: 1024, panels: descriptions.map((desc, i) => ({ id: String(i), role: "character", bbox: [0, 0, 512, 512], desc })) });
const items = (result) => JSON.parse(result.layoutPrompt).items;

test("character regions prevent contradictory single-person negatives", () => {
  const request = { target: "MOSS", mode: "layout", negative: "full", characters: [] };
  const pair = engine.generate({ ...request, layout: layout(["Aru", "Kayoko"]) });
  assert.doesNotMatch(pair.negative, /(?:^|, )2girls(?:,|$)|multiple_girls/);
  const single = engine.generate({ ...request, layout: layout(["Aru"]) });
  assert.match(single.negative, /(?:^|, )2girls(?:,|$)/);
});

test("identifies Arona in each described character item and preserves dialogue", () => {
  const result = engine.generate({ target: "MOSS", mode: "layout", layoutId: "manga-arona_wave_cutout", texts: { "text-tl-1": "  夏日\n浪潮！  " } });
  const compiled = items(result);
  for (const item of compiled.filter((item) => item.label === "character")) {
    assert.match(item.caption, /Arona from Blue Archive/);
    assert.match(item.caption, /arona_\(blue_archive\)/);
    assert.doesNotMatch(item.caption, /blue_hair|white_sailor/);
  }
  assert.equal(compiled.find((item) => item.text?.includes("浪潮"))?.text, "  夏日\n浪潮！  ");
});

test("binds selected characters by description and never by item order", () => {
  const request = { target: "MOSS", mode: "layout", characters: [{ en: "hakurei_reimu", desc: "first detail" }, { en: "kirisame_marisa", desc: "second detail" }], layout: layout(["雾雨魔理沙挥手", "未知人物", "博丽灵梦站立", "arona_(blue_archive)微笑"]) };
  const captions = items(engine.generate(request)).map((item) => item.caption);
  assert.match(captions[0], /second detail/);
  assert.doesNotMatch(captions[0], /first detail/);
  assert.doesNotMatch(captions[1], /detail|hakurei|kirisame/);
  assert.match(captions[2], /first detail/);
  assert.doesNotMatch(captions[2], /second detail/);
  assert.match(captions[3], /Arona from Blue Archive/);
  assert.equal((captions[3].match(/arona_\(blue_archive\)/g) || []).length, 1);
});

test("stores a recognized character tag independently of its caption", () => {
  const result = engine.generate({ target: "MOSS", mode: "layout", layout: layout(["薇尔莉特violet_evergarden望向天空", "未知人物"]) });
  const compiled = items(result);
  assert.deepEqual(compiled[0].tags, ["violet_evergarden"]);
  assert.equal(compiled[1].tags, undefined);
  assert.deepEqual(result.layoutDraft.items[0].tags, ["violet_evergarden"]);
});

test("keeps character tags when the language model omits them", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "identity-polish-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "references"));
  fs.writeFileSync(path.join(dir, "references", "moss-pages.md"), "Layout reference");
  const skills = { get: async () => ({ content: "Prompt guidance", resourceBase: { kind: "directory", path: dir } }) };
  const settings = { get: () => ({ polish: {} }), prepare: async () => ({ config: {}, async *stream(options) {
    yield { type: "text-delta", text: options.messages[0].content[0].text.includes("<original>\n") ? '{"additions":[],"omissions":[]}' : JSON.stringify({ summary: "A train at sunset", panels: [{ id: "0", caption: "A woman looks at the sky." }] }) };
    yield { type: "finish", reason: { kind: "stop" } };
  } }) };
  const request = { target: "MOSS", mode: "layout", layout: layout(["薇尔莉特violet_evergarden望向天空"]) };
  const result = await polishLayout({ confirm: true, request }, engine, settings, skills);
  const item = items(result)[0];
  assert.deepEqual(item.tags, ["violet_evergarden"]);
  assert.equal(item.caption, "Violet Evergarden from Violet Evergarden, violet_evergarden. A woman looks at the sky.");
});

test("resolves unique Chinese names and English keys for other models", () => {
  for (const character of [{ name: "阿罗娜" }, { en: "arona_(blue_archive)" }, { tag: "arona_(blue_archive)" }]) {
    for (const target of ["WAI", "Pony", "Anima"]) {
      assert.match(engine.generate({ target, characters: [character] }).positive, /arona_\(blue_archive\)/);
    }
  }
});

test("preserves version qualifiers and does not infer MOSS appearance or gender", () => {
  const result = engine.generate({ target: "MOSS", mode: "layout", characters: [{ en: "hakurei_reimu" }], layout: layout(["shiroko_(swimsuit)_(blue_archive) stands", "博丽灵梦挥手"]) });
  const captions = items(result).map((item) => item.caption);
  assert.match(captions[0], /Shiroko \(Swimsuit\) from Blue Archive/);
  assert.match(captions[0], /shiroko_\(swimsuit\)_\(blue_archive\)/);
  assert.doesNotMatch(captions[1], /brown_hair|brown_eyes/);
  assert.doesNotMatch(result.caption, /A girl|brown_hair|brown_eyes/);
});

test("binds an explicitly selected short Chinese name to its described region", () => {
  const result = engine.generate({ target: "MOSS", mode: "layout", characters: [{ name: "白子" }], layout: layout(["白子向前奔跑", "一位陌生人站立"]) });
  const captions = items(result).map((item) => item.caption);
  assert.match(captions[0], /Shiroko from Blue Archive/);
  assert.match(captions[0], /shiroko_\(blue_archive\)/);
  assert.doesNotMatch(captions[1], /shiroko|白子/i);
});

test("ambiguous names, short words and multiple identities do not bind details", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "identity-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const rows = [["同名角色", "first_(series)", "角色", "作品", 0], ["同名角色", "second_(series)", "角色", "作品", 0], ["小明", "xiaoming", "角色", "作品", 0], ["独特角色", "unique_(series)", "角色", "作品", 0], ["Rem", "rem_(series)", "角色", "作品", 0]];
  for (const [name, value] of Object.entries({ "tags.json": { rows }, "chars.json": {}, "styles.json": [], "layouts.json": [], "guide.json": {} })) fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
  const local = createEngine(dir);
  const result = local.generate({ target: "MOSS", mode: "layout", characters: [{ name: "同名角色", desc: "ambiguous detail" }, { en: "unique_(series)", desc: "unique detail" }], layout: layout(["同名角色站立", "小明亮起灯", "独特角色和first_(series)同行", "unique_(series)独自站立", "remember a moment"]) });
  const captions = items(result).map((item) => item.caption);
  assert.equal(captions[0], "同名角色站立");
  assert.equal(captions[1], "小明亮起灯");
  assert.equal(captions[2], "独特角色和first_(series)同行");
  assert.match(captions[3], /unique detail/);
  assert.equal(captions[4], "remember a moment");
});
