import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../client.js", import.meta.url), "utf8");
const helpers = source.slice(source.indexOf("    const CANVAS_PRESETS"), source.indexOf("    const draft ="));
let states, cursor, effects;
const context = {
  useState(initial) { const i = cursor++; if (!(i in states)) states[i] = initial; return [states[i], (value) => { states[i] = value; }]; },
  useRef(initial) { const i = cursor++; if (!(i in states)) states[i] = { current: initial }; return states[i]; },
  useEffect(callback) { effects.push(callback); },
  h(type, props, ...children) { return { type, props: props || {}, children }; },
};
const { CANVAS_PRESETS, normalizeCanvasDimension, lockedCanvasSize, canvasRatio, CanvasSizeControls } = vm.runInNewContext(`${helpers}\n({ CANVAS_PRESETS, normalizeCanvasDimension, lockedCanvasSize, canvasRatio, CanvasSizeControls })`, context);
let layout = { id: "test", width: 1024, height: 1536 };
function render(onResize) { cursor = 0; effects = []; return CanvasSizeControls({ layout, onResize }); }

test("dimensions normalize on commit within supported bounds", () => {
  for (const [value, expected] of [["", 1024], ["abc", 1024], ["0", 16], ["-20", 16], ["1000", 1008], ["999999", 16384], ["Infinity", 1024]]) {
    assert.equal(normalizeCanvasDimension(value, 1024), expected);
  }
});

test("typing permits empty and partial values until blur or Enter", () => {
  states = []; const calls = []; let tree = render((...args) => calls.push(args));
  let input = tree.children[0].children[1];
  input.props.onChange({ target: { value: "" } });
  tree = render((...args) => calls.push(args)); input = tree.children[0].children[1];
  assert.equal(input.props.value, ""); assert.equal(calls.length, 0);
  input.props.onChange({ target: { value: "1000" } });
  tree = render((...args) => calls.push(args)); input = tree.children[0].children[1];
  assert.equal(input.props.value, "1000"); assert.equal(calls.length, 0);
  input.props.onBlur({ target: { value: "1000" } });
  assert.deepEqual(calls, [[992, 1488, "2:3"]]);
  let blurred = false, prevented = false;
  input.props.onKeyDown({ key: "Enter", preventDefault() { prevented = true; }, currentTarget: { blur() { blurred = true; } } });
  assert.ok(blurred && prevented);
});

test("presets use exact ratios and valid stable dimensions", () => {
  states = []; const calls = []; const tree = render((...args) => calls.push(args));
  const buttons = tree.children[3].children[0];
  assert.equal(buttons.length, 7);
  for (let i = 0; i < CANVAS_PRESETS.length; i++) {
    const [label, width, height] = CANVAS_PRESETS[i];
    const [x, y] = label.split(":").map(Number);
    assert.equal(width * y, height * x);
    assert.ok(width > 0 && height > 0 && width <= 16384 && height <= 16384 && width % 16 === 0 && height % 16 === 0);
    buttons[i].props.onClick();
    assert.deepEqual(calls.at(-1), [width, height, label]);
  }
});

test("ratio mode infers existing dimensions and preserves explicit free mode", () => {
  assert.equal(canvasRatio({ width: 1024, height: 1024 }), "1:1");
  assert.equal(canvasRatio({ width: 1008, height: 1024 }), "free");
  assert.equal(canvasRatio({ width: 1024, height: 1024, canvasRatio: "free" }), "free");
  states = []; layout = { id: "test", width: 1024, height: 1024 }; const calls = [];
  const tree = render((...args) => calls.push(args));
  tree.children[3].children[1].props.onClick();
  assert.deepEqual(calls, [[1024, 1024, "free"]]);
  layout = { id: "test", width: 1024, height: 1536 };
});

test("locked sizes round the edited edge to the nearest feasible ratio size", () => {
  for (const [ratio, edge, value, expected] of [
    ["16:9", "width", 1000, [1024, 576]], ["16:9", "height", 1000, [1792, 1008]],
    ["9:16", "width", 1, [144, 256]], ["16:9", "height", 999999, [16384, 9216]],
  ]) assert.deepEqual(Array.from(lockedCanvasSize(value, 1024, edge, ratio)), expected);
});

test("free mode changes only the edited dimension", () => {
  states = []; layout = { id: "test", width: 1024, height: 1024, canvasRatio: "free" }; const calls = [];
  const tree = render((...args) => calls.push(args));
  tree.children[0].children[1].props.onBlur({ target: { value: "1000" } });
  assert.deepEqual(calls, [[1008, 1024, "free"]]);
  layout = { id: "test", width: 1024, height: 1536 };
});

test("panel updates do not replace an in-progress dimension", () => {
  states = []; layout = { id: "test", width: 1024, height: 1536 };
  let tree = render(() => {}); effects.forEach((effect) => effect());
  let input = tree.children[0].children[1];
  input.props.onFocus(); input.props.onChange({ target: { value: "100" } });
  layout = { ...layout, panels: [{ id: "panel" }] };
  tree = render(() => {}); effects.forEach((effect) => effect());
  tree = render(() => {}); input = tree.children[0].children[1];
  assert.equal(input.props.value, "100");
  layout = { id: "test", width: 1024, height: 1536 };
});
