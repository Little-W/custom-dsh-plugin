import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { existsSync, readFileSync } from "node:fs";
import { parseImageMetadata, MAX_IMAGE_BYTES, MAX_METADATA_BYTES } from "../lib/image-metadata.js";

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
function chunk(type, data) {
  const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
  return Buffer.concat([length, Buffer.from(type), data, Buffer.alloc(4)]);
}
const header = Buffer.alloc(13); header.writeUInt32BE(10); header.writeUInt32BE(20, 4);
function png(...chunks) { return Buffer.concat([signature, chunk("IHDR", header), ...chunks, chunk("IEND", Buffer.alloc(0))]); }
const graph = { 1: { class_type: "KSampler", inputs: { positive: ["2", 0], negative: ["3", 0], seed: 42, steps: 20 } }, 2: { class_type: "CLIPTextEncode", inputs: { text: ["4", 0] } }, 3: { class_type: "CLIPTextEncode", inputs: { text: "bad" } }, 4: { class_type: "PrimitiveString", inputs: { value: "好" } }, 5: { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "model.safetensors" } } };
const json = Buffer.from(JSON.stringify(graph));
for (const text of [
  chunk("tEXt", Buffer.concat([Buffer.from("prompt\0"), json])),
  chunk("zTXt", Buffer.concat([Buffer.from("prompt\0\0"), deflateSync(json)])),
  chunk("iTXt", Buffer.concat([Buffer.from("prompt\0\0\0\0\0"), json])),
  chunk("iTXt", Buffer.concat([Buffer.from("prompt\0\x01\0\0\0"), deflateSync(json)])),
]) {
  const result = parseImageMetadata(png(text));
  assert.equal(result.positive[0].text, "好");
  assert.equal(result.negative[0].text, "bad");
  assert.equal(result.models[0].name, "model.safetensors");
  assert.equal(result.samplers[0].seed, 42);
  assert.deepEqual([result.width, result.height], [10, 20]);
}
const workflow = { nodes: [{ id: 7, type: "UNETLoader", widgets_values: ["model.gguf"] }, { id: 8, type: "CLIPTextEncode", widgets_values: ["workflow text"] }, { id: 9, type: "KSampler", inputs: [{ name: "positive", link: 1 }] }], links: [[1, 8, 0, 9, 0, "CONDITIONING"]] };
const workflowResult = parseImageMetadata(png(chunk("tEXt", Buffer.from(`workflow\0${JSON.stringify(workflow)}`))));
assert.equal(workflowResult.models[0].name, "model.gguf");
assert.equal(workflowResult.positive[0].text, "workflow text");
const numericGraph = { 1: { class_type: "KSampler", inputs: { positive: [2, 0] } }, 2: { class_type: "CLIPTextEncode", inputs: { text: "numeric link" } } };
assert.equal(parseImageMetadata(png(chunk("tEXt", Buffer.from(`prompt\0${JSON.stringify(numericGraph)}`)))).positive[0].text, "numeric link");
const bigSeed = '{"1":{"class_type":"KSampler","inputs":{"seed":18446744073709551615,"steps":25}}}';
const preciseSeed = parseImageMetadata(png(chunk("tEXt", Buffer.from(`prompt\0${bigSeed}`))));
assert.equal(preciseSeed.structured.samplers[0].seed, "18446744073709551615");
const structuredGraph = {
  1: { class_type: "LoraLoader", inputs: { lora_name: "one.safetensors", strength_model: 0, strength_clip: -0.5 } },
  2: { class_type: "Lora Loader (LoraManager)", inputs: { loras: { __value__: [{ name: "on", active: true, strength: "0.25", clipStrength: "-0.2" }, { name: "off", active: false, strength: 2 }, { name: "unknown", strength: 1 }] } } },
  3: { class_type: "EmptyLatentImage", inputs: { width: ["4", 0], height: ["4", 1] } },
  4: { class_type: "ResolutionPreset", inputs: { resolution_json: '{"width":512,"height":768}' } },
  5: { class_type: "KSampler", inputs: { latent_image: ["3", 0], seed: 0, steps: 20 } },
  6: { class_type: "VAEEncode", inputs: { pixels: ["5", 0] } },
  7: { class_type: "KSampler", inputs: { latent_image: ["6", 0], denoise: 0.4 } },
  8: { class_type: "KSampler", inputs: { positive: ["9", 0] } },
  9: { class_type: "CLIPTextEncode", inputs: { text: "@style_one,@style two" } },
  10: { class_type: "ImageScaleBy", inputs: { scale_by: ["11", 0] } },
  11: { class_type: "PrimitiveFloat", inputs: { value: 0.4 } },
};
const structured = parseImageMetadata(png(chunk("tEXt", Buffer.from(`prompt\0${JSON.stringify(structuredGraph)}`)))).structured;
assert.deepEqual(structured.loras.map(({ name, modelStrength, clipStrength }) => ({ name, modelStrength, clipStrength })), [{ name: "one.safetensors", modelStrength: 0, clipStrength: -0.5 }, { name: "on", modelStrength: 0.25, clipStrength: -0.2 }]);
assert.deepEqual(structured.samplers.map(item => item.stage), ["base", "secondary", undefined]);
assert.deepEqual([structured.dimensions[0].width, structured.dimensions[0].height], [512, 768]);
assert.equal(structured.upscalers[0].scale_by, 0.4);
assert.deepEqual(structured.styleTerms.map(item => item.text), ["@style_one", "@style two"]);
assert.deepEqual(workflowResult.structured.loras, []);
const realImage = new URL("../../ref/f93e42d2bea7c7652f1252e0ca012091227002703.png", import.meta.url);
if (existsSync(realImage)) {
  const actual = parseImageMetadata(readFileSync(realImage));
  const data = actual.structured;
  assert.deepEqual([actual.width, actual.height], [1552, 2192]);
  assert.equal(data.models[0].name, "moss\\moss_image_base_bf16.safetensors");
  assert.equal(data.textEncoders[0].name, "qwen3.5_9b_bf16.safetensors");
  assert.equal(data.vaes[0].name, "flux2-vae.safetensors");
  assert.equal(data.loras.length, 6);
  assert.deepEqual(data.loras.map(item => item.name), ["moss_context_detaile_tweaker_20261018_rank2", "moss_anima_pure_text_slider_rank16", "mossE794BBE9A38ENaiE585.rwWB", "mossNai5E585B6E4B889.Ng66", "114514v2", "67"]);
  assert.deepEqual(data.loras.map(item => item.modelStrength), [0.6, 0.4, 0.2, 0.2, 0.9, 0.2]);
  assert.ok(data.loras.every(item => item.clipStrength === item.modelStrength));
  assert.deepEqual(data.samplers.map(item => [item.stage, item.seed, item.steps, item.cfg, item.sampler_name, item.scheduler, item.denoise]), [["base", 400024176452023, 50, 3.5, "euler", "sgm_uniform", 1], ["secondary", 788663885685845, 25, 3.5, "euler", "simple", 0.4]]);
  assert.deepEqual([data.dimensions[0].width, data.dimensions[0].height], [976, 1376]);
  assert.equal(data.upscalers.find(item => item.classType === "UpscaleModelLoader").model_name, "4xUltrasharp_4xUltrasharpV10.pt");
  assert.equal(data.upscalers.find(item => item.classType === "ImageScaleBy").scale_by, 0.4);
  assert.equal(data.colorMatches[0].method, "mkl");
  assert.equal(data.colorMatches[0].strength, 0.7);
  assert.deepEqual(data.styleTerms.map(item => item.text), ["@painterly cine", "@softglow_anime"]);
  assert.equal(data.acceleration[0].attention, "sageattn");
  assert.equal(data.flowShift[0].shift, 5);
  const workflowOnly = parseImageMetadata(png(chunk("tEXt", Buffer.from(`workflow\0${JSON.stringify(actual.workflow)}`)))).structured;
  assert.deepEqual(workflowOnly.loras.map(item => item.name), data.loras.map(item => item.name));
  assert.deepEqual(workflowOnly.samplers.map(item => [item.seed, item.steps]), [[400024176452023, 50], [788663885685845, 25]]);
}
assert.throws(() => parseImageMetadata(png()), /未找到 ComfyUI 的 prompt 或 workflow 元数据/);
assert.throws(() => parseImageMetadata(png(chunk("tEXt", Buffer.from("Comment\0unrelated")))), /未找到 ComfyUI 的 prompt 或 workflow 元数据/);
assert.throws(() => parseImageMetadata(Buffer.from("bad")));
assert.throws(() => parseImageMetadata(png().subarray(0, 20)));
assert.throws(() => parseImageMetadata(Buffer.alloc(MAX_IMAGE_BYTES + 1)));
assert.throws(() => parseImageMetadata(png(chunk("tEXt", Buffer.alloc(MAX_METADATA_BYTES + 1)))));
assert.throws(() => parseImageMetadata(png(chunk("zTXt", Buffer.concat([Buffer.from("prompt\0\0"), deflateSync(Buffer.alloc(MAX_METADATA_BYTES + 1))])))));
assert.throws(() => parseImageMetadata(png(chunk("tEXt", Buffer.from("prompt\0{")))));
const sourceImage = new URL("../../Moss_00048_/night-market-source-1224x816.png", import.meta.url);
if (existsSync(sourceImage)) assert.throws(() => parseImageMetadata(readFileSync(sourceImage)), /未找到 ComfyUI 的 prompt 或 workflow 元数据/);
const sampleImage = new URL("../../gen/lacrimosa/lacrimosa_scenes3_p3_night_market_00001_.png", import.meta.url);
if (existsSync(sampleImage)) {
  const sample = parseImageMetadata(readFileSync(sampleImage));
  assert.deepEqual([sample.width, sample.height], [1280, 1920]);
  assert.ok(sample.positive.some(item => item.text.includes("night market")));
  assert.ok(sample.negative.length && sample.models.some(item => item.name === "anima_baseV10.safetensors"));
  assert.ok(sample.samplers.some(item => item.seed === 920501));
}
if (process.argv[2]) {
  const result = parseImageMetadata(readFileSync(process.argv[2]));
  assert.ok(result.prompt && result.workflow);
  console.log(JSON.stringify({ width: result.width, height: result.height, models: result.models, positive: result.positive, negative: result.negative, samplers: result.samplers }, null, 2));
}
console.log("image metadata tests passed");
