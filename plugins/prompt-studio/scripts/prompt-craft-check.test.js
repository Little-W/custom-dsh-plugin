import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkPromptCraft } from "../lib/prompt-craft-check.js";

const draft = { width: 1024, height: 1024, bbox_coord_space: "abs", bbox_format: "xyxy", summary: { caption: "test" }, items: [{ label: "text", bbox: [0, 0, 10, 10], text: "原文" }] };

function setup(t, code, name = "skill") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "prompt-check-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const base = path.join(root, name);
  fs.mkdirSync(path.join(base, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(base, "scripts", "lint.py"), code);
  return { root, base, skills: { get: async (key) => { assert.equal(key, "prompt-craft"); return { resourceBase: { kind: "directory", path: base } }; } } };
}

test("将草稿传给检查程序并把 FAIL 和 WARN 作为提醒", async (t) => {
  const { skills } = setup(t, `import sys, json\nd = json.load(open(sys.argv[1], encoding='utf8'))\nassert d['items'][0]['text'] == '原文'\nassert d['bbox_format'] == 'xyxy'\nprint('[FAIL] 版权文字')\nprint('[WARN] 画面文字')\nprint('结论：不通过（1 项 FAIL）')\nsys.exit(1)\n`);
  const result = await checkPromptCraft(skills, draft);
  assert.equal(result.available, true);
  assert.deepEqual(result.notes.map((n) => n.level), ["warn", "warn"]);
  assert.match(result.notes[0].message, /版权文字/);
  assert.equal(draft.items[0].text, "原文");
});

test("通过和缺失资源分别返回明确结果", async (t) => {
  const { skills, base } = setup(t, "print('结论：通过（0 项 FAIL）')\n");
  assert.deepEqual(await checkPromptCraft(skills, draft), { available: true, notes: [] });
  fs.unlinkSync(path.join(base, "scripts", "lint.py"));
  assert.equal((await checkPromptCraft(skills, draft)).available, false);
  for (const missing of [{ get: async () => ({}) }, { get: async () => ({ resourceBase: { kind: "url", url: "https://example.com" } }) }, { get: async () => { throw Error(); } }]) {
    const result = await checkPromptCraft(missing, draft);
    assert.equal(result.available, false);
    assert.match(result.notes[0].message, /不可用/);
  }
});

test("失败、无效输出和无效坐标不会被当作通过", async (t) => {
  const { skills, base } = setup(t, "import sys\nsys.exit(2)\n");
  assert.equal((await checkPromptCraft(skills, draft)).available, false);
  fs.writeFileSync(path.join(base, "scripts", "lint.py"), "print('ok')\n");
  assert.equal((await checkPromptCraft(skills, draft)).available, false);
  assert.equal((await checkPromptCraft(skills, { ...draft, bbox_format: "yxyx" })).available, false);
});

test("包含 shell 元字符的路径按普通路径处理且检查结果有界", async (t) => {
  const { skills, root } = setup(t, `for i in range(100): print('[WARN] ' + 'a'*1000)\nprint('结论：通过（0 项 FAIL）')\n`, "skill;touch INJECTED");
  const result = await checkPromptCraft(skills, draft);
  assert.equal(result.available, true);
  assert.equal(result.notes.length, 41);
  assert.ok(result.notes.every((n) => n.message.length < 550));
  assert.equal(fs.existsSync(path.join(root, "INJECTED")), false);
});

test("超时后返回不可用并清理临时文件", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "prompt-timeout-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const marker = path.join(root, "input-path");
  const { skills } = setup(t, `import sys, time\nopen(${JSON.stringify(marker)}, 'w').write(sys.argv[1])\ntime.sleep(10)\n`);
  const result = await checkPromptCraft(skills, draft);
  assert.equal(result.available, false);
  assert.match(result.notes[0].message, /超时/);
  const input = fs.readFileSync(marker, "utf8");
  assert.equal(fs.existsSync(input), false);
  assert.equal(fs.existsSync(path.dirname(input)), false);
});
