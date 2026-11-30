import { test } from "node:test";
import assert from "node:assert/strict";
import { apply } from "../index.js";

test("标签工具按公开的检索词和分类筛选", async () => {
  const tools = new Map();
  apply({ inject(deps, callback) {
    if (deps[0] === "tools") callback({ effect: (fn) => fn(), tools: { register: (tool) => tools.set(tool.name, tool) } });
  } }, {});
  const tool = tools.get("prompt_studio");
  const result = await tool.execute({ action: "search_tags", query: "阿罗娜", category: "角色" });
  assert.ok(result.items.some((item) => item.en === "arona_(blue_archive)"));
  assert.ok(result.items.every((item) => item.cat === "角色" && (item.zh.includes("阿罗娜") || item.en.includes("阿罗娜"))));
  const missing = await tool.execute({ action: "search_tags", query: "不存在的标签abc", category: "角色" });
  assert.equal(missing.total, 0);
});
