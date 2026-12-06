import fs from "node:fs";
import path from "node:path";
import { isManga, mangaRegistry, compileManga } from "./manga-layout.js";
import { textTypography, typographyDescription, TEXT_STYLE_PRESETS } from "./text-typography.js";
import { sceneMode, sceneCaption, sceneGuide, sceneSummary } from "./scene-panels.js";

const QUALITY = {
  WAI: "masterpiece, best quality, amazing quality",
  Pony: "score_9, score_8_up, score_7_up, source_anime",
  Anima: "masterpiece, best quality, very aesthetic, absurdres",
};

const NEGATIVE = {
  WAI: "extra hands, multiple hands, mutated hands, malformed hands, deformed hands, worst quality, low quality, normal quality, lowres, jpeg artifacts, blurry, bad anatomy, bad hands, missing fingers, extra fingers, extra digits, fewer digits, fused fingers, deformed, disfigured, malformed limbs, extra limbs, missing limbs, long neck, watermark, signature, username, artist name, text, logo, cropped, out of frame, border",
  Pony: "score_4, score_5, score_6, worst quality, low quality, lowres, bad anatomy, bad hands, missing fingers, extra digits, watermark, signature, text, username, artist name, jpeg artifacts, ugly, blurry, deformed",
  Anima: "worst quality, low quality, bad anatomy, bad hands, extra fingers, watermark, text, blurry, jpeg artifacts",
  MOSS: "最差画质，低画质，普通画质，低分辨率，压缩噪点，模糊，错误的人体结构，畸形的手，多余的手指，缺失的手指，融合的手指，多出的肢体，缺失的肢体，长脖子，水印，签名，用户名，画师名，文字，标志，被裁切，出框，边框",
};

const NEGATIVE_SIMPLE = {
  WAI: "worst quality, low quality, bad anatomy, bad hands, extra fingers, watermark, text",
  Pony: "score_4, score_5, score_6, worst quality, low quality, bad anatomy, bad hands, extra digits, watermark, text",
  Anima: "worst quality, low quality, bad anatomy, bad hands, extra fingers, watermark",
  MOSS: "最差画质，低画质，错误的人体结构，畸形的手，多余的手指，水印，文字",
};

const NSFW_NEGATIVE = {
  WAI: "nude, naked, topless, nipples, areola, pussy, sex",
  Pony: "nude, naked, topless, nipples, areola, pussy, sex",
  Anima: "nude, naked, topless, nipples, areola, pussy, sex",
  MOSS: "裸体，裸露，上半身裸露，乳头，乳晕，小穴，性交",
};

const ROLE_LABEL = {
  panel: "object",
  object: "object",
  character: "character",
  bubble: "text",
  text: "text",
  caption: "text",
};

const TARGET_KEYS = ["MOSS", "WAI", "Pony", "Anima", "Krea"];

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function unique(values) {
  const seen = new Set();
  const output = [];
  for (const value of values) {
    const key = String(value).toLowerCase();
    if (!value || seen.has(key)) continue;
    seen.add(key);
    output.push(value);
  }
  return output;
}

function weightTag(tag) {
  const name = String(tag?.en || tag?.tag || "").trim();
  if (!name) return "";
  const weight = Number(tag?.weight ?? 1);
  if (!Number.isFinite(weight) || Math.abs(weight - 1) < 0.01) return name;
  return `(${name}:${weight.toFixed(1)})`;
}

function targetKey(target) {
  const key = String(target || "MOSS").trim();
  return TARGET_KEYS.includes(key) ? key : "MOSS";
}

