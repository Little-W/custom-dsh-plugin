import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createEngine } from "../lib/engine.js";
import { importLayout } from "../lib/layout-import.js";
import { extractTypography, TEXT_STYLE_PRESETS } from "../lib/text-typography.js";

const engine = createEngine(fileURLToPath(new URL("../data", import.meta.url)));
const original = "  海报标题\n竖排文字！  ";
const layout = { width: 1024, height: 512, panels: [
  { id: "title", role: "text", bbox: [40, 20, 200, 400], desc: "海报标题，竖排，自上而下" , text: "旧文字" },
  { id: "person", role: "character", bbox: [210, 30, 500, 480], desc: "人物站立" },
  { id: "prop", role: "object", bbox: [510, 30, 700, 480], desc: "一把伞" },
  { id: "frame", role: "panel", bbox: [710, 30, 1000, 480], desc: "远景分格" },
] };

test("文字、角色、物件与分格映射为 MOSS 角色并保留文字和坐标", () => {
  for (const mode of ["poster", "manga", "illustration", "layout"]) {
    const result = engine.generate({ target: "MOSS", mode, layout, texts: { title: original } });
    const items = JSON.parse(result.layoutPrompt).items;
    assert.deepEqual(items.map((item) => item.label), ["text", "character", "object", "object"]);
    assert.equal(items[0].text, original);
    assert.equal(items[0].caption, `${layout.panels[0].desc} Typography: center-aligned text.`);
    assert.deepEqual(result.layoutDraft.items[0].bbox, [40, 20, 200, 400]);
    assert.deepEqual(items[0].bbox, [-236, -472, 144, -312]);
    assert.doesNotMatch(result.negative, /(?:^|, )文字(?:,|$)/);
  }
});

test("纯文本目标保留实际文字和排版描述", () => {
  for (const mode of ["poster", "manga", "illustration"]) {
    for (const target of ["WAI", "Pony", "Anima", "Krea"]) {
      const request = { mode, target, layout, texts: { title: original } };
      const result = engine.generate(request);
      assert.ok(result.positive.includes(original));
      assert.ok(result.positive.includes("海报标题，竖排，自上而下"));
      assert.ok(engine.exportPrompt(request, "txt").includes(original));
      assert.doesNotMatch(result.negative, /(?:^|, )text(?:,|$)/);
    }
  }
});

test("空文字在所有目标中产生明确提示，MOSS 不编译", () => {
  for (const target of ["MOSS", "WAI", "Pony", "Anima", "Krea"]) {
    const request = { target, mode: "poster", layout, texts: { title: "  \n " } };
    const result = engine.generate(request);
    assert.ok(result.notes.some((note) => note.level === "error" && /文字元素.*实际文字/.test(note.message)));
    assert.match(engine.exportPrompt(request, "txt"), /文字元素.*实际文字/);
    if (target === "MOSS") assert.equal(result.layoutPrompt, "");
  }
});

test("小数坐标精确转换且文字角色别名保留文字", () => {
  for (const role of ["text", "bubble", "caption"]) {
    const panel = { id: "text", role, bbox: [40.5, 20.25, 200.75, 400.5], desc: "竖排", text: original };
    const result = engine.generate({ target: "MOSS", mode: "layout", layout: { ...layout, panels: [panel] } });
    const item = JSON.parse(result.layoutPrompt).items[0];
    assert.equal(item.label, "text");
    assert.equal(item.text, original);
    assert.deepEqual(item.bbox, [-235.75, -471.5, 144.5, -311.25]);
  }
});

test("常用中文字体外观预设可供选择", () => {
  for (const label of ["黑体", "宋体", "楷体", "仿宋体", "隶书", "圆体"]) {
    assert.ok(TEXT_STYLE_PRESETS.some((preset) => preset.label === label && preset.value.includes("Chinese")));
  }
  assert.deepEqual(engine.bootstrap().textStylePresets, TEXT_STYLE_PRESETS);
});

test("文字排版在各目标生成和导出中保留，MOSS 导入可恢复", async () => {
  for (const textAlign of ["left", "center", "right"]) {
    for (const writingMode of ["horizontal", "vertical"]) {
      for (const fontFamily of ["", "Noto Sans CJK SC", '粗体霓虹字，带 "蓝色" 光晕', ...TEXT_STYLE_PRESETS.map((preset) => preset.value)]) {
        const panel = { ...layout.panels[0], textAlign, writingMode, fontFamily };
        const request = { target: "MOSS", mode: "poster", layout: { ...layout, panels: [panel] } };
        const result = engine.generate(request);
        const item = JSON.parse(result.layoutPrompt).items[0];
        assert.deepEqual(Object.keys(item).sort(), ["bbox", "caption", "label", "text"]);
        assert.match(item.caption, new RegExp(`${textAlign}-aligned text`));
        assert.equal(item.caption.includes("vertical writing"), writingMode === "vertical");
        assert.equal(item.caption.includes("font style:"), Boolean(fontFamily));
        assert.equal(result.layoutDraft.items[0].writingMode, writingMode);
        assert.equal(result.layoutDraft.items[0].fontFamily, fontFamily);
        const imported = await importLayout({ text: engine.exportPrompt(request, "moss"), width: 1024, height: 512 }, null, engine);
        const restored = imported.state.layout.panels[0];
        assert.equal(restored.textAlign, textAlign);
        assert.equal(restored.writingMode, writingMode);
        assert.equal(restored.fontFamily, fontFamily);
        assert.equal(restored.desc, panel.desc);
        assert.equal(restored.text, panel.text);
        assert.deepEqual(restored.bbox, panel.bbox);
        for (const target of ["WAI", "Pony", "Anima", "Krea"]) {
          const output = engine.exportPrompt({ ...request, target }, "txt");
          assert.ok(output.includes(`${textAlign}-aligned text`));
          assert.equal(output.includes("vertical writing"), writingMode === "vertical");
          assert.equal(output.includes("font style:"), Boolean(fontFamily));
        }
      }
    }
  }
});

test("旧版字体描述能够恢复并保留原有值", () => {
  assert.deepEqual(extractTypography('标题 Typography: right-aligned text; font family: "Noto Sans CJK SC".'), {
    desc: "标题", textAlign: "right", writingMode: "horizontal", fontFamily: "Noto Sans CJK SC",
  });
});

test("旧文字项目使用居中和默认字体", async () => {
  const result = engine.generate({ target: "MOSS", mode: "poster", layout: { ...layout, panels: [layout.panels[0]] } });
  const imported = await importLayout({ text: result.layoutPrompt, width: 1024, height: 512 }, null, engine);
  assert.equal(imported.state.layout.panels[0].textAlign, "center");
  assert.equal(imported.state.layout.panels[0].writingMode, "horizontal");
  assert.equal(imported.state.layout.panels[0].fontFamily, "");
});

test("漫画生成的文字排版可重新导入", async () => {
  const panel = { ...layout.panels[0], textAlign: "right", writingMode: "vertical", fontFamily: "Noto Sans" };
  const result = engine.generate({ target: "MOSS", mode: "layout", projectMode: "manga", layout: { ...layout, panels: [panel] } });
  const imported = await importLayout({ text: result.layoutPrompt, width: 1024, height: 512 }, null, engine);
  assert.equal(imported.state.layout.panels[0].textAlign, "right");
  assert.equal(imported.state.layout.panels[0].writingMode, "vertical");
  assert.equal(imported.state.layout.panels[0].fontFamily, "Noto Sans");
  assert.deepEqual(imported.state.layout.panels[0].bbox, panel.bbox);
});
