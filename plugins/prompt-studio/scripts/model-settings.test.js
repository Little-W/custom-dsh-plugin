import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { apply } from "../index.js";
import { createModelSettings } from "../lib/model-settings.js";

test("模型设置、调用和图像许可", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prompt-models-"));
  let handler;
  const calls = [];
  let reply = '["blue sky", "cloud"]';
  const llm = {
    listProviders: () => [{ id: "example", name: "Example", apiKey: "secret" }],
    listModels: async () => [{ id: "vision", name: "Vision", inputModalities: ["text", "image"] }, { id: "text", name: "Text", inputModalities: ["text"] }],
    prepareCall: async (config) => ({ config, inputModalities: config.model === "vision" ? ["text", "image"] : ["text"], async *stream(options) { calls.push(options); yield { type: "text-delta", text: reply }; yield { type: "finish", reason: { kind: "stop" } }; } }),
  };
  const services = { llm, agentDefaultModel: { currentSelection: () => ({ provider: "example", model: "text" }) }, attachments: { async saveImage(input) { calls.push(input); return { attachmentId: "img", mediaType: input.mediaType, bytes: input.data.length, width: 1024, height: 512 }; } } };
  apply({ get: (name) => services[name], inject(deps, callback) { if (deps[0] === "webServer") callback({ effect: (fn) => fn(), webServer: { register: (route) => { handler = route.handler; } } }); } }, { projectsDir: path.join(dir, "projects") });
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); fs.rmSync(dir, { recursive: true, force: true }); });
  const root = `http://127.0.0.1:${server.address().port}/prompt-studio/api`;
  const request = async (url, options) => { const res = await fetch(root + url, options); return { status: res.status, body: await res.json() }; };
  const put = (value) => request("/model-config", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(value) });
  assert.deepEqual((await request("/model-config")).body, { reverse: { type: "wd14" }, polish: { type: "default" } });
  const image = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  for (const query of ["?mode=moss", "?adult=true", "?adult=false", "?mode=other", "?adult=yes", "?mode=tag&mode=moss"]) {
    assert.equal((await request(`/image/reverse${query}`, { method: "POST", body: image })).status, 400);
  }
  assert.ok(!JSON.stringify((await request("/models")).body).includes("secret"));
  const config = { reverse: { type: "llm", provider: "example", model: "vision" }, polish: { type: "llm", provider: "example", model: "text" } };
  assert.equal((await put({ ...config, reverse: { ...config.reverse, model: "text" } })).status, 400);
  assert.equal((await put({ ...config, apiKey: "secret" })).status, 400);
  assert.deepEqual((await put(config)).body, config);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "model-settings.json"), "utf8")), config);
  assert.deepEqual(createModelSettings(dir, (name) => services[name]).get(), config);
  assert.deepEqual((await request("/model-config")).body, config);
  assert.equal((await request("/image/reverse", { method: "POST", body: image })).status, 403);
  assert.equal(calls.length, 0);
  assert.equal((await request("/image/reverse", { method: "POST", headers: { "x-prompt-studio-image-consent": "true", "x-prompt-studio-model": encodeURIComponent("example\nwrong") }, body: image })).status, 409);
  const confirmed = { "x-prompt-studio-image-consent": "true", "x-prompt-studio-model": encodeURIComponent("example\nvision") };
  const reversed = await request("/image/reverse", { method: "POST", headers: confirmed, body: image });
  assert.equal(reversed.status, 200);
  assert.deepEqual(reversed.body.tags.map((tag) => tag.en), ["blue sky", "cloud"]);
  assert.equal(calls[0].mediaType, "image/png");
  assert.equal(calls[1].messages[0].content[1].attachment.attachmentId, "img");
  assert.match(calls[1].messages[0].content[0].text, /SFW output only/);
  reply = '```json\n["blue sky", "cloud"]\n```';
  assert.deepEqual((await request("/image/reverse?mode=tag&adult=false", { method: "POST", headers: confirmed, body: image })).body.tags.map((tag) => tag.en), ["blue sky", "cloud"]);
  reply = JSON.stringify({ summary: { caption: "A blue sky, with a cloud." }, items: [{ label: "object", caption: "A white cloud.", bbox: [100, 200, 500, 600] }] });
  const moss = await request("/image/reverse?mode=moss&adult=true", { method: "POST", headers: confirmed, body: image });
  assert.equal(moss.status, 200);
  assert.equal(moss.body.mode, "moss");
  assert.deepEqual([moss.body.width, moss.body.height], [1024, 512]);
  assert.ok(JSON.parse(moss.body.text).items[0].bbox.every((value, index) => Math.abs(value - [-153.6, -409.6, 51.2, 0][index]) < 1e-9));
  assert.equal(JSON.parse(moss.body.text).bbox_coord_space, "abs_centralized");
  const imported = await request("/image/layout-import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: moss.body.text, width: moss.body.width, height: moss.body.height }) });
  assert.equal(imported.status, 200);
  assert.deepEqual([imported.body.state.layout.width, imported.body.state.layout.height], [1024, 512]);
  assert.match(calls.at(-1).messages[0].content[0].text, /clearly adults/);
  assert.match(calls.at(-1).messages[0].content[0].text, /MOSS-Image layout draft/);
  reply = "A blue sky, with a cloud.";
  assert.equal((await request("/image/reverse?mode=moss", { method: "POST", headers: confirmed, body: image })).status, 422);
  assert.equal((await request("/image/reverse?mode=tag&adult=true", { method: "POST", headers: confirmed, body: image })).status, 422);
  reply = "[]";
  assert.equal((await request("/image/reverse?mode=tag", { method: "POST", headers: confirmed, body: image })).status, 422);
  reply = "blue sky, cloud";
  const polished = await request("/prompt/polish", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "sky" }) });
  assert.deepEqual(polished.body, { text: "blue sky, cloud" });
  llm.prepareCall = async (config) => ({ config, inputModalities: [], async *stream() { yield { type: "text-delta", text: "Harness proxy failed: upstream unavailable" }; yield { type: "finish", reason: { kind: "stop" } }; } });
  const proxyFailure = await request("/prompt/polish", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "sky" }) });
  assert.equal(proxyFailure.status, 502);
  assert.match(proxyFailure.body.error, /模型代理请求未成功/);
  llm.prepareCall = async (config) => ({ config, inputModalities: [], async *stream() { yield { type: "finish", reason: { kind: "error", failure: { status: 429, code: "RATE_LIMIT", message: "secret" } } }; } });
  const rateLimit = await request("/prompt/polish", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "sky" }) });
  assert.equal(rateLimit.status, 502);
  assert.match(rateLimit.body.error, /HTTP 429，RATE_LIMIT/);
  assert.doesNotMatch(rateLimit.body.error, /secret/);
  llm.prepareCall = async (config) => ({ config, inputModalities: [], async *stream() { throw new Error("must not stream"); } });
  assert.equal((await request("/image/reverse", { method: "POST", headers: confirmed, body: image })).status, 400);
  llm.listProviders = () => { throw new Error("secret provider credential"); };
  const failure = await request("/models");
  assert.equal(failure.status, 500);
  assert.ok(!JSON.stringify(failure.body).includes("secret"));
});