function compileLayout(draft) {
  const width = Number(draft.width);
  const height = Number(draft.height);
  if (!Number.isInteger(width) || width <= 0 || width % 16 !== 0) {
    throw new Error("画布宽度必须是 16 的正整数倍。");
  }
  if (!Number.isInteger(height) || height <= 0 || height % 16 !== 0) {
    throw new Error("画布高度必须是 16 的正整数倍。");
  }
  if (draft.bbox_coord_space !== "abs" || draft.bbox_format !== "xyxy") {
    throw new Error("布局草稿必须使用 abs 与 xyxy 坐标。");
  }
  if (!draft.summary || !String(draft.summary.caption || "").trim()) {
    throw new Error("布局缺少整页描述。");
  }
  if (!Array.isArray(draft.items) || draft.items.length === 0) {
    throw new Error("布局至少需要一个元素。");
  }
  const items = draft.items.map((item, index) => {
    const label = item.label;
    if (!["character", "object", "text"].includes(label)) {
      throw new Error(`第 ${index + 1} 个元素的类型无效。`);
    }
    const box = item.bbox;
    if (!Array.isArray(box) || box.length !== 4 || box.some((value) => !Number.isFinite(Number(value)))) {
      throw new Error(`第 ${index + 1} 个元素的 bbox 无效。`);
    }
    const [x1, y1, x2, y2] = box.map(Number);
    if (!(0 <= x1 && x1 < x2 && x2 <= width && 0 <= y1 && y1 < y2 && y2 <= height)) {
      throw new Error(`第 ${index + 1} 个元素的 bbox 越界或面积非正。`);
    }
    if (!String(item.caption || "").trim()) {
      throw new Error(`第 ${index + 1} 个元素缺少描述。`);
    }
    if (label === "text" && !String(item.text || "").trim()) {
      throw new Error(`第 ${index + 1} 个文字元素缺少实际文字。`);
    }
    const compiled = {
      label,
      caption: sceneCaption(String(item.caption).trim(), item.sceneMode),
      bbox: [
        y1 - height / 2,
        x1 - width / 2,
        y2 - height / 2,
        x2 - width / 2,
      ],
    };
    if (label === "text" || (typeof item.text === "string" && item.text.trim())) compiled.text = String(item.text);
    if (Array.isArray(item.tags) && item.tags.length) compiled.tags = item.tags.map(String);
    if (Array.isArray(item.palette) && item.palette.length) compiled.palette = item.palette.map(String);
    return compiled;
  });
  const summary = { caption: [String(draft.summary.caption).trim(), sceneGuide(draft.items)].filter(Boolean).join(" ") };
  if (draft.summary.canvas) summary.canvas = draft.summary.canvas;
  if (Array.isArray(draft.summary.meta) && draft.summary.meta.length) {
    summary.meta = draft.summary.meta.map(String);
  }
  if (Array.isArray(draft.summary.palette) && draft.summary.palette.length) {
    summary.palette = draft.summary.palette.map(String);
  }
  return JSON.stringify({
    summary,
    items,
    bbox_coord_space: "abs_centralized",
    bbox_format: "yxyx",
  });
}

