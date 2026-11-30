import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

const aronaSource = JSON.parse(fs.readFileSync(new URL("../data/arona-example.json", import.meta.url), "utf8"));

function aronaExample() {
  const { layout: source, prompt } = aronaSource;
  const { width, height } = source.canvas;
  const panels = prompt.items.map((item, index) => {
    const panel = source.panels[item.panel - 1];
    const [y1, x1, y2, x2] = panel.slots[item.slot];
    return {
      id: `arona-${index + 1}`, role: item.label,
      bbox: [x1 + width / 2, y1 + height / 2, x2 + width / 2, y2 + height / 2],
      desc: panel.slotNotes[item.slot], sourcePanel: item.panel, sourceSlot: item.slot,
      ...(item.text !== undefined ? { text: item.text } : {}),
      ...(item.tags !== undefined ? { tags: structuredClone(item.tags) } : {}),
      ...(item.palette !== undefined ? { palette: structuredClone(item.palette) } : {}),
    };
  });
  return {
    mode: "manga", layout: {
      id: `manga-${source.id}`, name: source.label, mode: "manga", width, height,
      canvas: prompt.summary.canvas, readingOrder: source.readingOrder, usage: source.usage,
      palette: structuredClone(prompt.summary.palette), sourcePanels: structuredClone(source.panels), panels,
    },
    selectedId: panels[0].id, selectedTags: [], characters: [], target: "MOSS",
    style: "anime style", scene: "彩色漫画页面，浪花、街景与小店构成背景，阿罗娜跨越背景格。", density: "normal", negative: "full", nsfw: false,
  };
}

export class ProjectError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function defaultProjectsDir() {
  const root = [process.env.DSH_PROFILE_DIR, process.env.XDG_DATA_HOME].find((value) => value && path.isAbsolute(value)) || path.join(os.homedir(), ".local", "share");
  return path.join(root, "prompt-studio", "projects");
}

export function createProjectStore(directory, layouts) {
  const examples = [
    ["example-arona", "阿罗娜·浪潮跨格前景", "manga-arona_wave_cutout", "彩色漫画页面，浪花、街景与小店构成背景，阿罗娜跨越背景格。"],
    ["example-toki", "飞鸟马时·披风跨格", "manga-toki_furcloak_cutout", "彩色冬日漫画页面，左侧连续分镜，右侧是跨格的披风人物。"],
    ["example-chibi-beach", "Q版角色·海边", "illustration-single", "Q版比例，海边，水手服，玫瑰花束，另有两只缩小分身。"],
    ["example-pink-street", "粉发角色·街景", "illustration-single", "街景逆光，粉发粉瞳，单手拈花。"],
    ["example-white-window", "白发角色·窗边", "illustration-single", "室内窗边逆光，白发红瞳，长裙。"],
  ].map(([id, name, layoutId, scene]) => {
    if (id === "example-arona") return { id, name, builtin: true, updatedAt: null, state: aronaExample() };
    const layout = layouts.find((item) => item.id === layoutId);
    if (!layout) throw new Error(`缺少示例版式：${layoutId}`);
    return { id, name, builtin: true, updatedAt: null, state: {
      mode: layout.mode, layout: structuredClone(layout), selectedId: layout.panels[0]?.id || "",
      selectedTags: [], characters: [], target: layout.mode === "illustration" ? "WAI" : "MOSS",
      style: "anime style", scene, density: "normal", negative: "full", nsfw: false,
    } };
  });
  const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const builtIn = (id) => examples.find((item) => item.id === id);
  const fileFor = (id) => {
    if (!idPattern.test(id)) throw new ProjectError(404, "项目不存在。");
    return path.join(directory, `${id}.json`);
  };
  const validate = (input) => {
    if (!input || typeof input !== "object" || Array.isArray(input) || typeof input.name !== "string" || !input.name.trim() || input.name.trim().length > 200 || !input.state || typeof input.state !== "object" || Array.isArray(input.state)) {
      throw new ProjectError(400, "项目名称须为 1 至 200 个字符，state 须为 JSON 对象。");
    }
    return { name: input.name.trim(), state: input.state };
  };
  const get = (id) => {
    const example = builtIn(id);
    if (example) return structuredClone(example);
    try { return JSON.parse(fs.readFileSync(fileFor(id), "utf8")); }
    catch (error) {
      if (error.code === "ENOENT") throw new ProjectError(404, "项目不存在。");
      throw error;
    }
  };
  const write = (project) => {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const target = fileFor(project.id);
    const temp = path.join(directory, `.${project.id}.${randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temp, JSON.stringify(project), { flag: "wx", mode: 0o600 });
      fs.renameSync(temp, target);
    } finally {
      try { fs.unlinkSync(temp); } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    return project;
  };
  return {
    list() {
      let names;
      try { names = fs.readdirSync(directory); }
      catch (error) { if (error.code !== "ENOENT") throw error; names = []; }
      const saved = names.filter((name) => name.endsWith(".json") && idPattern.test(name.slice(0, -5))).map((name) => get(name.slice(0, -5)));
      return [...examples, ...saved].map(({ id, name, builtin, updatedAt }) => ({ id, name, builtin, updatedAt }));
    },
    get,
    create(input) {
      return write({ id: randomUUID(), ...validate(input), builtin: false, updatedAt: new Date().toISOString() });
    },
    update(id, input) {
      if (builtIn(id)) throw new ProjectError(403, "内置示例只读，请另存为新项目。");
      const current = get(id);
      if (input.expectedUpdatedAt !== undefined && input.expectedUpdatedAt !== current.updatedAt) throw new ProjectError(409, "项目已更改，请重新读取后再保存。");
      const nextTime = Math.max(Date.now(), Date.parse(current.updatedAt) + 1 || 0);
      return write({ id, ...validate(input), builtin: false, updatedAt: new Date(nextTime).toISOString() });
    },
    delete(id) {
      if (builtIn(id)) throw new ProjectError(403, "内置示例只读，不能删除。");
      try { fs.unlinkSync(fileFor(id)); }
      catch (error) { if (error.code === "ENOENT") throw new ProjectError(404, "项目不存在。"); throw error; }
    },
  };
}
