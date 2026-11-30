import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../client.js", import.meta.url), "utf8");
const helper = source.slice(source.indexOf("    function panelsInPaintOrder"), source.indexOf("    const PROJECT_EXAMPLE_LAYOUTS"));
const order = vm.runInNewContext(`${helper}\npanelsInPaintOrder`);

test("selected panel paints last without changing stored order or numbering", () => {
  const panels = [{ id: "character" }, { id: "background" }, { id: "object" }];
  const result = order(panels, "character");
  assert.deepEqual(Array.from(result, ({ panel, index }) => [panel.id, index]), [["background", 1], ["object", 2], ["character", 0]]);
  assert.deepEqual(panels.map((panel) => panel.id), ["character", "background", "object"]);
});

test("missing selection keeps original paint order", () => {
  const panels = [{ id: "a" }, { id: "b" }];
  assert.deepEqual(Array.from(order(panels, "missing"), ({ panel }) => panel.id), ["a", "b"]);
});
