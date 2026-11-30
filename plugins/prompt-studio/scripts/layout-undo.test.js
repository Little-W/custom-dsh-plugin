import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../client.js", import.meta.url), "utf8");
const helpers = source.slice(source.indexOf("    function createLayoutHistory"), source.indexOf("    const draft ="));
const { createLayoutHistory, isLayoutUndoKey, isCanvasDeleteKey, isCanvasClipboardKey, copiedPanel } = vm.runInNewContext(`${helpers}\n({ createLayoutHistory, isLayoutUndoKey, isCanvasDeleteKey, isCanvasClipboardKey, copiedPanel })`);

test("layout history retains at least 20 independent snapshots", () => {
  const history = createLayoutHistory();
  const layout = { panels: [{ bbox: [0, 0, 10, 10] }] };
  for (let i = 0; i < 25; i++) {
    layout.panels[0].bbox[0] = i;
    history.push(layout, `panel-${i}`);
  }
  layout.panels[0].bbox[0] = 999;
  for (let i = 24; i >= 0; i--) {
    const entry = history.pop();
    assert.equal(entry.layout.panels[0].bbox[0], i);
    assert.equal(entry.selectedId, `panel-${i}`);
  }
  assert.equal(history.pop(), undefined);
});

test("history is bounded and can be cleared on a project change", () => {
  const history = createLayoutHistory(20);
  for (let i = 0; i < 25; i++) history.push({ value: i }, "");
  for (let i = 24; i >= 5; i--) assert.equal(history.pop().layout.value, i);
  assert.equal(history.pop(), undefined);
  history.push({ value: 1 }, "");
  history.clear();
  assert.equal(history.pop(), undefined);
});

test("keyboard shortcut preserves editing controls and other shortcuts", () => {
  const target = (editable) => ({ closest: () => editable ? {} : null });
  const event = { ctrlKey: true, key: "z", target: target(false) };
  assert.equal(isLayoutUndoKey(event), true);
  assert.equal(isLayoutUndoKey({ ...event, target: target(true) }), false);
  for (const change of [{ shiftKey: true }, { altKey: true }, { metaKey: true }, { isComposing: true }, { defaultPrevented: true }, { ctrlKey: false }, { key: "y" }]) {
    assert.equal(isLayoutUndoKey({ ...event, ...change }), false);
  }
});

test("delete shortcut excludes text editing and modified keys", () => {
  const event = { key: "Delete", target: { closest: () => null } };
  assert.equal(isCanvasDeleteKey(event), true);
  for (const change of [{ key: "Backspace" }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }, { isComposing: true }, { defaultPrevented: true }, { repeat: true }, { target: { closest: () => ({}) } }]) {
    assert.equal(isCanvasDeleteKey({ ...event, ...change }), false);
  }
});

test("clipboard shortcuts do not intercept editable controls or modified keys", () => {
  const event = { ctrlKey: true, key: "c", target: { closest: () => null } };
  assert.equal(isCanvasClipboardKey(event, "c"), true);
  assert.equal(isCanvasClipboardKey({ ...event, key: "V" }, "v"), true);
  for (const change of [{ shiftKey: true }, { altKey: true }, { metaKey: true }, { isComposing: true }, { defaultPrevented: true }, { repeat: true }, { target: { closest: () => ({}) } }]) {
    assert.equal(isCanvasClipboardKey({ ...event, ...change }, "c"), false);
  }
});

test("copied panels retain content and avoid duplicate manga slots", () => {
  const source = { id: "old", role: "text", bbox: [80, 70, 100, 100], text: "原文", tags: ["a"], sourcePanel: 1, sourceSlot: "F" };
  const copy = copiedPanel(source, 100, 100, "new");
  assert.equal(copy.id, "new");
  assert.deepEqual(Array.from(copy.bbox), [80, 70, 100, 100]);
  assert.equal(copy.text, "原文");
  assert.equal(copy.sourcePanel, undefined);
  assert.equal(copy.sourceSlot, undefined);
  copy.tags.push("b");
  assert.deepEqual(source.tags, ["a"]);
  assert.deepEqual(Array.from(copiedPanel({ bbox: [0, 0, 20, 20] }, 100, 100, "x").bbox), [24, 24, 44, 44]);
});
