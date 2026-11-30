import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../client.js", import.meta.url), "utf8");
const helper = source.slice(source.indexOf("    function panelPreviewContent"), source.indexOf("    const PROJECT_EXAMPLE_LAYOUTS"));
const preview = vm.runInNewContext(`${helper}\npanelPreviewContent`);

test("actual canvas text remains visible regardless of content switch", () => {
  const character = { role: "character", desc: "人物描述" };
  const text = { role: "text", text: "台词", desc: "文字描述" };
  assert.equal(preview(character, false), null);
  assert.equal(preview(text, false).text, "台词");
  assert.equal(preview(character, true), null);
  assert.equal(preview(text, true).text, "台词");
  assert.equal(preview(text, true).wrap, false);
  assert.equal(preview({ role: "object", desc: "" }, true), null);
});

test("descriptions use a separate selected-region preview", () => {
  assert.match(source, /contentPreview && selected\?\.desc \? h\("div", \{ className: "ps-canvas-description"/);
  assert.match(source, /font-size:13px;line-height:1\.5;text-align:left/);
});

test("image comparison uses the live canvas and removes the analysis preview", () => {
  assert.match(source, /comparisonEnabled && comparisonUrl \? h\("image"/);
  assert.match(source, /preserveAspectRatio: "none", pointerEvents: "none"/);
  assert.match(source, /"图片结果对照"/);
  assert.match(source, /"导入生成结果"/);
  assert.doesNotMatch(source, /"预览项目布局"/);
});
