import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { ProjectError } from "./projects.js";

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const object = (value) => value && typeof value === "object" && !Array.isArray(value);

function validate(input, allowed) {
  if (!object(input) || Object.keys(input).some((key) => !allowed.includes(key))) throw new ProjectError(400, "集合参数无效。");
}

export function createCollectionStore(directory) {
  const fileFor = (id) => {
    if (typeof id !== "string" || !ID.test(id)) throw new ProjectError(404, "集合不存在。");
    return path.join(directory, `${id}.json`);
  };
  const get = (id) => {
    const file = fileFor(id);
    try {
      if (!fs.lstatSync(file).isFile()) throw new ProjectError(400, "集合文件无效。");
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") throw new ProjectError(404, "集合不存在。");
      throw error;
    }
  };
  const list = () => {
    let files;
    try { files = fs.readdirSync(directory); }
    catch (error) { if (error.code !== "ENOENT") throw error; return []; }
    return files.filter((file) => file.endsWith(".json") && ID.test(file.slice(0, -5)))
      .map((file) => get(file.slice(0, -5)))
      .map(({ id, name, revision, updatedAt, entries }) => ({ id, name, revision, updatedAt, entryCount: entries.length }));
  };
  const checkFields = (name, entries) => {
    if (typeof name !== "string" || !name.trim() || name.trim().length > 200) throw new ProjectError(400, "集合名称须为 1 至 200 个字符。");
    if (!Array.isArray(entries) || entries.length > 1000 || entries.some((entry) => typeof entry !== "string" || !entry.trim() || entry.length > 100000)) throw new ProjectError(400, "entries 须为最多 1000 条非空文本，每条不超过 100000 个字符。");
    if (Buffer.byteLength(JSON.stringify(entries), "utf8") > 4 * 1024 * 1024) throw new ProjectError(400, "集合文本总大小不得超过 4 MiB。");
    return { name: name.trim(), entries: [...entries] };
  };
  const locked = (fn) => {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const lock = path.join(directory, ".write-lock");
    try { fs.mkdirSync(lock, { mode: 0o700 }); }
    catch (error) { if (error.code === "EEXIST") throw new ProjectError(409, "集合正在修改，请稍后重试。"); throw error; }
    try { return fn(); } finally { fs.rmdirSync(lock); }
  };
  const write = (value, create) => {
    const target = fileFor(value.id);
    const temp = path.join(directory, `.${randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temp, JSON.stringify(value), { flag: "wx", mode: 0o600 });
      if (create) { fs.linkSync(temp, target); fs.unlinkSync(temp); }
      else fs.renameSync(temp, target);
    } finally {
      try { fs.unlinkSync(temp); } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    return value;
  };
  const unique = (name, id) => {
    if (list().some((item) => item.name === name && item.id !== id)) throw new ProjectError(409, "集合名称已存在。");
  };
  const version = (input, current) => {
    if (typeof input.expectedRevision !== "string" || !ID.test(input.expectedRevision)) throw new ProjectError(400, "须提供读取时返回的 expectedRevision。");
    if (input.expectedRevision !== current.revision) throw new ProjectError(409, "集合已更改，请重新读取。");
  };
  return {
    list, get,
    create(input) {
      validate(input, ["name", "entries"]);
      const fields = checkFields(input.name, input.entries);
      return locked(() => { unique(fields.name); return write({ id: randomUUID(), ...fields, revision: randomUUID(), updatedAt: new Date().toISOString() }, true); });
    },
    update(id, input) {
      validate(input, ["name", "entries", "expectedRevision"]);
      return locked(() => {
        const current = get(id); version(input, current);
        if (input.name === undefined && input.entries === undefined) throw new ProjectError(400, "须提供名称或条目。");
        const fields = checkFields(input.name === undefined ? current.name : input.name, input.entries === undefined ? current.entries : input.entries);
        unique(fields.name, id);
        return write({ id, ...fields, revision: randomUUID(), updatedAt: new Date().toISOString() }, false);
      });
    },
    delete(id, input) {
      validate(input, ["expectedRevision"]);
      return locked(() => { const current = get(id); version(input, current); fs.unlinkSync(fileFor(id)); return { ok: true }; });
    },
  };
}