export function createEngine(dataDir) {
  const tagPayload = readJson(path.join(dataDir, "tags.json"));
  const tags = tagPayload.rows.map((row) => ({
    zh: row[0],
    en: row[1],
    cat: row[2],
    sub: row[3],
    nsfw: Boolean(row[4]),
    app: row[5] || null,
  }));
  const tagByEn = new Map(tags.map((tag) => [tag.en, tag]));
  const styles = readJson(path.join(dataDir, "styles.json"));
  const mossPresetsPath = path.join(dataDir, "moss-presets.json");
  const mossPresets = fs.existsSync(mossPresetsPath) ? readJson(mossPresetsPath) : [];
  const mossStyles = new Map(mossPresets.map((item) => [item.tag, item.prompt]));
  function mossStylePrefix(style) {
    const value = String(style || "");
    const prompt = mossStyles.get(value) || (value.startsWith("moss-custom:") ? value.slice("moss-custom:".length) : "");
    if (!prompt) return "";
    if (prompt.length > 10000 || /<\|(?:style|\/style)\|>/i.test(prompt)) throw new Error("MOSS 画风内容无效。");
    return `<|style|> ${prompt.trim()} <|/style|>`;
  }
  const characters = readJson(path.join(dataDir, "chars.json"));
  const layouts = readJson(path.join(dataDir, "layouts.json"));
  const guide = readJson(path.join(dataDir, "guide.json"));
  const characterTags = tags.filter((tag) => tag.cat === "角色" && tag.en);
  const characterByKey = new Map(characterTags.map((tag) => [tag.en.toLowerCase(), tag]));
  const characterByName = new Map();
  for (const tag of characterTags) {
    const name = String(tag.zh || "").trim().toLowerCase();
    if (!name) continue;
    const matches = characterByName.get(name) || new Map();
    matches.set(tag.en.toLowerCase(), tag);
    characterByName.set(name, matches);
  }

  function exactCharacter(value) {
    const key = String(value || "").trim().toLowerCase();
    const byKey = characterByKey.get(key);
    if (byKey) return byKey;
    const byName = characterByName.get(key);
    return byName?.size === 1 ? byName.values().next().value : null;
  }

  function hasEnglishToken(text, token) {
    const lower = text.toLowerCase();
    const needle = token.toLowerCase();
    let index = lower.indexOf(needle);
    while (index !== -1) {
      const before = lower[index - 1] || "";
      const after = lower[index + needle.length] || "";
      if (!/[a-z0-9_]/i.test(before) && !/[a-z0-9_]/i.test(after)) return true;
      index = lower.indexOf(needle, index + 1);
    }
    return false;
  }

  function mentionedCharacters(text) {
    const found = new Map();
    const lower = text.toLowerCase();
    for (const tag of characterTags) {
      if (hasEnglishToken(text, tag.en)) found.set(tag.en.toLowerCase(), tag);
    }
    const spans = [];
    const names = [...characterByName.entries()].filter(([name]) => /[\u3400-\u9fff]/u.test(name)
      ? (name.length >= 3 && lower.includes(name)) || (name.length >= 2 && lower.trim() === name)
      : name.length >= 3 && hasEnglishToken(text, name));
    names.sort((a, b) => b[0].length - a[0].length);
    for (const [name, matches] of names) {
      let index = lower.indexOf(name);
      while (index !== -1) {
        const end = index + name.length;
        if (!spans.some(([start, stop]) => index < stop && end > start)) {
          spans.push([index, end]);
          for (const tag of matches.values()) found.set(tag.en.toLowerCase(), tag);
        }
        index = lower.indexOf(name, index + 1);
      }
    }
    return [...found.values()];
  }

  function naturalCharacterName(tag) {
    const words = (value) => value.replaceAll("_", " ").replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
    const match = tag.en.match(/^(.+)_\(([^()]*)\)$/);
    if (tag.en.toLowerCase() === "violet_evergarden") return "Violet Evergarden from Violet Evergarden";
    return match ? `${words(match[1])} from ${words(match[2])}` : words(tag.en);
  }

  function score(tag, query) {
    if (!query) return 1;
    const en = tag.en.toLowerCase();
    const zh = tag.zh.toLowerCase();
    const sub = tag.sub.toLowerCase();
    if (en === query || zh === query) return 120;
    if (en.startsWith(query) || zh.startsWith(query)) return 100;
    if (en.includes(query) || zh.includes(query)) return 70;
    if (sub.includes(query)) return 40;
    if (tag.cat.toLowerCase().includes(query)) return 20;
    return 0;
  }

  function searchTags(input = {}) {
    const query = String(input.q || "").trim().toLowerCase();
    const category = String(input.cat || "").trim();
    const allowNsfw = Boolean(input.nsfw);
    const limit = Math.max(1, Math.min(200, Number(input.limit) || 60));
    const matched = [];
    for (const tag of tags) {
      if (!allowNsfw && tag.nsfw) continue;
      if (category && tag.cat !== category) continue;
      const value = score(tag, query);
      if (value <= 0) continue;
      matched.push({ tag, value });
    }
    matched.sort((a, b) => b.value - a.value || a.tag.en.length - b.tag.en.length);
    return {
      total: matched.length,
      items: matched.slice(0, limit).map(({ tag }) => ({
        zh: tag.zh,
        en: tag.en,
        cat: tag.cat,
        sub: tag.sub,
        nsfw: tag.nsfw,
      })),
    };
  }

  function characterAppTags(character) {
    const app = character?.app || {};
    const explicit = [
      ...(app.hair_en || []),
      ...(app.eyes_en || []),
      ...(app.outfit_en || []),
    ].map(String);
    if (explicit.length) return unique(explicit);
    const text = ["hair", "eyes", "outfit", "body", "chest"]
      .map((key) => app[key])
      .filter(Boolean)
      .join("，");
    if (!text) return [];
    const candidates = tags
      .filter((tag) => tag.cat !== "角色" && tag.zh && tag.zh.length >= 2 && text.includes(tag.zh))
      .sort((a, b) => b.zh.length - a.zh.length);
    const picked = [];
    const used = new Array(text.length).fill(false);
    for (const tag of candidates) {
      let cursor = text.indexOf(tag.zh);
      while (cursor >= 0) {
        const free = used.slice(cursor, cursor + tag.zh.length).every((value) => !value);
        if (free) {
          for (let i = cursor; i < cursor + tag.zh.length; i += 1) used[i] = true;
          picked.push(tag.en);
          break;
        }
        cursor = text.indexOf(tag.zh, cursor + 1);
      }
      if (picked.length >= 14) break;
    }
    return unique(picked);
  }

  function normalizeCharacters(input = [], target) {
    return (Array.isArray(input) ? input : []).slice(0, 4).map((raw) => {
      const suppliedKey = String(raw.en || raw.tag || "").trim();
      const identity = exactCharacter(suppliedKey || raw.name || raw.zh);
      const key = suppliedKey || identity?.en || "";
      const known = key ? characters[key] : null;
      const name = String(raw.name || raw.zh || known?.zh || key || "").trim();
      const app = raw.app || known || {};
      const extra = Array.isArray(raw.tags) ? raw.tags : [];
      return {
        en: key,
        name,
        app,
        tags: unique([
          ...extra.map(weightTag),
          ...(target === "MOSS" ? [] : characterAppTags({ app })),
        ]),
        desc: String(raw.desc || "").trim(),
      };
    }).filter((character) => character.en || character.name || character.tags.length);
  }

  function buildCaption(req, normalized) {
    const style = String(req.style || "anime style").trim();
    const scene = String(req.scene || "").trim();
    const globalTags = unique((req.tags || []).map(weightTag).filter(Boolean));
    const parts = [];
    const names = normalized.map((character) => {
      const identity = targetKey(req.target) === "MOSS" && exactCharacter(character.en || character.name);
      return identity ? `${naturalCharacterName(identity)}, ${identity.en}` : character.name || character.en;
    }).filter(Boolean);
    if (names.length) {
      parts.push(`Characters: ${names.join("; ")}.`);
    }
    for (const character of normalized) {
      const detail = character.desc || character.tags.slice(0, 18).join(", ");
      if (detail) parts.push(`${character.name || character.en}: ${detail}.`);
    }
    if (globalTags.length) parts.push(`Scene and details: ${globalTags.join(", ")}.`);
    if (scene) parts.push(scene.endsWith(".") ? scene : `${scene}.`);
    const layout = req.mode !== "caption" ? resolveLayout(req) : null;
    if (targetKey(req.target) === "Krea" && Array.isArray(layout?.panels)) {
      for (const panel of layout.panels) {
        if (typeof panel.desc === "string" && panel.desc.trim()) parts.push(sceneCaption(panel.desc.trim(), sceneMode(panel), panel.bbox));
        const text = req.texts?.[panel.id] ?? panel.text;
        if (typeof text === "string" && text.trim()) parts.push(text);
        if (ROLE_LABEL[panel.role] === "text") parts.push(typographyDescription(panel));
      }
      parts.push(sceneGuide(layout.panels));
    }
    for (const snippet of Array.isArray(req.promptSnippets) ? req.promptSnippets : []) {
      if (typeof snippet === "string" && snippet.trim()) parts.push(snippet.trim());
    }
    if (targetKey(req.target) !== "MOSS" || !mossStylePrefix(style)) {
      const visibleStyle = mossStyles.get(style) || (style.startsWith("moss-custom:") ? style.slice("moss-custom:".length) : style);
      parts.push(`Rendered as ${visibleStyle}.`);
    }
    return parts.join(" ");
  }

  function buildTagString(target, req, normalized) {
    const quality = QUALITY[target] || QUALITY.WAI;
    const words = [quality];
    const count = normalized.length || 1;
    if (count > 1) words.push(`(${count}girls:1.45)`);
    for (const character of normalized) {
      if (character.en) words.push(`(${character.en})`);
      words.push(...character.tags);
    }
    words.push(...(req.tags || []).map(weightTag).filter(Boolean));
    words.push(...(Array.isArray(req.promptSnippets) ? req.promptSnippets.filter((item) => typeof item === "string" && item.trim()).map((item) => item.trim()) : []));
    if (typeof req.scene === "string" && req.scene.trim()) words.push(req.scene.trim());
    const layout = req.mode !== "caption" ? resolveLayout(req) : null;
    if (Array.isArray(layout?.panels)) {
      for (const panel of layout.panels) {
        if (typeof panel.desc === "string" && panel.desc.trim()) words.push(sceneCaption(panel.desc.trim(), sceneMode(panel), panel.bbox));
        const text = req.texts?.[panel.id] ?? panel.text;
        if (typeof text === "string" && text.trim()) words.push(text);
        if (ROLE_LABEL[panel.role] === "text") words.push(typographyDescription(panel));
      }
      words.push(sceneGuide(layout.panels));
    }
    if (req.style) {
      const value = String(req.style);
      words.push(mossStyles.get(value) || (value.startsWith("moss-custom:") ? value.slice("moss-custom:".length) : value));
    }
    if (count === 1 && words.some((word) => /chibi|q版/i.test(word))) words.push("solo");
    return unique(words).join(", ");
  }

  function buildNegative(target, req, positive, count) {
    const level = String(req.negative || "full").toLowerCase();
    if (["off", "none", "0", "false"].includes(level)) return "";
    const source = ["simple", "lite", "short"].includes(level)
      ? NEGATIVE_SIMPLE[target]
      : NEGATIVE[target];
    const lower = positive.toLowerCase();
    const dropped = new Set();
    const layout = req.mode !== "caption" ? resolveLayout(req) : null;
    if (layout?.panels?.some((panel) => ROLE_LABEL[panel.role] === "text" && String(req.texts?.[panel.id] ?? panel.text ?? "").trim())) {
      dropped.add("text");
      dropped.add("文字");
    }
    if (/uncensored|no mosaic|no censorship|无码|无修正/.test(lower)) {
      ["censored", "mosaic censoring", "bar censor", "马赛克", "打码", "遮挡"].forEach((word) => dropped.add(word));
    }
    if (/nude|naked|topless|nipples|areola|pussy|裸体|裸露|乳头/.test(lower)) {
      ["nude", "naked", "topless", "nipples", "areola", "pussy", "sex", "裸体", "裸露", "乳头", "乳晕", "小穴", "性交"].forEach((word) => dropped.add(word));
    }
    if (/monochrome|greyscale|grayscale|单色|灰度/.test(lower)) {
      ["colorful", "color", "saturated", "oversaturated", "彩色", "鲜艳", "单色", "灰度"].forEach((word) => dropped.add(word));
    }
    const pieces = String(source || "")
      .split(/[,，]/)
      .map((word) => word.trim())
      .filter((word) => word && !dropped.has(word));
    if (!req.nsfw) {
      pieces.push(...String(NSFW_NEGATIVE[target] || "").split(/[,，]/).map((word) => word.trim()).filter(Boolean));
    }
    if ((count || 1) === 1) {
      pieces.push("2girls", "multiple_girls", ...(layout?.panels?.some((panel) => panel.sceneMode === "separate") ? [] : ["split_screen"]), "character_sheet", "duplicate", "multiple views");
    }
    return unique(pieces).join(", ");
  }

  function resolveLayout(req) {
    if (req.layout && Array.isArray(req.layout.panels)) return req.layout;
    const id = String(req.layoutId || "").trim();
    if (!id) return null;
    return layouts.find((layout) => layout.id === id) || null;
  }

  function buildLayoutDraft(layout, req, normalized, caption) {
    const width = Number(layout.width);
    const height = Number(layout.height);
    const texts = req.texts || {};
    const scene = String(req.scene || "").trim();
    const panelHints = Array.isArray(req.panelHints) ? req.panelHints : [];
    const manga = targetKey(req.target) === "MOSS" && isManga(req, layout);
    const extraContent = normalized.length || (Array.isArray(req.tags) && req.tags.length) || (Array.isArray(req.promptSnippets) && req.promptSnippets.length);
    const items = [];
    for (const [index, entry] of layout.panels.entries()) {
      const role = entry.role || "panel";
      const semantics = sceneMode(entry);
      const label = ROLE_LABEL[role] || "object";
      const hint = String(panelHints[index] || "").trim();
      const base = hint || String(entry.desc || "").trim();
      let itemCaption = base;
      let characterIdentity = null;
      let identityPrefix = "";
      if (label === "character" && !(manga && entry.sourcePanel && entry.sourceSlot)) {
        const identified = mentionedCharacters(base);
        const matching = normalized.filter((character) => {
          const identity = exactCharacter(character.en || character.name);
          if (identity) {
            if (identified.length) return identified.some((tag) => tag.en.toLowerCase() === identity.en.toLowerCase());
            const name = String(character.name || identity.zh || "");
            return name && (/[\u3400-\u9fff]/u.test(name) ? base.includes(name) : hasEnglishToken(base, name));
          }
          if (identified.length) return false;
          const name = character.name || character.en;
          if (characterByName.has(String(name).toLowerCase())) return false;
          return name && (/[\u3400-\u9fff]/u.test(name) ? name.length >= 3 && base.includes(name) : hasEnglishToken(base, name));
        });
        const identity = identified.length === 1 ? identified[0] : identified.length === 0 && matching.length === 1 ? exactCharacter(matching[0].en || matching[0].name) : null;
        if (identity) {
          characterIdentity = identity.en;
          const natural = naturalCharacterName(identity);
          identityPrefix = `${natural}, ${identity.en}`;
          const additions = [];
          if (!base.toLowerCase().includes(natural.toLowerCase())) additions.push(natural);
          if (!hasEnglishToken(base, identity.en)) additions.push(identity.en);
          if (additions.length) itemCaption = `${additions.join(", ")}. ${base}`;
        }
        if (matching.length === 1 && identified.length <= 1) {
          const character = matching[0];
          const detail = character.desc || character.tags.slice(0, 18).join(", ");
          if (detail) itemCaption = `${itemCaption} ${character.name || character.en}: ${detail}.`;
        }
      }
      if (!manga && label === "object" && scene && index === 0 && !semantics) {
        itemCaption = `${base} ${scene}`.trim();
      }
      const item = {
        label,
        caption: itemCaption || base || "画面元素。",
        bbox: entry.bbox.map(Number),
      };
      if (identityPrefix) item.identityPrefix = identityPrefix;
      if (semantics) item.sceneMode = semantics;
      if (label === "text") {
        item.text = String(texts[entry.id] ?? entry.text ?? "");
        Object.assign(item, textTypography(entry));
        item.caption = `${item.caption} ${typographyDescription(entry)}`;
      } else if (typeof entry.text === "string" && entry.text.trim()) {
        item.text = entry.text;
      }
      const itemTags = Array.isArray(entry.tags) ? entry.tags : [];
      if (itemTags.length || characterIdentity) item.tags = unique([...itemTags, ...(characterIdentity ? [characterIdentity] : [])]);
      if (Array.isArray(entry.palette)) item.palette = entry.palette;
      items.push(item);
    }
    const summary = {
      canvas: layout.canvas || "single",
      caption: manga ? (extraContent ? caption : scene || "A full-color Japanese 2D comic page, clean lineart and soft cel shading.") : [
        caption,
        layout.readingOrder ? `Reading order: ${layout.readingOrder}.` : "",
        "Keep the canvas size and every bounding box; do not draw panel borders, numbers or coordinates into the image.",
      ].filter(Boolean).join(" "),
    };
    if (manga && !extraContent && req.style && req.style !== "anime style" && !mossStylePrefix(req.style)) summary.caption += ` Visual style: ${req.style}.`;
    if (Array.isArray(layout.palette)) summary.palette = layout.palette.map(String);
    if (Array.isArray(layout.meta)) summary.meta = layout.meta.map(String);
    return {
      width,
      height,
      bbox_coord_space: "abs",
      bbox_format: "xyxy",
      summary,
      items,
    };
  }

  function lint(draft, req) {
    const notes = [];
    const width = Number(draft.width);
    const height = Number(draft.height);
    if (width % 16 || height % 16) notes.push({ level: "error", message: "画布宽高必须是 16 的倍数。" });
    if (!draft.items.length) notes.push({ level: "error", message: "布局至少需要一个元素。" });
    for (const [index, item] of draft.items.entries()) {
      const [x1, y1, x2, y2] = item.bbox;
      if (!(0 <= x1 && x1 < x2 && x2 <= width && 0 <= y1 && y1 < y2 && y2 <= height)) {
        notes.push({ level: "error", message: `第 ${index + 1} 个元素的 bbox 越界。` });
      }
      if (item.label === "text" && !String(item.text || "").trim()) {
        notes.push({ level: "error", message: `第 ${index + 1} 个文字元素还没有填写实际文字。` });
      }
      if (item.label === "character") {
        const ratio = ((x1 + x2) / 2) / width;
        if (ratio > 0.42 && ratio < 0.58) {
          notes.push({ level: "warn", message: `第 ${index + 1} 个角色位于中线附近，建议向左或向右偏移。` });
        }
      }
    }
    if (draft.items.filter((item) => item.label === "character").length > 4) {
      notes.push({ level: "warn", message: "角色数量超过四个，画面容易失焦。" });
    }
    if (!req.nsfw && draft.items.some((item) => /nude|naked|裸体|裸露/i.test(item.caption))) {
      notes.push({ level: "warn", message: "未开启成人内容，但描述中出现裸露词。" });
    }
    const separate = draft.items.map((item, index) => ({ item, index })).filter(({ item }) => item.sceneMode === "separate");
    for (let i = 0; i < separate.length; i++) for (let j = i + 1; j < separate.length; j++) {
      const a = separate[i].item.bbox, b = separate[j].item.bbox;
      if (a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]) notes.push({ level: "warn", message: `独立场景区域 ${separate[i].index + 1} 和 ${separate[j].index + 1} 重叠，请检查背景边界。` });
    }
    return notes;
  }

  function generate(req = {}) {
    const target = targetKey(req.target);
    const stylePrefix = target === "MOSS" ? mossStylePrefix(req.style) : "";
    const normalized = normalizeCharacters(req.characters, target);
    const baseCaption = buildCaption(req, normalized);
    const layout = resolveLayout(req);
    const mode = layout && req.mode !== "caption" ? "layout" : "caption";
    const caption = target === "MOSS" && mode === "layout" ? [baseCaption, sceneGuide(layout.panels)].filter(Boolean).join(" ") : baseCaption;
    const positive = target === "MOSS"
      ? [stylePrefix, caption].filter(Boolean).join("\n")
      : target === "Krea"
        ? caption
        : buildTagString(target, req, normalized);
    const characterRegions = mode === "layout" ? layout.panels.filter((panel) => panel.role === "character").length : 0;
    const negative = target === "Krea" ? "" : buildNegative(target, req, `${positive} ${caption}`, Math.max(normalized.length, characterRegions, 1));
    const result = {
      target,
      mode,
      positive,
      negative,
      caption,
      width: layout?.width || Number(req.width) || 1024,
      height: layout?.height || Number(req.height) || 1536,
      layoutId: layout?.id || "",
      layoutName: layout?.name || "",
      layoutDraft: null,
      layoutPrompt: "",
      stylePrefix,
      notes: [],
      characters: normalized.map((character) => ({ en: character.en, name: character.name })),
    };
    if (mode === "layout") {
      const draft = buildLayoutDraft(layout, req, normalized, baseCaption);
      result.notes = lint(draft, req);
      if (target === "MOSS") {
        if (sceneGuide(draft.items)) {
          result.caption = [baseCaption, sceneSummary("", draft.items), sceneGuide(draft.items)].filter(Boolean).join(" ");
          result.positive = [stylePrefix, result.caption].filter(Boolean).join("\n");
        }
        result.layoutDraft = draft;
        const blocking = result.notes.some((note) => note.level === "error");
      if (!blocking) {
        if (isManga(req, layout)) {
          const registry = mangaRegistry(layout, draft);
          result.layoutPrompt = compileManga(registry.layout, { summary: { ...draft.summary, caption: [draft.summary.caption, sceneGuide(draft.items)].filter(Boolean).join(" ") }, items: registry.entries });
        } else result.layoutPrompt = compileLayout(draft);
      }
      }
    }
    return result;
  }

  function exportResult(result, format = "txt") {
    if (!result || typeof result !== "object" || typeof result.positive !== "string" || typeof result.negative !== "string" || !Array.isArray(result.notes)) throw new Error("没有可导出的提示词结果。");
    const kind = String(format || "txt").toLowerCase();
    const layoutText = [result.stylePrefix || "", result.layoutPrompt || ""].filter(Boolean).join("\n");
    if (kind === "json") {
      return JSON.stringify({
        target: result.target,
        width: result.width,
        height: result.height,
        positive: result.positive,
        negative: result.negative,
        layout: result.layoutDraft,
        compiledLayout: result.layoutPrompt,
        stylePrefix: result.stylePrefix || "",
        mossPrompt: layoutText,
        characters: result.characters,
        notes: result.notes,
      }, null, 2);
    }
    if (kind === "moss") {
      if (!result.layoutPrompt) throw new Error("当前结果没有可导出的 MOSS 布局。");
      return layoutText;
    }
    if (kind === "markdown") {
      const lines = [
        `# ${result.layoutName || "提示词"}`,
        "",
        `- 目标模型：${result.target}`,
        `- 画幅：${result.width} × ${result.height}`,
        `- 模式：${result.mode === "layout" ? "布局" : "描述"}`,
        "",
        "## 正向提示词",
        "",
        "```",
        result.positive,
        "```",
      ];
      if (result.layoutPrompt) {
        lines.push("", "## MOSS 布局", "", result.stylePrefix ? "```text" : "```json", layoutText, "```");
      }
      if (result.negative) {
        lines.push("", "## 负向提示词", "", "```", result.negative, "```");
      }
      if (result.notes.length) {
        lines.push("", "## 检查结果", "");
        for (const note of result.notes) lines.push(`- ${note.level === "error" ? "错误" : "提示"}：${note.message}`);
      }
      return lines.join("\n");
    }
    const lines = [result.positive];
    if (result.layoutPrompt) lines.push("", "MOSS Layout:", layoutText);
    if (result.negative) lines.push("", "Negative prompt:", result.negative);
    const errors = result.notes.filter((note) => note.level === "error");
    if (errors.length) lines.push("", "检查错误:", ...errors.map((note) => note.message));
    return lines.join("\n");
  }

  function exportPrompt(req = {}, format = "txt") {
    return exportResult(generate(req), format);
  }

  function bootstrap() {
    const categories = [...new Set(tags.map((tag) => tag.cat).filter(Boolean))];
    return {
      styles: [...styles, ...mossPresets],
      textStylePresets: TEXT_STYLE_PRESETS,
      characters,
      layouts,
      guide,
      categories,
      counts: {
        tags: tags.length,
        characters: Object.keys(characters).length,
        layouts: layouts.length,
        styles: styles.length + mossPresets.length,
      },
    };
  }

  return { searchTags, generate, exportPrompt, exportResult, bootstrap, compileLayout, tags, layouts };
}
