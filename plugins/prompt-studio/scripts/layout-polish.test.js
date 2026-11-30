import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { apply } from "../index.js";

test("布局模型整理保留几何、角色和文字并检查模型结果", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "layout-polish-"));
  let handler, response, calls = [];
  const llm = {
    listProviders: () => [{ id: "provider", name: "Provider" }],
    listModels: async () => [{ id: "model", name: "Model" }],
    prepareCall: async (config) => ({ config, async *stream(options) {
      calls.push(options);
      if (response instanceof Error) throw response;
      yield { type: "text-delta", text: response };
      yield { type: "finish", reason: { kind: "stop" } };
    } }),
  };
  const skillRoot = path.join(dir, "skill");
  fs.mkdirSync(path.join(skillRoot, "references"), { recursive: true });
  fs.writeFileSync(path.join(skillRoot, "references", "moss-pages.md"), "MOSS 分格页测试参考");
  const skills = { get: async (name) => name === "prompt-craft" ? { content: "prompt-craft test skill", resourceBase: { kind: "directory", path: skillRoot } } : undefined };
  apply({ get: (name) => name === "llm" ? llm : name === "skills" ? skills : name === "agentDefaultModel" ? { currentSelection: () => ({ provider: "provider", model: "model" }) } : undefined, inject(deps, cb) { if (deps[0] === "webServer") cb({ effect: (fn) => fn(), webServer: { register: (r) => { handler = r.handler; } } }); } }, { projectsDir: path.join(dir, "projects") });
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); fs.rmSync(dir, { recursive: true, force: true }); });
  const root = `http://127.0.0.1:${server.address().port}/prompt-studio/api`;
  const api = async (route, method = "GET", body) => { const r = await fetch(root + route, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) }); return { status: r.status, body: await r.json() }; };
  const state = { target: "MOSS", mode: "layout", scene: "A scene", layout: { width: 1024, height: 1024, panels: [
    { id: "person", role: "character", bbox: [0, 0, 512, 512], desc: "Character Alice, alice_tag，红色围巾", tags: ["alice_tag"] },
    { id: "speech", role: "text", bbox: [512, 0, 1024, 512], desc: "Speech bubble", text: "原文台词", textAlign: "right", fontFamily: "黑体" },
  ] } };
  const created = await api("/projects", "POST", { name: "test", state });
  assert.equal(created.status, 201);
  const panels = created.body.state.layout.panels;
  assert.ok(panels.every((p) => p.id));
  assert.deepEqual((await api(`/projects/${created.body.id}`)).body.state.layout.panels.map((p) => p.id), panels.map((p) => p.id));
  const request = { ...created.body.state, texts: { speech: "  竖排标题\n原文台词  " } };
  response = JSON.stringify({ summary: "Page summary", panels: panels.map((p) => ({ id: p.id, caption: "Refined description" })) });
  const good = await api("/generate-llm", "POST", request);
  assert.equal(good.status, 200);
  const compiled = JSON.parse(good.body.layoutPrompt);
  assert.deepEqual(compiled.items[0].bbox, [-512, -512, 0, 0]);
  assert.equal(compiled.items[0].caption, "Refined description");
  assert.deepEqual(compiled.items[0].tags, ["alice_tag"]);
  assert.equal(compiled.items[1].text, "  竖排标题\n原文台词  ");
  assert.match(compiled.items[1].caption, /Typography: right-aligned text; font style: "黑体"/);
  assert.deepEqual(compiled.items[1].bbox, [-512, 0, 0, 512]);
  assert.ok(calls[0].messages[0].content[0].text.includes(JSON.stringify(request.texts.speech)));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].messages[0].content.map((x) => x.type), ["text"]);
  assert.match(calls[0].messages[0].content[0].text, /MOSS 分格页/);
  assert.match(calls[0].messages[0].content[0].text, /"bbox":\[0,0,512,512\]/);
  assert.match(calls[0].messages[0].content[0].text, /summary 必须主动综合画布各区域描述/);
  assert.match(calls[0].messages[0].content[0].text, /不得编造缺失的具体细节/);
  assert.match(calls[0].messages[0].content[0].text, /"userScene":"A scene"/);
  const noScene = await api("/generate-llm", "POST", { ...request, scene: "" });
  assert.equal(noScene.status, 200);
  assert.match(calls.at(-1).messages[0].content[0].text, /"userScene":""/);
  assert.match(calls.at(-1).messages[0].content[0].text, /Character Alice/);
  assert.equal(JSON.parse(noScene.body.layoutPrompt).summary.caption, "Page summary");
  const exported = await api("/export", "POST", { format: "moss", result: good.body });
  assert.equal(exported.body.text, good.body.layoutPrompt);
  const styleId = "moss-preset:逆光幻彩清透赛璐璐风";
  const styled = await api("/generate-llm", "POST", { ...request, style: styleId });
  assert.equal(styled.status, 200);
  assert.match(styled.body.stylePrefix, /^<\|style\|>/);
  assert.ok(styled.body.positive.startsWith(styled.body.stylePrefix));
  assert.deepEqual(JSON.parse(styled.body.layoutPrompt).items[0].tags, ["alice_tag"]);
  const styledExport = await api("/export", "POST", { format: "moss", result: styled.body });
  assert.equal(styledExport.body.text, `${styled.body.stylePrefix}\n${styled.body.layoutPrompt}`);
  assert.ok(calls.at(-1).messages[0].content[0].text.includes(styled.body.stylePrefix));
  const wai = await api("/generate-llm", "POST", { ...request, target: "WAI" });
  assert.equal(wai.status, 200);
  assert.match(wai.body.positive, /Refined description/);
  assert.ok(!wai.body.positive.includes("红色围巾"));
  assert.ok(wai.body.positive.includes(request.texts.speech));
  assert.equal((wai.body.positive.match(/Typography:/g) || []).length, 1);
  const waiExport = await api("/export", "POST", { format: "txt", result: wai.body });
  assert.match(waiExport.body.text, /Refined description/);
  response = JSON.stringify({ summary: "Page summary 页面描述", panels: panels.map((p) => ({ id: p.id, caption: "Refined description" })) });
  assert.equal((await api("/generate-llm", "POST", request)).status, 422);
  response = JSON.stringify({ summary: "Page summary", panels: panels.map((p) => ({ id: p.id, caption: "Refined description 画面" })) });
  assert.equal((await api("/generate-llm", "POST", request)).status, 422);
  skills.get = async () => ({ content: "" });
  assert.equal((await api("/generate-llm", "POST", request)).status, 503);
  skills.get = async () => ({ content: "prompt-craft test skill", resourceBase: { kind: "directory", path: skillRoot } });
  for (const invalid of ["bad", JSON.stringify({ summary: "x", panels: [] }), JSON.stringify({ summary: "x", panels: panels.map((p) => ({ id: p.id, caption: "x", bbox: [0, 0, 1, 1] })) }), JSON.stringify({ summary: "x", panels: panels.map(() => ({ id: panels[0].id, caption: "x" })) })]) {
    response = invalid;
    assert.equal((await api("/generate-llm", "POST", request)).status, 422);
  }
  response = new Error("secret network failure");
  const failed = await api("/generate-llm", "POST", request);
  assert.equal(failed.status, 502);
  assert.ok(!JSON.stringify(failed.body).includes("secret"));
});
