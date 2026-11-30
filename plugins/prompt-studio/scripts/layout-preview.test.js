import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createLayoutPreview } from "../lib/layout-preview.js";

const image = execFileSync("python3", ["-c", "import io,sys; from PIL import Image; b=io.BytesIO(); Image.new('RGB',(40,20),'white').save(b,format='PNG'); sys.stdout.buffer.write(b.getvalue())"]);
const draft = () => ({ width: 64, height: 32, bbox_coord_space: "abs", bbox_format: "xyxy", summary: { caption: "test" }, items: [
  { label: "character", caption: "person", bbox: [3, 2, 30, 30] },
  { label: "object", caption: "background", bbox: [0, 0, 64, 32] },
] });

test("预览生成 PNG 与经过网格调整和排序的独立草稿", async () => {
  const original = draft();
  const copy = structuredClone(original);
  const result = await createLayoutPreview(original, image);
  assert.deepEqual(original, copy);
  assert.deepEqual(result.draft.items.map((item) => item.label), ["object", "character"]);
  assert.deepEqual(result.draft.items[1].bbox, [0, 0, 32, 32]);
  assert.deepEqual(Buffer.from(result.imageBase64, "base64").subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  assert.ok(result.warnings.length);
});

test("拒绝无效草稿、图片及越界坐标", async () => {
  const bad = draft(); bad.items[0].bbox[2] = 65;
  await assert.rejects(createLayoutPreview(bad, image), /坐标/);
  await assert.rejects(createLayoutPreview({ ...draft(), bbox_coord_space: "abs_centralized" }, image), /坐标/);
  await assert.rejects(createLayoutPreview(draft(), Buffer.from("not an image")), /生成 Layout 预览失败/);
  await assert.rejects(createLayoutPreview(draft(), Buffer.alloc(0)), /参考图片/);
});
