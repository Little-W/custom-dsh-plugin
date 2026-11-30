import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { apply } from "../index.js";
import { createCollectionStore } from "../lib/collections.js";

test("集合 HTTP 接口与工具共享数据并保护版本", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prompt-collections-"));
  let handler;
  const tools = new Map();
  apply({ inject(deps, callback) {
    if (deps[0] === "webServer") callback({ effect: (fn) => fn(), webServer: { register: (route) => { handler = route.handler; } } });
    if (deps[0] === "tools") callback({ effect: (fn) => fn(), tools: { register: (tool) => tools.set(tool.name, tool) } });
  } }, { projectsDir: dir });
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); fs.rmSync(dir, { recursive: true, force: true }); });
  const root = `http://127.0.0.1:${server.address().port}/prompt-studio/api/collections`;
  const request = async (suffix = "", method = "GET", body) => {
    const response = await fetch(root + suffix, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() };
  };
  const tool = tools.get("prompt_studio_collection");
  const created = await tool.execute({ action: "create", name: "收藏", entries: ["提示词一", "prompt two"] });
  assert.deepEqual((await request(`/${created.id}`)).body, created);
  assert.equal((await request()).body.collections[0].entryCount, 2);
  assert.equal((await request("", "POST", { name: "收藏", entries: [] })).status, 409);
  const updated = await request(`/${created.id}`, "PUT", { entries: ["新内容"], expectedRevision: created.revision });
  assert.equal(updated.status, 200);
  assert.deepEqual((await tool.execute({ action: "read", id: created.id })).entries, ["新内容"]);
  await assert.rejects(() => tool.execute({ action: "delete", id: created.id, expectedRevision: created.revision }), /重新读取/);
  assert.equal((await request(`/${created.id}`, "DELETE", {})).status, 400);
  assert.equal((await request(`/${created.id}`, "DELETE", { expectedRevision: created.revision })).status, 409);
  assert.deepEqual(createCollectionStore(path.join(dir, "collections")).get(created.id), updated.body);
  assert.equal((await request(`/${created.id}`, "DELETE", { expectedRevision: updated.body.revision })).status, 200);
  assert.equal((await request(`/${created.id}`)).status, 404);
  assert.equal((await request("/example-arona", "DELETE", { expectedRevision: created.revision })).status, 404);
  assert.equal((await request("", "POST", { name: "x", entries: [""] })).status, 400);
  assert.equal((await request("", "POST", { name: "x", entries: [], builtin: true })).status, 400);
  await assert.rejects(() => tool.execute({ action: "list", id: "x" }), /参数无效/);
});

test("并发写入锁、文件链接与过期版本保护", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prompt-collections-store-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createCollectionStore(dir);
  const saved = store.create({ name: "名称", entries: [] });
  fs.mkdirSync(path.join(dir, ".write-lock"));
  assert.throws(() => store.update(saved.id, { name: "其他", expectedRevision: saved.revision }), /正在修改/);
  fs.rmdirSync(path.join(dir, ".write-lock"));
  assert.throws(() => store.update(saved.id, { name: "其他" }), /expectedRevision/);
  assert.throws(() => store.create({ name: "名称", entries: [] }), /已存在/);
  assert.throws(() => store.get("../example-arona"), /不存在/);
  const id = "00000000-0000-4000-8000-000000000000";
  fs.symlinkSync(path.join(dir, `${saved.id}.json`), path.join(dir, `${id}.json`));
  assert.throws(() => store.get(id), /文件无效/);
});
