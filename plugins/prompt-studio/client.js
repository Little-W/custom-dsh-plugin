window.__ModuleLoader__.load({
  id: "@agent-studio/plugin-prompt-studio",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;

    const React = require("react");
    const h = React.createElement;
    const { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } = React;

    const PLUGIN_ID = "prompt-studio";
    const API = "/prompt-studio/api";
    function createLayoutHistory(limit = 100) {
      const entries = [];
      return {
        clear: () => { entries.length = 0; },
        push: (layout, selectedId) => {
          if (!layout) return;
          entries.push({ layout: JSON.parse(JSON.stringify(layout)), selectedId });
          if (entries.length > limit) entries.shift();
        },
        pop: () => entries.pop(),
      };
    }

    function isLayoutUndoKey(event) {
      if (!event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.key.toLowerCase() !== "z" || event.defaultPrevented || event.isComposing) return false;
      const target = event.target;
      return !target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]');
    }
    function isCanvasDeleteKey(event) {
      return event.key === "Delete" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && !event.repeat && !event.defaultPrevented && !event.isComposing && !event.target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]');
    }
    function isCanvasClipboardKey(event, key) {
      return event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && !event.repeat && !event.defaultPrevented && !event.isComposing && event.key.toLowerCase() === key && !event.target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]');
    }
    function copiedPanel(source, width, height, id) {
      const panel = JSON.parse(JSON.stringify(source));
      const [x1, y1, x2, y2] = panel.bbox;
      const w = Math.min(width, x2 - x1), hgt = Math.min(height, y2 - y1);
      const x = Math.max(0, Math.min(width - w, x1 + 24));
      const y = Math.max(0, Math.min(height - hgt, y1 + 24));
      panel.id = id;
      panel.bbox = [x, y, x + w, y + hgt];
      delete panel.sourcePanel;
      delete panel.sourceSlot;
      return panel;
    }
    const CANVAS_PRESETS = [
      ["1:1", 1024, 1024], ["3:2", 1152, 768], ["2:3", 768, 1152],
      ["4:3", 1024, 768], ["3:4", 768, 1024], ["16:9", 1536, 864], ["9:16", 864, 1536],
    ];
    function normalizeCanvasDimension(value, fallback) {
      if (String(value).trim() === "" || !Number.isFinite(Number(value))) return fallback;
      return Math.max(16, Math.min(16384, Math.round(Number(value) / 16) * 16));
    }
    function canvasRatio(layout) {
      if (layout.canvasRatio === "free" || CANVAS_PRESETS.some(([label]) => label === layout.canvasRatio)) return layout.canvasRatio;
      return CANVAS_PRESETS.find(([, w, hgt]) => layout.width * hgt === layout.height * w)?.[0] || "free";
    }
    function lockedCanvasSize(value, fallback, edge, ratio) {
      const [x, y] = ratio.split(":").map(Number);
      const unit = edge === "width" ? x : y;
      const maxScale = Math.floor(16384 / (16 * Math.max(x, y)));
      const raw = String(value).trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : fallback;
      const scale = Math.max(1, Math.min(maxScale, Math.round(raw / (16 * unit))));
      return [16 * x * scale, 16 * y * scale];
    }
    function CanvasSizeControls({ layout, onResize }) {
      const [width, setWidth] = useState(String(layout.width));
      const [height, setHeight] = useState(String(layout.height));
      const editing = useRef(null);
      const ratio = canvasRatio(layout);
      useEffect(() => {
        if (editing.current !== "width") setWidth(String(layout.width));
        if (editing.current !== "height") setHeight(String(layout.height));
      }, [layout.width, layout.height, layout.id]);
      const field = (name, value, setValue) => h("label", null, name === "width" ? "宽" : "高", h("input", {
        type: "number", step: 16, min: 16, max: 16384, value,
        onFocus: () => { editing.current = name; },
        onChange: (event) => setValue(event.target.value),
        onBlur: (event) => {
          editing.current = null;
          const next = normalizeCanvasDimension(event.target.value, layout[name]);
          const [w, hgt] = ratio === "free"
            ? [name === "width" ? next : layout.width, name === "height" ? next : layout.height]
            : lockedCanvasSize(event.target.value, layout[name], name, ratio);
          setWidth(String(w)); setHeight(String(hgt));
          onResize(w, hgt, ratio);
        },
        onKeyDown: (event) => { if (event.key === "Enter" && !event.nativeEvent?.isComposing) { event.preventDefault(); event.currentTarget.blur(); } },
      }));
      return h("span", { className: "ps-size" },
        field("width", width, setWidth), h("span", null, "×"), field("height", height, setHeight),
        h("span", { className: "ps-ratios", role: "group", "aria-label": "画布比例预设" },
          CANVAS_PRESETS.map(([label, w, hgt]) => h("button", {
            type: "button", className: "ps-btn", key: label, title: `${w} × ${hgt}`,
            "aria-pressed": ratio === label,
            onClick: () => { setWidth(String(w)); setHeight(String(hgt)); onResize(w, hgt, label); },
          }, label)),
          h("button", { type: "button", className: "ps-btn", "aria-pressed": ratio === "free", onClick: () => onResize(layout.width, layout.height, "free") }, "自由")));
    }
    const draft = window.__promptStudioSessionDraft || (window.__promptStudioSessionDraft = {
      values: Object.create(null), listeners: new Set(), originalProject: { current: {} }, generationEpoch: { current: 0 }, visible: false,
    });
    function useRetainedState(key, initial) {
      const [value, setValue] = useState(() => {
        if (!Object.hasOwn(draft.values, key)) draft.values[key] = typeof initial === "function" ? initial() : initial;
        return draft.values[key];
      });
      useEffect(() => {
        const listener = (changed, next) => { if (changed === key) setValue(next); };
        draft.listeners.add(listener);
        setValue(draft.values[key]);
        return () => { draft.listeners.delete(listener); };
      }, [key]);
      const update = useCallback((next) => {
        draft.values[key] = typeof next === "function" ? next(draft.values[key]) : next;
        for (const listener of draft.listeners) listener(key, draft.values[key]);
      }, [key]);
      return [value, update];
    }

    const ROLE_LABEL = {
      panel: "分格",
      "panel-separate": "画面分隔",
      "panel-overlap": "重叠背景",
      character: "人物",
      object: "物件",
      bubble: "气泡",
      text: "文字",
      caption: "旁白",
    };

    const ROLE_COLOR = {
      panel: "#5b8cff",
      "panel-separate": "#5b8cff",
      "panel-overlap": "#1eaa8a",
      character: "#ff8a4c",
      object: "#a06bff",
      bubble: "#e0a800",
      text: "#2fbf87",
      caption: "#2fbf87",
    };
    const panelRoleLabel = (panel) => panel.role === "panel" && panel.sceneMode ? ROLE_LABEL[`panel-${panel.sceneMode}`] || ROLE_LABEL.panel : ROLE_LABEL[panel.role] || panel.role;
    function contentBoxType(panel) {
      return panel.role === "object" ? "object" : panel.role === "panel" ? panel.sceneMode || "legacy" : "";
    }
    function contentBoxTypePatch(panel, type) {
      if (!contentBoxType(panel) || !["legacy", "separate", "overlap", "object"].includes(type)) return null;
      return { role: type === "object" ? "object" : "panel", sceneMode: type === "separate" || type === "overlap" ? type : undefined };
    }
    const PREVIEW_COLORS = ["#f291bd", "#f2b788", "#bdb5ff", "#66cdec", "#f5cd6e", "#ff8e85", "#add48a", "#f07e99", "#88b5e8", "#c6a5ed", "#f5ae61", "#e6d38d", "#a9a5ff", "#b99fe9", "#71d9cd", "#acd9b5"];

    const readJson = async (response, label) => {
      const body = await response.text();
      let data;
      try { data = JSON.parse(body); }
      catch {
        if (/^\s*harness proxy failed\b/i.test(body)) throw new Error(`${label}失败：DSH 代理请求未成功（HTTP ${response.status}），请检查连接后重试。`);
        throw new Error(`${label}失败：服务返回了无法识别的数据（HTTP ${response.status}）。`);
      }
      if (!response.ok) throw new Error(data?.error || `${label}失败：HTTP ${response.status}`);
      return data;
    };

    const TARGETS = ["MOSS", "WAI", "Pony", "Anima", "Krea"];
    const textAlignment = (panel) => ["left", "center", "right"].includes(panel.textAlign) ? panel.textAlign : "center";
    const textWritingMode = (panel) => panel.writingMode === "vertical" ? "vertical" : "horizontal";

    function FittedPanelText({ panel, width, height, padding, color, placement, onSelect, wrap = false }) {
      const textRef = useRef(null);
      const availableWidth = Math.max(0.01, width - padding * 2);
      const availableHeight = Math.max(0.01, height - padding * 2);
      const vertical = textWritingMode(panel) === "vertical";
      useLayoutEffect(() => {
        const element = textRef.current;
        if (!element) return;
        const fit = () => {
          const range = document.createRange();
          range.selectNodeContents(element);
          let low = 0, high = (vertical ? availableWidth : availableHeight) / 1.32;
          for (let i = 0; i < 20; i++) {
            const size = (low + high) / 2;
            element.style.fontSize = `${size}px`;
            const box = element.getBoundingClientRect();
            const text = range.getBoundingClientRect();
            if (element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight && text.left >= box.left - 0.05 && text.right <= box.right + 0.05 && text.top >= box.top - 0.05 && text.bottom <= box.bottom + 0.05) low = size;
            else high = size;
          }
          element.style.fontSize = `${low}px`;
        };
        fit();
        document.fonts?.addEventListener?.("loadingdone", fit);
        return () => document.fonts?.removeEventListener?.("loadingdone", fit);
      }, [panel.text, panel.textAlign, panel.writingMode, availableWidth, availableHeight, vertical]);
      return h("foreignObject", {
        x: panel.bbox[0] + padding, y: panel.bbox[1] + padding,
        width: availableWidth, height: availableHeight,
        style: { overflow: "hidden", pointerEvents: placement ? "none" : "auto" },
        onPointerDown: (event) => { if (event.button === 0) { event.stopPropagation(); onSelect(panel.id); } },
      }, h("div", { ref: textRef, xmlns: "http://www.w3.org/1999/xhtml", style: {
        boxSizing: "border-box", width: "100%", height: "100%", overflow: "hidden",
        userSelect: "text", cursor: "text", color, fontSize: 0, lineHeight: 1.32,
        fontFamily: "sans-serif", textAlign: textAlignment(panel), whiteSpace: wrap ? "pre-wrap" : "pre", overflowWrap: wrap ? "anywhere" : "normal",
        ...(vertical ? { writingMode: "vertical-rl", textOrientation: "mixed" } : {}),
      } }, panel.text));
    }
    function panelsInPaintOrder(panels, selectedId) {
      const indexed = panels.map((panel, index) => ({ panel, index }));
      const selected = indexed.find((entry) => entry.panel.id === selectedId);
      return selected ? [...indexed.filter((entry) => entry !== selected), selected] : indexed;
    }
    function panelPreviewContent(panel, enabled) {
      const isText = ["text", "bubble", "caption"].includes(panel.role) && typeof panel.text === "string" && Boolean(panel.text);
      return isText ? { text: panel.text, wrap: false } : null;
    }
    const PROJECT_EXAMPLE_LAYOUTS = new Set(["manga-arona_wave_cutout", "manga-toki_furcloak_cutout"]);

    function validGeneration(value) {
      return value && value.version === 1 && typeof value.request === "string" && typeof value.usedLlm === "boolean" && value.result && typeof value.result.positive === "string" && typeof value.result.negative === "string" && Array.isArray(value.result.notes);
    }

    function projectHistory(state) {
      if (Array.isArray(state.promptHistory)) return state.promptHistory;
      return validGeneration(state.generation) ? [state.generation] : [];
    }

    function importedGeneration(metadata, fallback) {
      const texts = (items) => Array.isArray(items) ? items.map((item) => item?.text).filter((text) => typeof text === "string" && text.length) : [];
      const positive = texts(metadata?.positive);
      const negative = texts(metadata?.negative);
      const layout = positive.find((text) => {
        try { const value = JSON.parse(text.replace(/^\s*<\|style\|>[\s\S]*?<\|\/style\|>\s*/i, "")); return Array.isArray(value.items) && value.bbox_coord_space; } catch { return false; }
      }) || "";
      const result = { positive: positive.join("\n\n"), negative: negative.join("\n\n"), notes: [], layoutPrompt: layout };
      if (!result.positive && !result.negative && !result.layoutPrompt && fallback) result.layoutPrompt = fallback;
      if (!result.positive && !result.negative && !result.layoutPrompt) return null;
      return { version: 1, request: "", usedLlm: false, result, source: "import", createdAt: new Date().toISOString() };
    }

    const ICONS = {
      search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm9 16-4.2-4.2",
      plus: "M12 5v14M5 12h14",
      close: "M6 6l12 12M18 6 6 18",
      play: "M8 5l11 7-11 7V5Z",
      download: "M12 4v11m0 0 4-4m-4 4-4-4M5 19h14",
      copy: "M9 9h9v11H9zM6 15H4V4h11v2",
      check: "M4 12l5 5L20 6",
      user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-8 8a8 8 0 0 1 16 0",
      layout: "M4 4h16v16H4zM4 10h16M10 10v10",
      spark: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z",
      refresh: "M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6",
      chevron: "M9 6l6 6-6 6",
      grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
    };

    function Icon({ name, size = 16 }) {
      return h(
        "svg",
        {
          className: "ps-icon",
          width: size,
          height: size,
          viewBox: "0 0 24 24",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: 1.8,
          strokeLinecap: "round",
          strokeLinejoin: "round",
          "aria-hidden": "true",
        },
        h("path", { d: ICONS[name] || ICONS.grid }),
      );
    }

    function MetadataField({ label, value, multiline = false }) {
      const display = value === undefined || value === null || value === "" ? "未记录" : String(value);
      return h("label", { className: "ps-field ps-metadata-field" }, h("span", null, label), multiline
        ? h("textarea", { readOnly: true, value: display, rows: Math.min(8, Math.max(2, Math.ceil(display.length / 48))) })
        : h("input", { readOnly: true, value: display }));
    }

    function MetadataGroup({ title, children }) {
      return h("section", { className: "ps-metadata-group", "aria-label": title }, h("h4", null, title), children);
    }

    const metadataNames = {
      summary: "画面概述", caption: "描述", canvas: "画布类型", palette: "配色", items: "画面元素", label: "类型", text: "画面文字", bbox: "区域坐标", tags: "标签", bbox_coord_space: "坐标空间", bbox_format: "坐标格式", width: "宽度", height: "高度",
    };
    function promptFields(value) {
      const fields = [], stack = [{ value, path: "", depth: 0 }];
      while (stack.length && fields.length < 1000) {
        const current = stack.pop();
        if (current.value === null || current.value === undefined) continue;
        if (typeof current.value !== "object") { fields.push({ label: current.path || "提示词", value: String(current.value) }); continue; }
        if (current.depth >= 40) { fields.push({ label: current.path, value: "内容层级过深，无法展开。" }); continue; }
        if (Array.isArray(current.value) && current.value.every((item) => item === null || typeof item !== "object")) { fields.push({ label: current.path, value: current.value.join(", ") }); continue; }
        const entries = Object.entries(current.value);
        for (let index = entries.length - 1; index >= 0; index--) {
          const [key, item] = entries[index];
          const part = Array.isArray(current.value) ? `第 ${Number(key) + 1} 项` : metadataNames[key] || key;
          stack.push({ value: item, path: current.path ? `${current.path} / ${part}` : part, depth: current.depth + 1 });
        }
      }
      if (stack.length) fields.push({ label: "提示", value: "提示词内容过多，仅显示前 1000 项。" });
      return fields;
    }

    function PromptMetadata({ items, title }) {
      const [copyStatus, setCopyStatus] = useState({});
      useEffect(() => { setCopyStatus({}); }, [items]);
      return h(MetadataGroup, { title }, items?.length ? items.map((item, index) => {
        let parsed;
        try { parsed = JSON.parse(item.text); } catch { parsed = item.text; }
        const fields = promptFields(parsed);
        const copyLabel = `复制${title}${items.length > 1 ? ` ${index + 1}` : ""}`;
        return h("div", { className: "ps-metadata-list", key: `${item.nodeId || "text"}-${index}` },
          h("div", { className: "ps-metadata-copy" }, h("button", { type: "button", className: "ps-btn", disabled: typeof item.text !== "string" || !item.text, onClick: async () => { let ok = false; try { ok = await copyText(item.text); } catch {} setCopyStatus((current) => ({ ...current, [index]: ok ? "已复制" : "复制失败，请手动复制" })); } }, copyLabel), h("span", { role: "status" }, copyStatus[index] || "")),
          fields.map((field, fieldIndex) => h(MetadataField, { key: fieldIndex, label: items.length > 1 ? `${title} ${index + 1} / ${field.label}` : field.label, value: field.value, multiline: field.value.length > 65 || field.value.includes("\n") })));
      }) : h(MetadataField, { label: title, value: null }));
    }

    function ImageMetadataView({ metadata }) {
      const data = metadata.structured || {};
      const list = (key) => Array.isArray(data[key]) ? data[key] : [];
      const nameFields = (key, label) => {
        const entries = list(key);
        return entries.length ? entries.map((item, index) => h(MetadataField, { key: `${key}-${index}`, label: entries.length > 1 ? `${label} ${index + 1}` : label, value: item.name, multiline: String(item.name || "").length > 48 })) : h(MetadataField, { key, label, value: null });
      };
      const fields = (item, keys, includeMissing = false) => keys.filter(([, key]) => includeMissing || item[key] !== undefined).map(([label, key]) => h(MetadataField, { key, label, value: item[key] }));
      const groupList = (key, title, labels, heading) => list(key).length ? list(key).map((item, index) => h("div", { className: "ps-metadata-entry", key: `${key}-${index}` }, h("div", { className: "ps-metadata-entry-title" }, heading ? heading(item, index) : `${title} ${index + 1}`), h("div", { className: "ps-metadata-grid" }, fields(item, labels)))) : h(MetadataField, { label: title, value: null });
      return h("div", { className: "ps-metadata" },
        h(MetadataGroup, { title: "图片与画布" }, h("div", { className: "ps-metadata-grid" }, h(MetadataField, { label: "图片格式", value: metadata.format?.toUpperCase() }), h(MetadataField, { label: "最终图片尺寸", value: metadata.width && metadata.height ? `${metadata.width} × ${metadata.height}` : null })),
          groupList("dimensions", "生成画布", [["宽度", "width"], ["高度", "height"], ["批量数量", "batch_size"]], (_, i) => `生成画布 ${i + 1}`)),
        h(MetadataGroup, { title: "模型" }, nameFields("models", "主模型"), nameFields("textEncoders", "文本编码器"), nameFields("vaes", "VAE")),
        h(MetadataGroup, { title: "LoRA" }, list("loras").length ? list("loras").map((item, index) => h("div", { className: "ps-metadata-entry", key: `lora-${index}` }, h(MetadataField, { label: `LoRA ${index + 1}`, value: item.name, multiline: String(item.name || "").length > 48 }), h("div", { className: "ps-metadata-grid" }, fields(item, [["模型强度", "modelStrength"], ["文本编码器强度", "clipStrength"]], true)))) : h(MetadataField, { label: "LoRA", value: null })),
        h(MetadataGroup, { title: "采样" }, groupList("samplers", "采样参数", [["种子", "seed"], ["噪声种子", "noise_seed"], ["步数", "steps"], ["CFG", "cfg"], ["采样器", "sampler_name"], ["调度器", "scheduler"], ["降噪强度", "denoise"], ["起始步数", "start_at_step"], ["结束步数", "end_at_step"]], (item, index) => item.stage === "base" ? "基础采样" : item.stage === "secondary" ? "二级采样" : `采样 ${index + 1}`)),
        h(MetadataGroup, { title: "超分与缩放" }, groupList("upscalers", "超分与缩放", [["模型", "model_name"], ["缩放方法", "upscale_method"], ["缩放比例", "scale_by"], ["宽度", "width"], ["高度", "height"], ["裁切", "crop"]], (item) => item.classType || "处理")),
        h(MetadataGroup, { title: "颜色匹配" }, groupList("colorMatches", "颜色匹配", [["方法", "method"], ["强度", "strength"], ["多线程", "multithread"]], (item) => item.classType || "颜色匹配")),
        h(MetadataGroup, { title: "风格词" }, h(MetadataField, { label: "风格词", value: list("styleTerms").map((item) => item.text).join(", "), multiline: true })),
        h(MetadataGroup, { title: "加速与 Flow shift" }, groupList("acceleration", "加速节点", [["注意力实现", "attention"], ["缓存方式", "step_cache"], ["复用阈值", "reuse_threshold"], ["起始比例", "start_percent"], ["结束比例", "end_percent"], ["预测误差上限", "predictor_error_limit"], ["无条件缓存", "uncond_cache"], ["详细日志", "verbose"]], (item) => item.classType || "加速节点"), groupList("flowShift", "Flow shift", [["Shift", "shift"], ["采样类型", "sampling"]], (item) => item.classType || "Flow shift")),
        h(PromptMetadata, { title: "正向提示词", items: metadata.positive }),
        h(PromptMetadata, { title: "负向提示词", items: metadata.negative }),
      );
    }

    function LayoutDetectionView({ data }) {
      const dimensions = data.generationSize || {};
      const imageSize = data.imageSize || {};
      const regions = Array.isArray(data.regions) ? data.regions : Array.isArray(data.layout?.items) ? data.layout.items : [];
      const scalar = (value) => typeof value === "string" || typeof value === "number" ? String(value) : "";
      const warnings = [...(data.message ? [scalar(data.message)] : []), ...(Array.isArray(data.warnings) ? data.warnings.map(scalar).filter(Boolean) : [])];
      const source = data.source === "vision" ? "视觉模型估计" : data.source === "embedded" || (data.source && typeof data.source === "object") ? "图片内嵌布局" : "未确定";
      if (data.source === "vision" && !warnings.length) warnings.push("区域和坐标由视觉模型估计，请结合原图核对。");
      return h("div", { className: "ps-metadata" },
        h(MetadataField, { label: "结果来源", value: source }),
        h(MetadataGroup, { title: "画布尺寸" }, h("div", { className: "ps-metadata-grid" },
          h(MetadataField, { label: data.source === "vision" ? "参考画布" : "生成画布", value: dimensions.width && dimensions.height ? `${dimensions.width} × ${dimensions.height}` : "" }),
          h(MetadataField, { label: "实际图片", value: imageSize.width && imageSize.height ? `${imageSize.width} × ${imageSize.height}` : "" }))),
        h(MetadataGroup, { title: "识别区域" }, regions.length ? regions.map((item, index) => {
          const region = item && typeof item === "object" ? item : {};
          const coordinates = (value) => Array.isArray(value) && value.length === 4 && value.every((part) => typeof part === "number" && Number.isFinite(part)) ? value.map((part) => Math.round(part * 100) / 100).join(", ") : "";
          const tags = Array.isArray(region.tags) ? region.tags.map((tag) => scalar(tag) || scalar(tag?.en) || scalar(tag?.name)).filter(Boolean).join(", ") : scalar(region.tags);
          return h("div", { className: "ps-metadata-entry", key: index },
            h("div", { className: "ps-metadata-entry-title" }, `区域 ${index + 1}`),
            h(MetadataField, { label: "类型", value: scalar(region.label) }),
            h(MetadataField, { label: "描述", value: scalar(region.caption), multiline: true }),
            h(MetadataField, { label: data.source === "vision" ? "估计坐标（中心原点，yxyx）" : "原始坐标（中心原点，yxyx）", value: coordinates(region.bbox) }),
            region.generationBbox ? h(MetadataField, { label: data.source === "vision" ? "参考画布坐标（左上原点，xyxy）" : "生成画布坐标（左上原点，xyxy）", value: coordinates(region.generationBbox) }) : null,
            region.imageBbox ? h(MetadataField, { label: "图片坐标（左上原点，xyxy）", value: coordinates(region.imageBbox) }) : null,
            region.text !== undefined ? h(MetadataField, { label: "画面文字", value: scalar(region.text), multiline: true }) : null,
            tags ? h(MetadataField, { label: "标签", value: tags, multiline: true }) : null);
        }) : h("p", { className: "ps-image-note" }, "未提供可显示的区域信息。")),
        warnings.length ? h(MetadataGroup, { title: "提示" }, warnings.map((warning, index) => h("p", { className: "ps-image-note", key: index }, warning))) : null);
    }

    function toSvg(svg, event) {
      if (!svg) return { x: 0, y: 0 };
      const point = svg.createSVGPoint();
      point.x = event.clientX;
      point.y = event.clientY;
      const matrix = svg.getScreenCTM();
      if (!matrix) return { x: 0, y: 0 };
      const local = point.matrixTransform(matrix.inverse());
      return { x: local.x, y: local.y };
    }

    function clampBox(box, width, height, min = 24) {
      let [x1, y1, x2, y2] = box.map((value) => Math.round(Number(value) || 0));
      const minWidth = Math.min(min, width), minHeight = Math.min(min, height);
      x1 = Math.max(0, Math.min(x1, width - minWidth));
      y1 = Math.max(0, Math.min(y1, height - minHeight));
      x2 = Math.max(x1 + minWidth, Math.min(x2, width));
      y2 = Math.max(y1 + minHeight, Math.min(y2, height));
      return [x1, y1, x2, y2];
    }

    function download(filename, text, type = "text/plain") {
      const blob = new Blob([text], { type: `${type};charset=utf-8` });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    }

    async function copyText(text) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        const area = document.createElement("textarea");
        area.value = text;
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.append(area);
        area.select();
        const ok = document.execCommand("copy");
        area.remove();
        return ok;
      }
    }

    function LayoutThumb({ layout }) {
      return h(
        "svg",
        {
          className: "ps-thumb",
          viewBox: `0 0 ${layout.width} ${layout.height}`,
          preserveAspectRatio: "xMidYMid meet",
        },
        layout.panels.map((panel) =>
          h("rect", {
            key: panel.id,
            x: panel.bbox[0],
            y: panel.bbox[1],
            width: Math.max(0, panel.bbox[2] - panel.bbox[0]),
            height: Math.max(0, panel.bbox[3] - panel.bbox[1]),
            rx: 6,
            fill: `${ROLE_COLOR[panel.role] || ROLE_COLOR.panel}26`,
            stroke: ROLE_COLOR[panel.role] || ROLE_COLOR.panel,
            strokeWidth: 6,
          }),
        ),
      );
    }

    function Splitter({ className, label, panel, opposite, min, max, direction, width, onChange }) {
      const ref = useRef(null);
      const drag = useRef(null);
      const [actual, setActual] = useState(width);
      const [limit, setLimit] = useState(max);

      const measure = useCallback(() => {
        const container = ref.current?.parentElement;
        const target = container?.querySelector(panel);
        if (!container || !target) return null;
        const other = opposite ? container.querySelector(opposite)?.getBoundingClientRect().width || 0 : 0;
        const upper = Math.max(min, Math.min(max, container.clientWidth - other - 280));
        return { value: Math.round(target.getBoundingClientRect().width), upper: Math.round(upper) };
      }, [panel, opposite, min, max]);

      useEffect(() => {
        const container = ref.current?.parentElement;
        if (!container) return undefined;
        const update = () => {
          const size = measure();
          if (size) { setActual(size.value); setLimit(size.upper); }
        };
        update();
        const observer = new ResizeObserver(update);
        observer.observe(container);
        const target = container.querySelector(panel);
        if (target) observer.observe(target);
        return () => observer.disconnect();
      }, [measure]);

      const change = (value) => {
        const size = measure();
        if (size) onChange(Math.round(Math.max(min, Math.min(size.upper, value))));
      };

      return h("div", {
        ref, className: `ps-splitter ${className}`, role: "separator", tabIndex: 0,
        "aria-label": label, "aria-orientation": "vertical", "aria-valuemin": min,
        "aria-valuemax": limit, "aria-valuenow": actual, "aria-valuetext": `${actual} 像素`,
        onPointerDown: (event) => {
          if (event.button !== 0) return;
          const size = measure();
          if (!size) return;
          event.preventDefault();
          drag.current = { id: event.pointerId, x: event.clientX, width: size.value };
          event.currentTarget.setPointerCapture(event.pointerId);
        },
        onPointerMove: (event) => {
          if (drag.current?.id === event.pointerId) change(drag.current.width + direction * (event.clientX - drag.current.x));
        },
        onPointerUp: (event) => { if (drag.current?.id === event.pointerId) drag.current = null; },
        onPointerCancel: () => { drag.current = null; },
        onLostPointerCapture: () => { drag.current = null; },
        onKeyDown: (event) => {
          const size = measure();
          if (!size) return;
          const step = event.shiftKey ? 40 : 10;
          if (event.key === "ArrowLeft") change(size.value - direction * step);
          else if (event.key === "ArrowRight") change(size.value + direction * step);
          else if (event.key === "Home") change(min);
          else if (event.key === "End") change(size.upper);
          else return;
          event.preventDefault();
        },
      });
    }

    function PromptEditor({ value, onChange, className, rows, placeholder, label, nsfw, categories = [] }) {
      const input = useRef(null);
      const popup = useRef(null);
      const selection = useRef([0, 0]);
      const [focused, setFocused] = useState(false);
      const [open, setOpen] = useState(false);
      const [position, setPosition] = useState({ x: 0, y: 0 });
      const [query, setQuery] = useState("");
      const [category, setCategory] = useState("");
      const [tags, setTags] = useState([]);
      const [entries, setEntries] = useState([]);
      const [source, setSource] = useState("tags");
      const remember = () => {
        const el = input.current;
        if (!el) return;
        selection.current = [el.selectionStart, el.selectionEnd];
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        const mirror = document.createElement("div");
        for (const key of ["font", "letterSpacing", "lineHeight", "padding", "border", "boxSizing", "wordBreak", "overflowWrap", "textTransform", "textIndent"]) mirror.style[key] = style[key];
        Object.assign(mirror.style, { position: "fixed", visibility: "hidden", whiteSpace: "pre-wrap", overflowWrap: "break-word", width: `${rect.width}px`, left: "0", top: "0" });
        mirror.textContent = el.value.slice(0, el.selectionStart);
        const marker = document.createElement("span");
        marker.textContent = "\u200b";
        mirror.append(marker); document.body.append(mirror);
        const x = rect.left + marker.offsetLeft - el.scrollLeft;
        const y = rect.top + marker.offsetTop - el.scrollTop;
        mirror.remove();
        setPosition({ x: Math.max(rect.left, Math.min(rect.right - 30, x + 5)), y: Math.max(rect.top, Math.min(rect.bottom - 28, y + 4)) });
      };
      useEffect(() => {
        if (!open || source !== "tags") return undefined;
        const controller = new AbortController();
        const timer = setTimeout(() => fetch(`${API}/tags`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ q: query, cat: category, nsfw: Boolean(nsfw), limit: 80 }), signal: controller.signal }).then((r) => r.json()).then((data) => setTags(data.items || [])).catch(() => {}), 160);
        return () => { clearTimeout(timer); controller.abort(); };
      }, [open, source, query, category, nsfw]);
      useEffect(() => {
        if (!open || source !== "entries") return undefined;
        let active = true;
        fetch(`${API}/collections`).then((r) => r.json()).then((data) => Promise.all((data.collections || []).map((item) => fetch(`${API}/collections/${encodeURIComponent(item.id)}`).then((r) => r.json()).then((detail) => (detail.entries || []).map((text) => ({ text, name: item.name })))))).then((lists) => { if (active) setEntries(lists.flat()); }).catch(() => { if (active) setEntries([]); });
        return () => { active = false; };
      }, [open, source]);
      useEffect(() => {
        if (!open) return undefined;
        const close = (event) => { if (!popup.current?.contains(event.target) && event.target !== input.current) { setOpen(false); setFocused(false); } };
        document.addEventListener("pointerdown", close);
        return () => document.removeEventListener("pointerdown", close);
      }, [open]);
      const insert = (text) => {
        const el = input.current;
        if (!el) return;
        const [start, end] = selection.current;
        const next = el.value.slice(0, start) + text + el.value.slice(end);
        onChange(next);
        setOpen(false);
        requestAnimationFrame(() => { el.focus(); el.setSelectionRange(start + text.length, start + text.length); remember(); });
      };
      return h(React.Fragment, null,
        h("textarea", { ref: input, className, rows, value, placeholder, "aria-label": label, onChange: (event) => { onChange(event.target.value); remember(); }, onFocus: () => { setFocused(true); remember(); }, onClick: remember, onKeyUp: remember, onSelect: remember, onScroll: remember, onBlur: (event) => { if (!popup.current?.contains(event.relatedTarget)) setFocused(false); }, style: { resize: className === "ps-desc" ? "none" : "vertical" } }),
        focused || open ? h("div", { ref: popup, className: "ps-editor-popup", style: { left: position.x, top: position.y }, onKeyDown: (event) => { if (event.key === "Escape") { event.stopPropagation(); setOpen(false); input.current?.focus(); } } },
          h("button", { type: "button", className: "ps-editor-plus", "aria-label": "插入标签或提示词", "aria-expanded": open, onMouseDown: (event) => event.preventDefault(), onClick: () => { setOpen(!open); setQuery(""); } }, h(Icon, { name: "plus", size: 15 })),
          open ? h("div", { className: "ps-editor-menu", role: "dialog", "aria-label": "插入标签或提示词", style: { left: Math.max(8, Math.min(position.x, window.innerWidth - Math.min(500, window.innerWidth - 16) - 8)), top: Math.max(8, Math.min(position.y + 32, window.innerHeight - Math.min(500, window.innerHeight - 16) - 8)) } },
            h("div", { className: "ps-editor-tabs" }, h("button", { type: "button", onClick: () => setSource("tags"), "aria-pressed": source === "tags" }, "标签库"), h("button", { type: "button", onClick: () => setSource("entries"), "aria-pressed": source === "entries" }, "提示词集"), h("button", { type: "button", className: "ps-editor-close", "aria-label": "关闭标签库和提示词集", onClick: () => { setOpen(false); input.current?.focus(); input.current?.setSelectionRange(...selection.current); } }, h(Icon, { name: "close", size: 16 }))),
            h("input", { autoFocus: true, value: query, onChange: (event) => setQuery(event.target.value), placeholder: source === "tags" ? "搜索中文或英文标签" : "搜索提示词集条目", "aria-label": "搜索插入内容" }),
            source === "tags" ? h("select", { value: category, onChange: (event) => setCategory(event.target.value), "aria-label": "标签分类" }, h("option", { value: "" }, "全部分类"), categories.map((item) => h("option", { key: item, value: item }, item))) : null,
            h("div", { className: "ps-editor-results" }, source === "tags" ? tags.map((tag) => h("button", { key: tag.en, type: "button", onClick: () => insert(tag.en) }, h("strong", null, tag.zh || tag.en), h("small", null, tag.en))) : entries.filter((item) => `${item.name} ${item.text}`.toLowerCase().includes(query.toLowerCase())).map((item, index) => h("button", { key: index, type: "button", onClick: () => insert(item.text) }, h("strong", null, item.text), h("small", null, item.name))))) : null) : null);
    }

    function ImagePreviews({ imageUrl, imageResults }) {
      const [columns, setColumns] = useRetainedState("previewColumns", [["original"], ["recognize"]]);
      const [collapsed, setCollapsed] = useRetainedState("previewCollapsed", {});
      const [dragging, setDragging] = useState("");
      const [expanded, setExpanded] = useState(null);
      const [imageZoom, setImageZoom] = useState(100);
      const drag = useRef(null);
      const closeRef = useRef(null);
      useEffect(() => {
        if (!expanded) return undefined;
        const previous = document.activeElement;
        closeRef.current?.focus();
        const keydown = (event) => {
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setExpanded(null); }
        };
        document.addEventListener("keydown", keydown, true);
        return () => { document.removeEventListener("keydown", keydown, true); previous?.focus?.(); };
      }, [expanded]);
      const panels = {
        original: { title: "原图", src: imageUrl, alt: "选择的原图", empty: "选择图片后在此查看原图" },
        recognize: { title: imageResults["layout-recognize"]?.source === "vision" ? "图片视觉布局预览" : "图片原始布局预览", src: imageResults["layout-recognize"]?.imageBase64 ? `data:image/png;base64,${imageResults["layout-recognize"].imageBase64}` : "", alt: "图片布局识别预览", empty: imageResults["layout-recognize"]?.message || "点击识别布局参数", note: imageResults["layout-recognize"]?.source === "vision" ? "数字对应识别区域序号；红色为人物，青色为物件，黄色为文字。区域位置由视觉模型估计。" : "数字对应识别区域序号；红色为人物，青色为物件，黄色为文字。区域按生成画布尺寸映射至图片，图片经过裁剪或局部调整时位置可能有偏差。" },
      };
      const finishDrag = (event) => {
        const current = drag.current;
        if (!current || current.pointerId !== event.pointerId) return;
        drag.current = null;
        setDragging("");
        if (event.type !== "pointerup" || !current.moved) return;
        const target = document.elementFromPoint(event.clientX, event.clientY);
        const column = target?.closest("[data-preview-column]");
        if (!column) return;
        const columnIndex = Number(column.dataset.previewColumn);
        const panel = target.closest("[data-preview-panel]");
        const targetId = panel?.dataset.previewPanel;
        if (targetId === current.id) return;
        const after = panel && event.clientY > panel.getBoundingClientRect().top + panel.getBoundingClientRect().height / 2;
        setColumns((old) => {
          const next = old.map((items) => items.filter((id) => id !== current.id));
          const index = next[columnIndex].indexOf(targetId);
          next[columnIndex].splice(index < 0 ? next[columnIndex].length : index + (after ? 1 : 0), 0, current.id);
          return next;
        });
      };
      const displayedColumns = columns.map((items) => items.filter((id) => panels[id]));
      const visibleColumns = displayedColumns.map((items) => items.some((id) => !collapsed[id]));
      const compact = visibleColumns[0] && !visibleColumns[1] ? " ps-preview-right-compact" : !visibleColumns[0] && visibleColumns[1] ? " ps-preview-left-compact" : "";
      return h(React.Fragment, null,
        h("div", { className: `ps-image-visuals${compact}` }, displayedColumns.map((items, columnIndex) => h("div", { className: `ps-preview-column${dragging ? " is-dragging" : ""}`, "data-preview-column": columnIndex, key: columnIndex },
          items.map((id) => {
            const panel = panels[id], isCollapsed = Boolean(collapsed[id]);
            return h("section", { className: `ps-image-panel${isCollapsed ? " is-collapsed" : ""}`, "data-preview-panel": id, key: id },
              h("div", { className: "ps-image-panel-title" },
                h("span", { className: "ps-preview-grip", title: "拖动以调整预览位置", "aria-label": `拖动${panel.title}以调整位置`, onPointerDown: (event) => { if (event.button !== 0) return; event.currentTarget.setPointerCapture(event.pointerId); drag.current = { id, pointerId: event.pointerId, x: event.clientX, y: event.clientY, moved: false }; }, onPointerMove: (event) => { const current = drag.current; if (current?.pointerId === event.pointerId && !current.moved && Math.hypot(event.clientX - current.x, event.clientY - current.y) > 5) { current.moved = true; setDragging(id); } }, onPointerUp: finishDrag, onPointerCancel: finishDrag, onLostPointerCapture: finishDrag }, "⠿"),
                h("strong", null, panel.title),
                h("button", { type: "button", className: "ps-btn ps-preview-toggle", "aria-expanded": !isCollapsed, onClick: () => setCollapsed((old) => ({ ...old, [id]: !old[id] })) }, isCollapsed ? "展开" : "收起")),
              !isCollapsed ? h(React.Fragment, null,
                h("div", { className: "ps-image-stage" }, panel.src ? h("button", { type: "button", className: "ps-preview-image", onClick: () => { setImageZoom(100); setExpanded({ src: panel.src, alt: panel.alt, title: panel.title }); }, "aria-label": `放大查看${panel.title}` }, h("img", { src: panel.src, alt: panel.alt }), h("span", null, "放大查看")) : h("div", { className: "ps-empty" }, panel.empty)),
                panel.note ? h("p", { className: "ps-image-note" }, panel.note) : null) : null);
          }), !items.length ? h("div", { className: "ps-preview-empty" }, "拖动预览至此") : null))),
        expanded ? h("div", { className: "ps-image-lightbox", onClick: (event) => { if (event.target === event.currentTarget) setExpanded(null); } },
          h("section", { className: "ps-image-lightbox-dialog", role: "dialog", "aria-modal": "true", "aria-label": `放大查看${expanded.title}` },
            h("div", { className: "ps-image-lightbox-head" }, h("strong", null, expanded.title), h("div", { className: "ps-project-actions" },
              h("button", { type: "button", className: "ps-btn", "aria-label": "缩小图片", disabled: imageZoom <= 25, onClick: () => setImageZoom((value) => Math.max(25, value - 25)) }, "−"),
              h("span", { "aria-live": "polite" }, `${imageZoom}%`),
              h("button", { type: "button", className: "ps-btn", "aria-label": "放大图片", disabled: imageZoom >= 400, onClick: () => setImageZoom((value) => Math.min(400, value + 25)) }, "+"),
              h("button", { ref: closeRef, type: "button", className: "ps-btn", onClick: () => setExpanded(null) }, "关闭（Esc）"))),
            h("div", { className: "ps-image-lightbox-stage" }, h("img", { src: expanded.src, alt: expanded.alt, style: { width: `${imageZoom}%` } })))) : null);
    }

    function App() {
      const [inspectorHeight, setInspectorHeight] = useRetainedState("inspectorHeight", 280);
      const inspectorDrag = useRef(null);
      const [inspectorDock, setInspectorDock] = useState(() => {
        try { return localStorage.getItem("prompt-studio:inspector-dock") === "left" ? "left" : "bottom"; } catch { return "bottom"; }
      });
      const [dockDragging, setDockDragging] = useState(false);
      useEffect(() => {
        try { localStorage.setItem("prompt-studio:inspector-dock", inspectorDock); } catch {}
      }, [inspectorDock]);
      const [widths, setWidths] = useState(() => {
        const defaults = { left: 300, right: 370, image: 420 };
        try {
          const saved = JSON.parse(localStorage.getItem("prompt-studio:panel-widths") || "{}");
          for (const key of Object.keys(defaults)) {
            if (Number.isFinite(saved[key])) defaults[key] = Math.max(210, Math.min(650, saved[key]));
          }
        } catch {}
        return defaults;
      });
      useEffect(() => {
        try { localStorage.setItem("prompt-studio:panel-widths", JSON.stringify(widths)); } catch {}
      }, [widths]);
      const setWidth = (key, value) => setWidths((current) => ({ ...current, [key]: value }));
      const [boot, setBoot] = useRetainedState("boot", null);
      const [error, setError] = useRetainedState("error", "");
      const [mode, setMode] = useRetainedState("mode", "manga");
      const [layout, setLayoutState] = useRetainedState("layout", null);
      const [selectedId, setSelectedId] = useRetainedState("selectedId", "");
      const layoutHistory = useRef(null);
      const panelClipboard = useRef(null);
      if (!layoutHistory.current) layoutHistory.current = createLayoutHistory();
      const setLayout = (next, record = false) => {
        const current = draft.values.layout;
        const value = typeof next === "function" ? next(current) : next;
        if (record && current && JSON.stringify(current) !== JSON.stringify(value)) layoutHistory.current.push(current, draft.values.selectedId);
        setLayoutState(value);
      };
      const undoLayout = (event) => {
        if (!isLayoutUndoKey(event) || dragRef.current) return;
        const previous = layoutHistory.current.pop();
        if (!previous) return;
        event.preventDefault();
        event.stopPropagation();
        setLayout(previous.layout);
        setSelectedId(previous.selectedId);
        setPlacement(""); setPlacementBox(null);
      };
      const [contentPreview, setContentPreview] = useRetainedState("contentPreview", true);
      const [layoutsExpanded, setLayoutsExpanded] = useRetainedState("layoutsExpandedV2", () => {
        try { return localStorage.getItem("prompt-studio:layouts-expanded") === "true"; } catch { return false; }
      });
      useEffect(() => {
        try { localStorage.setItem("prompt-studio:layouts-expanded", String(layoutsExpanded)); } catch {}
      }, [layoutsExpanded]);
      const [comparisonEnabled, setComparisonEnabled] = useRetainedState("comparisonEnabled", false);
      const [comparisonFile, setComparisonFile] = useRetainedState("comparisonFile", null);
      const [comparisonUrl, setComparisonUrl] = useState("");
      const [placement, setPlacement] = useState("");
      const [placementBox, setPlacementBox] = useState(null);
      const [nsfw, setNsfw] = useRetainedState("nsfw", false);
      const [selectedTags, setSelectedTags] = useRetainedState("selectedTags", []);
      const [promptSnippets, setPromptSnippets] = useRetainedState("promptSnippets", []);
      const [collectionOpen, setCollectionOpen] = useRetainedState("collectionOpen", false);
      const [collections, setCollections] = useRetainedState("collections", []);
      const [collection, setCollection] = useRetainedState("collection", null);
      const [collectionName, setCollectionName] = useRetainedState("collectionName", "");
      const [collectionEntries, setCollectionEntries] = useRetainedState("collectionEntries", "");
      const [characters, setCharacters] = useRetainedState("characters", []);
      const [target, setTarget] = useRetainedState("target", "MOSS");
      const [style, setStyle] = useRetainedState("style", "anime style");
      const [scene, setScene] = useRetainedState("scene", "");
      const [density, setDensity] = useRetainedState("density", "normal");
      const [negative, setNegative] = useRetainedState("negative", "full");
      const [result, setResult] = useRetainedState("result", null);
      const [generation, setGeneration] = useRetainedState("generation", null);
      const [promptHistory, setPromptHistory] = useRetainedState("promptHistory", []);
      const [displayedGeneration, setDisplayedGeneration] = useRetainedState("displayedGeneration", null);
      const [restoreRevision, setRestoreRevision] = useState(0);
      const [resultUsedLlm, setResultUsedLlm] = useRetainedState("resultUsedLlm", false);
      const [projectSaving, setProjectSaving] = useRetainedState("projectSaving", false);
      const [saveNotice, setSaveNotice] = useState(false);
      const generationEpoch = draft.generationEpoch;
      const pendingRestore = useRef(result ? { result, usedLlm: resultUsedLlm, tab: draft.values.tab } : null);
      const [busy, setBusy] = useRetainedState("busy", false);
      const [generateUseLlm, setGenerateUseLlm] = useRetainedState("generateUseLlm", true);
      const [conflictOpen, setConflictOpen] = useState(false);
      const [conflictBusy, setConflictBusy] = useState(false);
      const [conflictData, setConflictData] = useState(null);
      const [conflictAnswers, setConflictAnswers] = useState({});
      const [conflictSuggestions, setConflictSuggestions] = useState(null);
      const [tab, setTab] = useRetainedState("tab", "positive");
      const [copied, setCopied] = useState("");
      const [showAllPanels, setShowAllPanels] = useRetainedState("showAllPanels", false);
      const [projects, setProjects] = useRetainedState("projects", []);
      const [projectId, setProjectId] = useRetainedState("projectId", "");
      const [projectName, setProjectName] = useRetainedState("projectName", "");
      const [projectUpdatedAt, setProjectUpdatedAt] = useRetainedState("projectUpdatedAt", "");
      const originalProjectState = draft.originalProject;
      const [projectOpen, setProjectOpen] = useRetainedState("projectOpen", false);
      const [imageOpen, setImageOpen] = useRetainedState("imageOpen", false);
      const [imageFile, setImageFile] = useRetainedState("imageFile", null);
      const [imageResults, setImageResults] = useRetainedState("imageResults", {});
      const [imageUrl, setImageUrl] = useState("");
      const [imageBusy, setImageBusy] = useRetainedState("imageBusy", "");
      const [reverseMode, setReverseMode] = useRetainedState("reverseMode", "tag");
      const [reverseAdult, setReverseAdult] = useRetainedState("reverseAdult", false);
      const [importWidth, setImportWidth] = useRetainedState("importWidth", "");
      const [importHeight, setImportHeight] = useRetainedState("importHeight", "");
      const [detectedWidth, setDetectedWidth] = useRetainedState("detectedWidth", "");
      const [detectedHeight, setDetectedHeight] = useRetainedState("detectedHeight", "");
      const [importUseLlm, setImportUseLlm] = useRetainedState("importUseLlm", false);
      const [modelConfig, setModelConfig] = useRetainedState("modelConfig", { reverse: { type: "wd14" }, polish: { type: "default" } });
      const [modelCatalog, setModelCatalog] = useRetainedState("modelCatalog", []);
      const [modelSettingsOpen, setModelSettingsOpen] = useState(false);
      const [modelDraft, setModelDraft] = useState(null);
      const imageInputRef = useRef(null);
      const modelDialogRef = useRef(null);
      useEffect(() => {
        draft.visible = true;
        return () => { draft.visible = false; };
      }, []);
      useEffect(() => {
        if (!imageOpen || !imageFile || !imageInputRef.current) return;
        try {
          const files = new DataTransfer();
          files.items.add(imageFile);
          imageInputRef.current.files = files.files;
        } catch {}
      }, [boot, imageOpen, imageFile]);
      useEffect(() => {
        if (!modelSettingsOpen) return undefined;
        const previous = document.activeElement;
        const dialog = modelDialogRef.current;
        dialog?.querySelector("button")?.focus();
        const keydown = (event) => {
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setModelSettingsOpen(false); }
          if (event.key !== "Tab" || !dialog) return;
          const controls = [...dialog.querySelectorAll('button:not(:disabled), select:not(:disabled), input:not(:disabled), [tabindex="0"]')];
          if (!controls.length) { event.preventDefault(); return; }
          const first = controls[0], last = controls[controls.length - 1];
          if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
          else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
        };
        document.addEventListener("keydown", keydown, true);
        return () => { document.removeEventListener("keydown", keydown, true); previous?.focus?.(); };
      }, [modelSettingsOpen]);
      const svgRef = useRef(null);
      const dragRef = useRef(null);
      const canvasWrapRef = useRef(null);
      const panRef = useRef(null);
      const viewRef = useRef({ scale: 1, x: 0, y: 0 });
      const [view, setView] = useState(viewRef.current);

      useEffect(() => {
        generationEpoch.current += 1;
        setBusy(false);
        const saved = pendingRestore.current;
        pendingRestore.current = null;
        if (saved) {
          setResult(saved.result);
          setResultUsedLlm(saved.usedLlm);
          setTab(saved.tab || (saved.result.layoutPrompt ? "layout" : "positive"));
        } else setResult(null);
      }, [target, layout, characters, selectedTags, promptSnippets, scene, style, density, negative, nsfw, restoreRevision]);

      useEffect(() => {
        if (!placement) return undefined;
        const cancel = (event) => {
          if (event.key === "Escape") { event.preventDefault(); setPlacement(""); setPlacementBox(null); }
        };
        document.addEventListener("keydown", cancel);
        return () => document.removeEventListener("keydown", cancel);
      }, [placement]);

      useEffect(() => {
        if (!imageFile) { setImageUrl(""); return undefined; }
        const url = URL.createObjectURL(imageFile);
        setImageUrl(url);
        return () => URL.revokeObjectURL(url);
      }, [imageFile]);

      useEffect(() => {
        if (!comparisonFile) { setComparisonUrl(""); return undefined; }
        const url = URL.createObjectURL(comparisonFile);
        setComparisonUrl(url);
        return () => URL.revokeObjectURL(url);
      }, [comparisonFile]);

      useEffect(() => {
        const wrap = canvasWrapRef.current;
        if (!wrap) return undefined;
        const onWheel = (event) => {
          event.preventDefault();
          if (dragRef.current || panRef.current || !svgRef.current) return;
          const current = viewRef.current;
          const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? wrap.clientHeight : 1);
          const scale = Math.max(0.25, Math.min(8, current.scale * Math.exp(-delta * 0.001)));
          const rect = svgRef.current.getBoundingClientRect();
          const x = event.clientX - (rect.left + rect.width / 2 - current.x);
          const y = event.clientY - (rect.top + rect.height / 2 - current.y);
          const ratio = scale / current.scale;
          const next = { scale, x: x - (x - current.x) * ratio, y: y - (y - current.y) * ratio };
          viewRef.current = next;
          setView(next);
        };
        wrap.addEventListener("wheel", onWheel, { passive: false });
        return () => wrap.removeEventListener("wheel", onWheel);
      }, [boot]);

      useEffect(() => {
        let alive = true;
        fetch(`${API}/bootstrap`)
          .then((response) => readJson(response, "读取项目数据"))
          .then((data) => {
            if (!alive) return;
            if (data.error) throw new Error(data.error);
            setBoot(data);
            const first = data.layouts.find((item) => item.mode === "manga");
            if (first && !draft.values.layout) {
              setLayout(JSON.parse(JSON.stringify(first)));
              setSelectedId(first.panels[0]?.id || "");
            }
          })
          .catch((reason) => alive && setError(String(reason.message || reason)));
        return () => {
          alive = false;
        };
      }, []);

      const projectRequest = async (path, options) => {
        const response = await fetch(`${API}/projects${path}`, options);
        const data = await readJson(response, "读取项目");
        if (data.error) throw new Error(data.error);
        return data;
      };

      const refreshProjects = async () => {
        try {
          const data = await projectRequest("");
          setProjects(data.projects || []);
        } catch (reason) { setError(String(reason.message || reason)); }
      };

      const loadProject = async (id) => {
        const epoch = ++generationEpoch.current;
        setBusy(false);
        try {
          const project = await projectRequest(`/${encodeURIComponent(id)}`);
          if (generationEpoch.current !== epoch) return;
          const state = project.state;
          if (!state || !state.layout || !Array.isArray(state.layout.panels)) throw new Error("项目缺少有效的版式数据。");
          layoutHistory.current.clear();
          originalProjectState.current = state;
          const saved = state.generation;
          const restored = validGeneration(saved) ? saved : null;
          pendingRestore.current = restored;
          setRestoreRevision((value) => value + 1);
          setGeneration(restored);
          setPromptHistory(projectHistory(state));
          setDisplayedGeneration(restored);
          setResult(restored?.result || null);
          setResultUsedLlm(restored?.usedLlm || false);
          if (restored) setTab(restored.result.layoutPrompt ? "layout" : "positive");
          setPlacement(""); setPlacementBox(null);
          setMode(state.mode || state.layout.mode || "manga");
          setLayout(state.layout);
          setSelectedId(state.selectedId || state.layout.panels[0]?.id || "");
          const legacyTags = (state.selectedTags || []).map((tag) => {
            const name = String(tag.en || tag.tag || "").trim();
            const weight = Number(tag.weight ?? 1);
            return name && Number.isFinite(weight) && Math.abs(weight - 1) >= 0.01 ? `(${name}:${weight.toFixed(1)})` : name;
          }).filter(Boolean);
          const legacyText = [...legacyTags, ...(state.promptSnippets || [])].filter((value) => typeof value === "string" && value.trim());
          setSelectedTags([]);
          setPromptSnippets([]);
          setCharacters(state.characters || []);
          setTarget(state.target || "MOSS");
          setStyle(state.style || "anime style");
          setScene([state.scene || "", ...legacyText].filter(Boolean).join(", "));
          setDensity(state.density || "normal");
          setNegative(state.negative || "full");
          setNsfw(Boolean(state.nsfw));
          setProjectId(project.builtin ? "" : project.id);
          setProjectUpdatedAt(project.updatedAt || "");
          setProjectName(project.name);
          if (!restored) setResult(null);
          setProjectOpen(false);
          setError("");
        } catch (reason) { setError(String(reason.message || reason)); }
      };

      const saveProject = async (asNew = false) => {
        if (projectSaving) return;
        setProjectSaving(true);
        try {
          const name = projectName.trim();
          if (!name) throw new Error("请填写项目名称。");
          const preservedGeneration = generation || (!validGeneration(originalProjectState.current.generation) ? originalProjectState.current.generation || null : null);
          const state = { ...originalProjectState.current, mode, layout, selectedId, selectedTags, promptSnippets, characters, target, style, scene, density, negative, nsfw, generation: preservedGeneration, promptHistory };
          const updating = projectId && !asNew;
          const project = await projectRequest(updating ? `/${encodeURIComponent(projectId)}` : "", {
            method: updating ? "PUT" : "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ name, state, ...(updating ? { expectedUpdatedAt: projectUpdatedAt } : {}) }),
          });
          if (project.id !== projectId) layoutHistory.current.clear();
          setProjectId(project.id);
          setProjectName(project.name);
          setProjectUpdatedAt(project.updatedAt);
          originalProjectState.current = state;
          setError("");
          setSaveNotice(true);
          setTimeout(() => setSaveNotice(false), 2200);
          await refreshProjects();
        } catch (reason) { setError(String(reason.message || reason)); }
        finally { setProjectSaving(false); }
      };

      const deleteProject = async (id) => {
        if (!window.confirm("确定删除这个项目？")) return;
        try {
          await projectRequest(`/${encodeURIComponent(id)}`, { method: "DELETE" });
          if (id === projectId) setProjectId("");
          await refreshProjects();
        } catch (reason) { setError(String(reason.message || reason)); }
      };

      const collectionRequest = async (suffix, options) => {
        const response = await fetch(`${API}/collections${suffix}`, options);
        const data = await readJson(response, "读取提示词集");
        if (data.error) throw new Error(data.error);
        return data;
      };
      const refreshCollections = async () => {
        try { setCollections((await collectionRequest("")).collections || []); }
        catch (reason) { setError(String(reason.message || reason)); }
      };
      const openCollection = async (id) => {
        try {
          const item = await collectionRequest(`/${encodeURIComponent(id)}`);
          setCollection(item); setCollectionName(item.name); setCollectionEntries(item.entries.join("\n\n")); setError("");
        } catch (reason) { setError(String(reason.message || reason)); }
      };
      const saveCollection = async () => {
        try {
          const entries = collection && collectionEntries === collection.entries.join("\n\n") ? collection.entries : collectionEntries.split(/\n\s*\n/).map((item) => item.trim()).filter(Boolean);
          const payload = { name: collectionName, entries };
          if (collection) payload.expectedRevision = collection.revision;
          const item = await collectionRequest(collection ? `/${encodeURIComponent(collection.id)}` : "", { method: collection ? "PUT" : "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
          setCollection(item); setCollectionName(item.name); setCollectionEntries(item.entries.join("\n\n")); setError(""); await refreshCollections();
        } catch (reason) { setError(String(reason.message || reason)); }
      };
      const deleteCollection = async () => {
        if (!collection || !window.confirm(`删除提示词集“${collection.name}”？已添加到项目的内容会保留。`)) return;
        try {
          await collectionRequest(`/${encodeURIComponent(collection.id)}`, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedRevision: collection.revision }) });
          setCollection(null); setCollectionName(""); setCollectionEntries(""); setError(""); await refreshCollections();
        } catch (reason) { setError(String(reason.message || reason)); }
      };

      const prepareVisionLayout = async (detected) => {
        const { width, height } = detected.generationSize || {};
        const response = await fetch(`${API}/image/layout-import`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ layout: detected.layout, width, height }) });
        const imported = await readJson(response, "导入识别布局");
        if (imported.error) throw new Error(imported.error);
        const state = imported.state;
        const layout = state.layout;
        const request = { target: "MOSS", mode: "layout", projectMode: state.mode, layoutId: layout.id || "", layout: { id: layout.id, name: layout.name, width: layout.width, height: layout.height, canvas: layout.canvas, readingOrder: layout.readingOrder, mode: layout.mode, ...(Array.isArray(layout.palette) ? { palette: layout.palette } : {}), ...(Array.isArray(layout.meta) ? { meta: layout.meta } : {}), ...(Array.isArray(layout.sourcePanels) ? { sourcePanels: layout.sourcePanels } : {}), panels: layout.panels }, characters: [], tags: [], promptSnippets: [], scene: state.scene || "", style: state.style || "anime style", density: state.density || "normal", negative: state.negative || "full", nsfw: Boolean(state.nsfw) };
        const generated = await fetch(`${API}/generate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request) });
        const result = await readJson(generated, "生成布局提示词");
        if (result.error) throw new Error(result.error);
        if (!result.layoutPrompt || !Array.isArray(result.notes)) throw new Error("无法生成布局提示词，请检查识别结果。");
        return { imported, generation: { version: 1, request: JSON.stringify(request), usedLlm: false, result, source: "import", createdAt: new Date().toISOString() } };
      };

      const translateDetectedLayout = async () => {
        const detected = imageResults["layout-recognize"];
        if (draft.values.imageBusy || !detected?.layout) return;
        const choice = modelConfig.polish.type === "llm" ? `提供商 ${modelConfig.polish.provider} 的模型 ${modelConfig.polish.model}` : "DSH 默认模型";
        if (!window.confirm(`将识别后的场景和区域描述发送给${choice}，转换为中文供项目编辑使用，继续吗？`)) return;
        setImageBusy("translate"); setError("");
        try {
          const size = detected.generationSize || { width: Number(detectedWidth), height: Number(detectedHeight) };
          if (![size.width, size.height].every((value) => Number.isInteger(value) && value > 0 && value <= 16384 && value % 16 === 0)) throw new Error("请填写原始生成画布的宽度和高度，须为 16 的正整数倍且不超过 16384。");
          let imported = detected.prepared?.imported;
          if (!imported) {
            const body = detected.source === "vision" ? { layout: detected.layout, ...size } : { text: detected.promptText || JSON.stringify(detected.layout), ...size };
            imported = await readJson(await fetch(`${API}/image/layout-import`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), "导入识别布局");
          }
          const data = await readJson(await fetch(`${API}/image/layout-translate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirm: true, state: imported.state }) }), "转换中文描述");
          if (data.error) throw new Error(data.error);
          if (!data.state?.layout?.panels) throw new Error("中文描述结果无效。");
          setImageResults((current) => current["layout-recognize"] === detected ? { ...current, ["layout-recognize"]: { ...detected, translatedState: data.state } } : current);
        } catch (reason) { setError(String(reason.message || reason)); }
        finally { setImageBusy(""); }
      };

      const inspectImage = async (kind) => {
        if (draft.values.imageBusy) return;
        if (!imageFile) { setError("请先选择图片。"); return; }
        if (imageFile.size > 20 * 1024 * 1024) { setError("图片大小不得超过 20 MiB。"); return; }
        if (kind === "reverse" && modelConfig.reverse.type === "llm" && !window.confirm(`将图片发送给所选提供商 ${modelConfig.reverse.provider} 的模型 ${modelConfig.reverse.model}，继续吗？`)) return;
        setImageBusy(kind);
        setError("");
        if (kind === "layout-recognize") { setDetectedWidth(""); setDetectedHeight(""); setImageResults((current) => ({ ...current, [kind]: undefined })); }
        try {
          let options = { method: "POST", headers: { "content-type": "application/octet-stream" }, body: imageFile };
          if (kind === "reverse" && modelConfig.reverse.type === "llm") {
            options.headers["x-prompt-studio-image-consent"] = "true";
            options.headers["x-prompt-studio-model"] = encodeURIComponent(`${modelConfig.reverse.provider}\n${modelConfig.reverse.model}`);
          }
          const reverseQuery = kind === "reverse" ? `?${new URLSearchParams({ mode: reverseMode, ...(modelConfig.reverse.type === "llm" ? { adult: String(reverseAdult) } : {}) })}` : "";
          let response = await fetch(`${API}/image/${kind}${reverseQuery}`, options);
          let data = await readJson(response, kind === "reverse" ? "图片反推" : kind === "layout-recognize" ? "布局识别" : "图片分析");
          if (data.error) throw new Error(data.error);
          if (kind === "layout-recognize" && data.status === "vision_required") {
            if (data.reason === "no_model" || !data.provider || !data.model) throw new Error("图片没有可用的内嵌布局，请在模型设置中选择支持图片输入的 LLM 后再识别。");
            if (!draft.visible || !draft.values.imageOpen) {
              setImageResults((current) => ({ ...current, [kind]: { ...data, message: "返回图片分析后，点击继续视觉识别。" } }));
              return;
            }
            const choice = { provider: data.provider, model: data.model };
            if (!window.confirm(`图片没有可直接预览的内嵌布局。将原图及其中可读取的正向提示词发送给提供商 ${choice.provider} 的模型 ${choice.model}，以识别布局并参考角色信息，继续吗？`)) { if (data.embedded) setImageResults((current) => ({ ...current, [kind]: data.embedded })); return; }
            response = await fetch(`${API}/image/layout-recognize`, { method: "POST", headers: { "content-type": "application/octet-stream", "x-prompt-studio-image-consent": "true", "x-prompt-studio-model": encodeURIComponent(`${choice.provider}\n${choice.model}`) }, body: imageFile });
            data = await readJson(response, "布局识别");
            if (data.error) throw new Error(data.error);
            if (data.status === "vision_required") throw new Error("视觉识别未完成，请检查模型设置后重试。");
          }
          if (kind === "layout-recognize" && data.source === "vision" && data.layout) data = { ...data, prepared: await prepareVisionLayout(data) };
          setImageResults((current) => ({ ...current, [kind]: kind === "reverse" ? { ...data, mode: reverseMode } : data }));
        } catch (reason) { setError(String(reason.message || reason)); }
        finally { setImageBusy(""); }
      };

      const loadModelSettings = async () => {
        try {
          const [configResponse, catalogResponse] = await Promise.all([fetch(`${API}/model-config`), fetch(`${API}/models`)]);
          const [config, catalog] = await Promise.all([readJson(configResponse, "读取模型设置"), readJson(catalogResponse, "读取模型列表")]);
          if (config.error) throw new Error(config.error);
          setModelConfig(config); setModelDraft(config);
          if (catalog.error) throw new Error(catalog.error);
          setModelCatalog(catalog.providers || []);
        } catch (reason) { setError(String(reason.message || reason)); }
      };

      const saveModelSettings = async () => {
        try {
          const response = await fetch(`${API}/model-config`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(modelDraft) });
          const data = await readJson(response, "保存模型设置");
          if (data.error) throw new Error(data.error);
          setModelConfig(data); setModelSettingsOpen(false); setError("");
        } catch (reason) { setError(String(reason.message || reason)); }
      };

      const polishPrompt = async () => {
        if (draft.values.imageBusy) return;
        const text = imageResults.reverse?.text || scene;
        if (!text.trim()) { setError("请先生成或填写提示词。"); return; }
        setImageBusy("polish"); setError("");
        try {
          const response = await fetch(`${API}/prompt/polish`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
          const data = await readJson(response, "提示词润色");
          if (data.error) throw new Error(data.error);
          setImageResults((current) => ({ ...current, polish: data }));
        } catch (reason) { setError(String(reason.message || reason)); }
        finally { setImageBusy(""); }
      };

      const importImageProject = async (source) => {
        if (draft.values.imageBusy) return;
        const recognized = imageResults["layout-recognize"];
        const detected = source === "detected" || (source !== "reverse" && recognized?.source === "vision" && recognized?.layout) ? recognized : null;
        const reverseLayout = source === "reverse" && imageResults.reverse?.mode === "moss" ? imageResults.reverse : null;
        const epoch = ++generationEpoch.current;
        setBusy(false);
        setImageBusy("import"); setError("");
        try {
          let metadata = imageResults.metadata;
          if (!metadata && imageFile) {
            try {
              const response = await fetch(`${API}/image/metadata`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: imageFile });
              const data = await readJson(response, "读取图片内嵌参数");
              if (data.error) throw new Error(data.error);
              metadata = data;
              setImageResults((current) => ({ ...current, metadata: data }));
            } catch (reason) {
              if (!detected && (imageFile.type === "image/png" || /\.png$/i.test(imageFile.name))) throw new Error(`读取图片内嵌参数失败：${reason.message || reason}`);
            }
          }
          const positives = metadata?.positive || [];
          const structured = positives.find((item) => {
            try { const value = JSON.parse(item.text.replace(/^\s*<\|style\|>[\s\S]*?<\|\/style\|>\s*/i, "")); return Array.isArray(value.items) && value.bbox_coord_space; } catch { return false; }
          });
          const text = detected?.layout ? detected.promptText || JSON.stringify(detected.layout) : reverseLayout?.text || structured?.text || positives.map((item) => item.text).join(", ");
          if (!text) throw new Error("图片中没有可导入的正向提示词。");
          if (!detected && !reverseLayout && !structured && importUseLlm && !window.confirm("将提取出的提示词文本发送给所选润色模型，继续吗？")) return;
          const body = { text, prompt: metadata?.prompt, useLlm: detected || reverseLayout ? false : importUseLlm };
          if (detected) {
            if (detected.source === "vision") body.layout = detected.layout;
            const size = detected.generationSize || { width: Number(detectedWidth), height: Number(detectedHeight) };
            if (![size.width, size.height].every((value) => Number.isInteger(value) && value > 0 && value <= 16384 && value % 16 === 0)) throw new Error("请填写原始生成画布的宽度和高度，须为 16 的正整数倍且不超过 16384。 ");
            body.width = size.width; body.height = size.height;
          } else if (reverseLayout) { body.width = reverseLayout.width; body.height = reverseLayout.height; }
          else if (importWidth || importHeight) { body.width = Number(importWidth); body.height = Number(importHeight); }
          const response = detected?.prepared ? null : await fetch(`${API}/image/layout-import`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
          const data = detected?.prepared?.imported || await readJson(response, "导入布局");
          if (data.error) throw new Error(data.error);
          if (generationEpoch.current !== epoch) return;
          if (data.coordinateSource === "full-canvas-placeholder" && !window.confirm("提示词没有区域坐标，将使用整幅画布作为占位区域。继续创建项目吗？")) return;
          if (detected?.translatedState) data.state = structuredClone(detected.translatedState);
          if (detected) data.state.imageImport = { source: detected.source, warnings: [...(Array.isArray(detected.warnings) ? detected.warnings : []), ...(Array.isArray(data.warnings) ? data.warnings : [])] };
          let imported = importedGeneration(metadata, reverseLayout?.text || (detected?.source !== "vision" ? detected?.promptText : "") || "");
          if (detected?.source === "vision") imported = (detected.prepared || await prepareVisionLayout(detected)).generation;
          if (generationEpoch.current !== epoch) return;
          data.state.generation = imported;
          data.state.promptHistory = imported ? [imported] : [];
          const name = `${((imageFile?.name || "图片").replace(/\.[^.]+$/, "").trim() || "图片").slice(0, 195)} · 导入`;
          const project = await projectRequest("", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, state: data.state }) });
          if (generationEpoch.current !== epoch) return;
          layoutHistory.current.clear();
          originalProjectState.current = data.state;
          generationEpoch.current += 1; setBusy(false); pendingRestore.current = imported; setRestoreRevision((value) => value + 1); setGeneration(imported); setPromptHistory(data.state.promptHistory); setDisplayedGeneration(imported);
          setProjectId(project.id); setProjectName(project.name); setProjectUpdatedAt(project.updatedAt);
          setPlacement(""); setPlacementBox(null); setMode(data.state.mode); setLayout(data.state.layout); setSelectedId(data.state.selectedId);
          setSelectedTags(data.state.selectedTags || []); setCharacters(data.state.characters || []);
          setPromptSnippets(data.state.promptSnippets || []);
          setTarget(data.state.target || "MOSS"); setStyle(data.state.style || "anime style");
          setScene(data.state.scene || ""); setDensity(data.state.density || "normal"); setNegative(data.state.negative || "full"); setNsfw(Boolean(data.state.nsfw));
          setResult(imported?.result || null); setResultUsedLlm(false); if (imported) setTab(imported.result.layoutPrompt ? "layout" : "positive"); setImageOpen(false);
        } catch (reason) { setError(String(reason.message || reason)); }
        finally { setImageBusy(""); }
      };

      const layouts = useMemo(() => (boot ? boot.layouts.filter((item) => item.mode === mode && !PROJECT_EXAMPLE_LAYOUTS.has(item.id)) : []), [boot, mode]);
      const selected = useMemo(
        () => (layout ? layout.panels.find((panel) => panel.id === selectedId) : null),
        [layout, selectedId],
      );

      const selectMode = (next) => {
        layoutHistory.current.clear();
        setPlacement(""); setPlacementBox(null);
        setMode(next);
        if (!boot) return;
        const list = boot.layouts.filter((item) => item.mode === next && !PROJECT_EXAMPLE_LAYOUTS.has(item.id));
        if (list.length) {
          const copy = JSON.parse(JSON.stringify(list[0]));
          setLayout(copy);
          setSelectedId(copy.panels[0]?.id || "");
          setResult(null);
        }
      };

      const selectLayout = (item) => {
        layoutHistory.current.clear();
        setPlacement(""); setPlacementBox(null);
        const copy = JSON.parse(JSON.stringify(item));
        setLayout(copy);
        setSelectedId(copy.panels[0]?.id || "");
        setResult(null);
      };

      const updatePanel = (id, patch, record = true) => {
        setLayout((current) => {
          if (!current) return current;
          return {
            ...current,
            panels: current.panels.map((panel) => (panel.id === id ? { ...panel, ...patch } : panel)),
          };
        }, record);
      };

      const beginPlacement = (role) => {
        if (!layout) setLayout({ id: `custom-${mode}`, name: "自定义版式", mode, width: 1024, height: 1536, canvas: mode === "manga" ? "multi_panel" : "single", readingOrder: "", panels: [] });
        setPlacement((current) => current === role ? "" : role);
        setPlacementBox(null);
      };

      const boxAtPointer = (event, role) => {
        if (!layout || !svgRef.current) return null;
        const point = toSvg(svgRef.current, event);
        if (point.x < 0 || point.y < 0 || point.x > layout.width || point.y > layout.height) return null;
        const width = Math.max(1, Math.round(layout.width * (role === "text" ? 0.5 : 0.4)));
        const height = Math.max(1, Math.round(layout.height * (role === "text" ? 0.14 : 0.4)));
        const x = Math.max(0, Math.min(layout.width - width, Math.round(point.x - width / 2)));
        const y = Math.max(0, Math.min(layout.height - height, Math.round(point.y - height / 2)));
        return clampBox([x, y, x + width, y + height], layout.width, layout.height);
      };

      const insertPanel = (role, bbox) => {
        const current = layout;
        if (!current || !bbox) return;
        const ids = new Set(current.panels.map((panel) => panel.id));
        let id;
        do { id = `${role}-${globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`}`; } while (ids.has(id));
        const sceneMode = role === "panel-separate" ? "separate" : role === "panel-overlap" ? "overlap" : undefined;
        const panel = { id, role: sceneMode ? "panel" : role, ...(sceneMode ? { sceneMode } : {}), bbox, desc: "", ...(role === "text" ? { text: "", textAlign: "center", writingMode: "horizontal", fontFamily: "" } : {}) };
        setLayout({ ...current, panels: [...current.panels, panel] }, true);
        setSelectedId(id);
        setPlacement(""); setPlacementBox(null);
      };

      const removeSelectedPanel = () => {
        if (!layout || !selected || !window.confirm("确定删除当前方框？")) return;
        const panels = layout.panels.filter((panel) => panel.id !== selected.id);
        setLayout({ ...layout, panels }, true);
        setSelectedId(panels[0]?.id || "");
      };

      const onCanvasKeyDown = (event) => {
        if (placement || dragRef.current || panRef.current) return;
        if (isCanvasDeleteKey(event) && selected && !window.getSelection()?.toString()) { event.preventDefault(); event.stopPropagation(); removeSelectedPanel(); return; }
        if (isCanvasClipboardKey(event, "c") && selected && !window.getSelection()?.toString()) {
          event.preventDefault(); event.stopPropagation();
          panelClipboard.current = JSON.parse(JSON.stringify(selected));
        } else if (isCanvasClipboardKey(event, "v") && panelClipboard.current && layout) {
          event.preventDefault(); event.stopPropagation();
          const ids = new Set(layout.panels.map((panel) => panel.id));
          let id;
          do { id = `copy-${globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`}`; } while (ids.has(id));
          const panel = copiedPanel(panelClipboard.current, layout.width, layout.height, id);
          setLayout({ ...layout, panels: [...layout.panels, panel] }, true);
          setSelectedId(id);
          panelClipboard.current = panel;
        }
      };

      const resizeCanvas = (nextWidth, nextHeight, ratio) => {
        if (!layout) return;
        const width = normalizeCanvasDimension(nextWidth, layout.width);
        const height = normalizeCanvasDimension(nextHeight, layout.height);
        if (width === layout.width && height === layout.height && ratio === canvasRatio(layout)) return;
        const sx = width / layout.width;
        const sy = height / layout.height;
        setLayout({
          ...layout,
          width,
          height,
          canvasRatio: ratio,
          ...(Array.isArray(layout.sourcePanels) ? { sourcePanels: layout.sourcePanels.map((panel) => ({
            ...panel,
            slots: Object.fromEntries(Object.entries(panel.slots || {}).map(([key, box]) => [key, box.map((value, index) => Math.round(value * (index % 2 ? sx : sy)))])),
            ...(panel.shapes ? { shapes: Object.fromEntries(Object.entries(panel.shapes).map(([key, points]) => [key, points.map(([x, y]) => [Math.round(x * sx), Math.round(y * sy)])])) } : {}),
          })) } : {}),
          panels: layout.panels.map((panel) => ({
            ...panel,
            bbox: [
              Math.round(panel.bbox[0] * sx),
              Math.round(panel.bbox[1] * sy),
              Math.round(panel.bbox[2] * sx),
              Math.round(panel.bbox[3] * sy),
            ],
          })),
        }, true);
      };

      const buildRequest = useCallback(() => ({
        target,
        mode: "layout",
        projectMode: mode,
        layoutId: layout?.id || "",
        layout: layout
          ? {
              id: layout.id,
              name: layout.name,
              width: layout.width,
              height: layout.height,
              canvas: layout.canvas,
              readingOrder: layout.readingOrder,
              mode: layout.mode,
              ...(Array.isArray(layout.palette) ? { palette: layout.palette } : {}),
              ...(Array.isArray(layout.meta) ? { meta: layout.meta } : {}),
              ...(Array.isArray(layout.sourcePanels) ? { sourcePanels: layout.sourcePanels } : {}),
              panels: layout.panels,
            }
          : null,
        characters: characters.map((character) => ({
          en: character.en,
          name: character.zh || character.name,
          app: character,
        })),
        tags: selectedTags.map((tag) => ({ en: tag.en, weight: tag.weight })),
        promptSnippets,
        scene,
        style: target !== "MOSS" && /^moss-(?:preset|custom):/.test(style) ? "anime style" : style,
        density,
        negative,
        nsfw,
      }), [target, mode, layout, characters, selectedTags, promptSnippets, scene, style, density, negative, nsfw]);

      const currentRequest = JSON.stringify(buildRequest());
      const requestRef = useRef(currentRequest);
      requestRef.current = currentRequest;

      const conflictState = () => ({ scene: draft.values.scene || "", layout: { panels: (draft.values.layout?.panels || []).map(({ id, role, desc, text }) => ({ id, role, desc: desc || "", ...(typeof text === "string" ? { text } : {}) })) } });
      const conflictRequest = async (path, payload) => {
        const response = await fetch(`${API}/project/conflicts/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
        const data = await readJson(response, "设定检查");
        if (data.error) throw new Error(data.error);
        return data;
      };
      const inspectConflicts = async () => {
        const state = conflictState();
        const baseline = JSON.stringify(state);
        setConflictOpen(true); setConflictBusy(true); setConflictData(null); setConflictAnswers({}); setConflictSuggestions(null); setError("");
        try {
          const data = await conflictRequest("check", { confirm: true, state });
          if (JSON.stringify(conflictState()) !== baseline) throw new Error("项目内容已更改，请重新检查。");
          setConflictData({ ...data, baseline });
        } catch (reason) { setError(`设定检查失败：${String(reason.message || reason)}`); }
        finally { setConflictBusy(false); }
      };
      const suggestConflictChanges = async () => {
        if (!conflictData || JSON.stringify(conflictState()) !== conflictData.baseline) { setError("项目内容已更改，请重新检查。"); return; }
        const answers = conflictData.conflicts.map(({ id }) => ({ conflictId: id, answer: String(conflictAnswers[id] || "").trim() }));
        if (answers.some(({ answer }) => !answer)) { setError("请回答每个问题后再生成修改建议。"); return; }
        setConflictBusy(true); setError("");
        try {
          const data = await conflictRequest("suggest", { confirm: true, state: conflictState(), snapshot: conflictData.snapshot, conflicts: conflictData.conflicts, answers });
          if (JSON.stringify(conflictState()) !== conflictData.baseline) throw new Error("项目内容已更改，请重新检查。");
          setConflictSuggestions(data.replacements);
        } catch (reason) { setError(`生成修改建议失败：${String(reason.message || reason)}`); }
        finally { setConflictBusy(false); }
      };
      const applyConflictChanges = () => {
        if (!conflictData || !Array.isArray(conflictSuggestions) || JSON.stringify(conflictState()) !== conflictData.baseline) { setError("项目内容已更改，请重新检查。"); return; }
        const seen = new Set();
        for (const item of conflictSuggestions) {
          const key = item.panelId === null ? "scene" : `panel:${item.panelId}`;
          const current = item.panelId === null ? draft.values.scene : draft.values.layout?.panels.find((panel) => panel.id === item.panelId)?.desc;
          if (seen.has(key) || (item.panelId === null ? item.field !== "scene" : item.field !== "desc") || current !== item.before || typeof item.after !== "string") { setError("修改建议与当前项目不匹配，请重新检查。"); return; }
          seen.add(key);
        }
        const sceneChange = conflictSuggestions.find((item) => item.panelId === null);
        if (sceneChange) setScene(sceneChange.after);
        const replacements = new Map(conflictSuggestions.filter((item) => item.panelId !== null).map((item) => [item.panelId, item.after]));
        if (replacements.size) setLayout((current) => ({ ...current, panels: current.panels.map((panel) => replacements.has(panel.id) ? { ...panel, desc: replacements.get(panel.id) } : panel) }), true);
        setConflictOpen(false); setConflictData(null); setConflictSuggestions(null); setError("");
      };

      const generate = () => {
        if (draft.values.busy) return;
        setBusy(true);
        setError("");
        const submitted = currentRequest;
        const epoch = ++generationEpoch.current;
        fetch(`${API}/${generateUseLlm ? "generate-llm" : "generate"}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: submitted,
        })
          .then(async (response) => {
            const data = await readJson(response, generateUseLlm ? "LLM 提示词生成" : "提示词生成");
            if (data.error) throw new Error(data.error);
            return data;
          })
          .then((data) => {
            if (data.error) throw new Error(data.error);
            if (generationEpoch.current !== epoch || requestRef.current !== submitted) throw new Error("项目内容已更改，请重新生成。");
            if (!data || typeof data.positive !== "string" || typeof data.negative !== "string" || !Array.isArray(data.notes) || ![data.positive, data.negative, data.layoutPrompt].some((value) => typeof value === "string" && value.trim())) throw new Error("生成结果为空或格式无效。");
            const entry = { version: 1, request: submitted, usedLlm: generateUseLlm, result: data, source: "generate", createdAt: new Date().toISOString() };
            setResult(data);
            setResultUsedLlm(generateUseLlm);
            setGeneration(entry);
            setPromptHistory((history) => [entry, ...history].slice(0, 10));
            setDisplayedGeneration(entry);
            setTab(data.layoutPrompt ? "layout" : "positive");
          })
          .catch((reason) => { if (generationEpoch.current === epoch) setError(`${generateUseLlm ? "LLM 提示词生成失败" : "提示词生成失败"}：${String(reason.message || reason)}`); })
          .finally(() => { if (generationEpoch.current === epoch) setBusy(false); });
      };

      const showGeneration = (entry) => {
        generationEpoch.current += 1;
        setBusy(false);
        pendingRestore.current = null;
        setDisplayedGeneration(entry);
        setResult(entry.result);
        setResultUsedLlm(entry.usedLlm);
        setTab(entry.result.layoutPrompt ? "layout" : "positive");
      };

      const exportAs = (format) => {
        if (generateUseLlm && (!result || !resultUsedLlm)) { setError("请先使用 LLM 生成提示词，再导出结果。"); return; }
        setBusy(true);
        fetch(`${API}/export`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(result ? { result, format } : { request: buildRequest(), format }),
        })
          .then((response) => readJson(response, "导出结果"))
          .then((data) => {
            if (data.error) throw new Error(data.error);
            const ext = format === "markdown" ? "md" : format;
            download(`prompt-${layout?.id || "studio"}-${target.toLowerCase()}.${ext}`, data.text);
          })
          .catch((reason) => setError(String(reason.message || reason)))
          .finally(() => setBusy(false));
      };

      const copy = (key, text) => {
        copyText(text).then((ok) => {
          if (!ok) return;
          setCopied(key);
          setTimeout(() => setCopied(""), 1400);
        });
      };

      const onPanelPointerDown = (event, panel, handle) => {
        if (placement) return;
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        setSelectedId(panel.id);
        const point = toSvg(svgRef.current, event);
        canvasWrapRef.current?.focus();
        dragRef.current = { id: panel.id, pointerId: event.pointerId, handle: handle || "move", start: point, bbox: [...panel.bbox], recorded: false };
        if (svgRef.current?.setPointerCapture) svgRef.current.setPointerCapture(event.pointerId);
      };

      const onPointerMove = (event) => {
        if (placement && !dragRef.current && !panRef.current) {
          setPlacementBox(boxAtPointer(event, placement));
          return;
        }
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId || !layout) return;
        const point = toSvg(svgRef.current, event);
        const dx = point.x - drag.start.x;
        const dy = point.y - drag.start.y;
        let [x1, y1, x2, y2] = drag.bbox;
        if (drag.handle === "move") {
          x1 += dx;
          y1 += dy;
          x2 += dx;
          y2 += dy;
        } else {
          if (drag.handle.includes("w")) x1 += dx;
          if (drag.handle.includes("e")) x2 += dx;
          if (drag.handle.includes("n")) y1 += dy;
          if (drag.handle.includes("s")) y2 += dy;
        }
        const bbox = clampBox([x1, y1, x2, y2], layout.width, layout.height);
        const currentPanel = draft.values.layout?.panels.find((panel) => panel.id === drag.id);
        if (currentPanel && bbox.some((value, index) => value !== currentPanel.bbox[index])) {
          updatePanel(drag.id, { bbox }, !drag.recorded);
          drag.recorded = true;
        }
      };

      const onPointerUp = (event) => {
        if (dragRef.current?.pointerId === event.pointerId) dragRef.current = null;
      };

      const onCanvasPointerDown = (event) => {
        if (event.button !== 1 || dragRef.current || panRef.current) return;
        event.preventDefault();
        panRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, view: viewRef.current };
        event.currentTarget.setPointerCapture(event.pointerId);
      };

      const onCanvasPointerMove = (event) => {
        const pan = panRef.current;
        if (!pan || pan.pointerId !== event.pointerId) return;
        const next = { ...pan.view, x: pan.view.x + event.clientX - pan.x, y: pan.view.y + event.clientY - pan.y };
        viewRef.current = next;
        setView(next);
      };

      const onCanvasPointerUp = (event) => {
        if (panRef.current?.pointerId === event.pointerId) panRef.current = null;
      };

      if (error && !boot) {
        return h("div", { className: "ps-root ps-center" }, h("div", { className: "ps-error" }, error));
      }
      if (!boot) {
        return h(
          "div",
          { className: "ps-root ps-center" },
          h("div", { className: "ps-loading" }, h("span", { className: "ps-spinner" }), "正在加载标签库与版式…"),
        );
      }

      const panelCount = layout ? layout.panels.length : 0;
      const mossPresets = boot.styles.filter((item) => item.tag.startsWith("moss-preset:"));
      const ordinaryStyles = boot.styles.filter((item) => !item.tag.startsWith("moss-preset:"));
      const selectedPreset = target === "MOSS" ? mossPresets.find((item) => item.tag === style) || (style.startsWith("moss-custom:") ? { zh: "自定义 MOSS 画风", prompt: style.slice("moss-custom:".length) } : null) : null;
      const visibleStyle = target !== "MOSS" && /^moss-(?:preset|custom):/.test(style) ? "anime style" : style;
      const currentText = result
        ? tab === "positive"
          ? result.positive
          : tab === "negative"
            ? result.negative
            : tab === "layout"
              ? [result.stylePrefix, result.layoutPrompt].filter(Boolean).join("\n")
              : ""
        : "";
      const visibleHistory = promptHistory.filter(validGeneration);
      const displayedHistoryIndex = visibleHistory.findIndex((entry) => entry === displayedGeneration || (displayedGeneration && JSON.stringify(entry) === JSON.stringify(displayedGeneration)));

      return h(
        "div",
        { className: "ps-root", onKeyDown: (event) => { if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && !event.repeat && !event.defaultPrevented && !event.isComposing && event.key.toLowerCase() === "s" && !imageOpen && !modelSettingsOpen && !collectionOpen && !conflictOpen) { event.preventDefault(); event.stopPropagation(); if (projectSaving || busy) return; if (!projectName.trim()) { setProjectOpen(true); setError(""); refreshProjects(); } else saveProject(false); return; } if (!imageOpen && !modelSettingsOpen && !collectionOpen && !conflictOpen && !projectOpen && (isCanvasClipboardKey(event, "c") || isCanvasClipboardKey(event, "v"))) { onCanvasKeyDown(event); return; } undoLayout(event); } },
        h(
          "header",
          { className: "ps-header" },
          h(
            "div",
            { className: "ps-brand" },
            h("span", { className: "ps-logo" }, h(Icon, { name: "layout", size: 20 })),
            h(
              "div",
              null,
              h("div", { className: "ps-title" }, "提示词工坊"),
              h("div", { className: "ps-sub" }, "标签检索 · 版式分镜 · 提示词生成"),
            ),
          ),
          h(
            "div",
            { className: "ps-modes", role: "tablist" },
            ["manga", "illustration", "poster"].map((item) =>
              h(
                "button",
                {
                  key: item,
                  type: "button",
                  role: "tab",
                  className: `ps-mode${mode === item ? " is-active" : ""}`,
                  "aria-selected": mode === item,
                  onClick: () => selectMode(item),
                },
                item === "manga" ? "漫画分格" : item === "illustration" ? "插画" : "海报",
              ),
            ),
          ),
          h(
            "div",
            { className: "ps-header-actions" },
            h("button", { type: "button", className: "ps-btn", onClick: () => { setProjectOpen(true); refreshProjects(); } }, "项目"),
            h("button", { type: "button", className: "ps-btn", disabled: projectSaving || busy, onClick: () => { if (!projectName.trim()) { setProjectOpen(true); setError(""); refreshProjects(); } else saveProject(false); } }, projectSaving ? "保存中…" : saveNotice ? "已保存" : "保存项目"),
            h("button", { type: "button", className: "ps-btn", onClick: () => { setCollectionOpen(true); setError(""); refreshCollections(); } }, "提示词集"),
            h("button", { type: "button", className: "ps-btn", onClick: () => { setImageOpen(true); setError(""); loadModelSettings(); } }, "图片分析"),
            h("button", { type: "button", className: "ps-btn", onClick: () => { setModelDraft(null); setModelSettingsOpen(true); setError(""); loadModelSettings(); } }, "模型设置"),
            h("button", { type: "button", className: "ps-btn", disabled: busy || conflictBusy || !layout, onClick: inspectConflicts, title: "将当前场景和区域描述发送给所选模型，检查可能的设定冲突" }, "检查设定冲突"),
            h("label", { className: "ps-llm-toggle", title: "生成时会将项目文本和版式发送给所选模型提供商" }, h("input", { type: "checkbox", checked: generateUseLlm, onChange: (event) => setGenerateUseLlm(event.target.checked) }), "调用 LLM 处理提示词"),
            h(
              "button",
              { type: "button", className: "ps-btn ps-btn-primary", onClick: generate, disabled: busy },
              h(Icon, { name: "spark", size: 15 }),
              busy ? "生成中…" : "生成提示词",
            ),
          ),
        ),
        conflictOpen ? h("div", { className: "ps-project-overlay", role: "presentation" }, h("section", { className: "ps-conflict-dialog", role: "dialog", "aria-modal": true, "aria-label": "设定冲突检查" },
          h("header", { className: "ps-conflict-header" }, h("strong", null, "设定冲突检查"), h("button", { type: "button", className: "ps-btn", disabled: conflictBusy, onClick: () => setConflictOpen(false) }, "关闭")),
          h("p", { className: "ps-image-note" }, "模型会检查可能的冲突；选择或输入意见，查看修改建议后再应用。模型会接收当前场景和区域描述。"),
          error ? h("p", { role: "alert", className: "ps-conflict-error" }, error) : null,
          conflictBusy ? h("p", { role: "status" }, "正在联系模型…") : null,
          conflictData && !conflictData.conflicts.length ? h("p", null, "未发现明显的设定冲突。") : null,
          conflictData && !conflictSuggestions ? conflictData.conflicts.map((item) => h("fieldset", { className: "ps-conflict-card", key: item.id },
            h("legend", null, item.question),
            item.references.map((ref, index) => h("p", { className: "ps-image-note", key: index }, `${ref.panelId === null ? "场景" : `区域 ${ref.panelId}`}：${ref.quote}`)),
            item.options.map((option, index) => h("label", { className: "ps-conflict-option", key: index }, h("input", { type: "radio", name: `conflict-${item.id}`, checked: conflictAnswers[item.id] === option, onChange: () => setConflictAnswers((values) => ({ ...values, [item.id]: option })) }), option)),
            h("input", { className: "ps-conflict-custom", placeholder: "或输入自己的意见", "aria-label": `${item.question} 自定义意见`, value: item.options.includes(conflictAnswers[item.id]) ? "" : (conflictAnswers[item.id] || ""), onChange: (event) => setConflictAnswers((values) => ({ ...values, [item.id]: event.target.value })) }))) : null,
          conflictSuggestions ? h("div", null, h("strong", null, "请检查修改建议"), conflictSuggestions.length ? conflictSuggestions.map((item, index) => h("section", { className: "ps-conflict-card", key: index }, h("strong", null, item.panelId === null ? "场景描述" : `区域 ${item.panelId}`), h("p", null, "原文：", item.before), h("p", null, "建议：", item.after))) : h("p", null, "模型没有提出文字修改。")) : null,
          h("div", { className: "ps-project-actions" }, conflictData?.conflicts.length && !conflictSuggestions ? h("button", { type: "button", className: "ps-btn ps-btn-primary", disabled: conflictBusy, onClick: suggestConflictChanges }, "生成修改建议") : null, conflictSuggestions?.length ? h("button", { type: "button", className: "ps-btn ps-btn-primary", disabled: conflictBusy, onClick: applyConflictChanges }, "应用修改到编辑器") : null))) : null,
        imageOpen ? h("section", { className: "ps-image-workspace", role: "region", "aria-label": "图片分析" },
          h("header", { className: "ps-image-head" }, h("div", null, h("strong", null, "图片分析"), h("div", { className: "ps-sub" }, "查看原图、内嵌参数与识别结果")),
             h("div", { className: "ps-project-actions" }, h("button", { type: "button", className: "ps-btn", onClick: () => { setModelDraft(null); setModelSettingsOpen(true); setError(""); loadModelSettings(); } }, "模型设置"), h("button", { type: "button", className: "ps-btn", onClick: () => setImageOpen(false) }, h(Icon, { name: "close", size: 14 }), "返回工坊"))),
          h("div", { className: "ps-image-toolbar" },
            h("label", { className: "ps-image-upload" }, h("span", null, "选择图片"), h("input", { ref: imageInputRef, type: "file", accept: "image/png,image/jpeg,image/webp", disabled: Boolean(imageBusy), onChange: (event) => { setImageFile(event.target.files?.[0] || null); setImageResults({}); setDetectedWidth(""); setDetectedHeight(""); setError(""); } })),
            h("span", { className: "ps-image-filename", title: imageFile?.name || "" }, imageFile ? imageFile.name : "PNG、JPEG 或 WebP，最大 20 MiB"),
            h("div", { className: "ps-image-reverse-controls" },
              h("label", { className: "ps-reverse-mode" }, "反推模式", h("select", { "aria-label": "反推模式", value: reverseMode, disabled: Boolean(imageBusy), onChange: (event) => { setReverseMode(event.target.value); setImageResults((current) => ({ ...current, reverse: undefined, polish: undefined })); setError(""); } }, h("option", { value: "tag" }, "TAG 提示词"), h("option", { value: "moss" }, "MOSS 提示词"))),
              h("label", { className: "ps-toggle", title: modelConfig.reverse.type === "wd14" ? "本机 WD14 不支持设置成人内容范围" : "仅对明确成年且自愿的内容启用" }, h("input", { type: "checkbox", checked: modelConfig.reverse.type === "llm" && reverseAdult, disabled: Boolean(imageBusy) || modelConfig.reverse.type !== "llm", onChange: (event) => { setReverseAdult(event.target.checked); setImageResults((current) => ({ ...current, reverse: undefined, polish: undefined })); setError(""); } }), "成人模式")),
            h("div", { className: "ps-project-actions" },
              [["metadata", "读取内嵌参数"], ["reverse", "反推提示词"], ["layout-recognize", "识别布局参数"]].map(([kind, label]) => h("button", { key: kind, type: "button", className: "ps-btn", disabled: Boolean(imageBusy) || !imageFile || modelSettingsOpen, onClick: () => inspectImage(kind) }, imageBusy === kind ? "处理中…" : label)))),
          error ? h("div", { className: "ps-error ps-image-error" }, error) : null,
          h("div", { className: "ps-image-body", style: { "--ps-image-width": `${widths.image}px` } },
            h(ImagePreviews, { imageUrl, imageResults }),
            h("aside", { className: "ps-image-results" },
              h("section", { className: "ps-image-result" }, h("h3", null, "图片布局识别参数"), imageResults["layout-recognize"] ? h(React.Fragment, null,
                imageResults["layout-recognize"].status === "vision_required" ? h("button", { type: "button", className: "ps-btn", disabled: Boolean(imageBusy), onClick: () => inspectImage("layout-recognize") }, "继续视觉识别") : null,
                imageResults["layout-recognize"].layout ? h(React.Fragment, null,
                  !imageResults["layout-recognize"].generationSize ? h(React.Fragment, null,
                    h("p", { className: "ps-image-note" }, "无法确定原始生成画布尺寸。请填写生成时的宽度和高度，以正确还原区域坐标；尺寸须为 16 的正整数倍且不超过 16384。"),
                    h("div", { className: "ps-row" }, h("label", { className: "ps-field" }, "原始生成宽度", h("input", { type: "number", min: 16, max: 16384, step: 16, value: detectedWidth, onChange: (event) => setDetectedWidth(event.target.value) })), h("label", { className: "ps-field" }, "原始生成高度", h("input", { type: "number", min: 16, max: 16384, step: 16, value: detectedHeight, onChange: (event) => setDetectedHeight(event.target.value) })))) : null,
                  h("p", { className: "ps-image-note" }, "将识别结果保存为新的可编辑项目，现有项目保持不变。"),
                  h("div", { className: "ps-project-actions" }, h("button", { type: "button", className: "ps-btn ps-btn-primary", disabled: Boolean(imageBusy), onClick: () => importImageProject("detected") }, imageBusy === "import" ? "保存中…" : "保存为项目"), h("button", { type: "button", className: "ps-btn", disabled: Boolean(imageBusy), onClick: translateDetectedLayout }, imageBusy === "translate" ? "转换中…" : "使用中文描述")),
                  imageResults["layout-recognize"].translatedState ? h("p", { className: "ps-image-note" }, "已生成中文项目描述，保存项目时将使用中文；原布局提示词保留。") : null,
                  imageResults["layout-recognize"].prepared?.generation?.result?.layoutPrompt ? h("details", null, h("summary", null, "已生成的 MOSS 布局提示词"), h("pre", { className: "ps-output" }, imageResults["layout-recognize"].prepared.generation.result.layoutPrompt)) : null) : null,
                h(LayoutDetectionView, { data: imageResults["layout-recognize"] })) : h("p", { className: "ps-image-note" }, "优先读取 PNG 图片内嵌的 MOSS 布局；其他图片可使用视觉模型识别，发送图片前会请求确认。")),
              h("section", { className: "ps-image-result" }, h("h3", null, "图片内嵌参数"), imageResults.metadata ? h(React.Fragment, null,
                h(ImageMetadataView, { metadata: imageResults.metadata }),
                imageResults.metadata.positive?.length ? h(React.Fragment, null,
                  h("p", { className: "ps-image-note" }, "优先读取工作流中的原始生成尺寸；无法确定时请填写宽度和高度。"),
                  h("div", { className: "ps-row" }, h("label", { className: "ps-field" }, "生成宽度", h("input", { type: "number", min: 16, step: 16, value: importWidth, onChange: (event) => setImportWidth(event.target.value), placeholder: "自动" })), h("label", { className: "ps-field" }, "生成高度", h("input", { type: "number", min: 16, step: 16, value: importHeight, onChange: (event) => setImportHeight(event.target.value), placeholder: "自动" }))),
                  h("label", { className: "ps-toggle" }, h("input", { type: "checkbox", checked: importUseLlm, onChange: (event) => setImportUseLlm(event.target.checked) }), "无布局数据时用模型整理文本"),
                  h("div", { className: "ps-project-actions" }, h("button", { type: "button", className: "ps-btn ps-btn-primary", disabled: Boolean(imageBusy), onClick: importImageProject }, imageBusy === "import" ? "导入中…" : "导入布局为项目"), h("button", { type: "button", className: "ps-btn", onClick: () => { setScene(imageResults.metadata.positive.map((item) => item.text).join(", ")); setResult(null); setImageOpen(false); } }, "应用正向提示词"))) : null) : h("p", { className: "ps-image-note" }, "读取图片中保存的提示词和生成参数。")),
              h("section", { className: "ps-image-result" }, h("h3", null, "图片识别与提示词反推"), h("p", { className: "ps-image-note" }, modelConfig.reverse.type === "wd14" ? "本机 WD14 支持 TAG 模式，无法筛选成人内容；MOSS 模式和成人模式需选择支持图片输入的 LLM。" : "MOSS 模式生成详细布局提示词。发送图片前会请求确认。"), imageResults.reverse ? h(React.Fragment, null,
                h(MetadataField, { label: imageResults.reverse.mode === "moss" ? "MOSS 提示词" : "TAG 提示词", value: imageResults.reverse.text, multiline: true }),
                imageResults.reverse.mode === "moss" ? h("p", { className: "ps-image-note" }, `生成画布：${imageResults.reverse.width} × ${imageResults.reverse.height}。${(imageResults.reverse.warnings || []).join(" ")}`) : null,
                imageResults.reverse.mode === "moss" ? h("button", { type: "button", className: "ps-btn", disabled: Boolean(imageBusy), onClick: () => importImageProject("reverse") }, imageBusy === "import" ? "导入中…" : "导入布局为项目") : h("div", { className: "ps-project-actions" }, h("button", { type: "button", className: "ps-btn", disabled: Boolean(imageBusy), onClick: polishPrompt }, imageBusy === "polish" ? "润色中…" : "润色提示词"), h("button", { type: "button", className: "ps-btn", onClick: () => { setScene(imageResults.reverse.text || (imageResults.reverse.tags || []).map((tag) => tag.en).join(", ")); setSelectedTags([]); setResult(null); setImageOpen(false); } }, "应用反推结果")),
                imageResults.polish ? h(React.Fragment, null, h("pre", { className: "ps-output" }, imageResults.polish.text), h("button", { type: "button", className: "ps-btn", onClick: () => { setScene(imageResults.polish.text); setResult(null); setImageOpen(false); } }, "应用润色结果")) : null) : null),
              null),
            h(Splitter, { className: "ps-split-image", label: "调整图片分析结果栏宽度", panel: ".ps-image-results", min: 330, max: 650, direction: -1, width: widths.image, onChange: (value) => setWidth("image", value) })),
        ) : null,
        modelSettingsOpen ? h("div", { className: "ps-project-overlay ps-model-overlay", onClick: (event) => { if (event.target === event.currentTarget) setModelSettingsOpen(false); } },
          h("section", { ref: modelDialogRef, className: "ps-project-dialog ps-model-dialog", role: "dialog", "aria-modal": "true", "aria-labelledby": "ps-model-title", onClick: (event) => event.stopPropagation() },
            h("div", { className: "ps-project-head" }, h("strong", { id: "ps-model-title" }, "模型设置"), h("button", { type: "button", className: "ps-btn", "aria-label": "关闭模型设置", onClick: () => setModelSettingsOpen(false) }, h(Icon, { name: "close", size: 14 }))),
            h("p", { className: "ps-image-note" }, "使用 DSH 已配置的提供商和凭据。图片识别模型须支持图片输入。"),
            error ? h("div", { className: "ps-error", role: "alert" }, error) : null,
            modelDraft ? ["reverse", "polish"].map((kind) => {
              const choice = modelDraft[kind];
              const label = kind === "reverse" ? "图片识别导入模型" : "项目提示词导出模型";
              const provider = modelCatalog.find((item) => item.id === choice.provider);
              return h("div", { className: "ps-model-row", key: kind },
                h("strong", null, label),
                h("select", { "aria-label": `${label}后端`, value: choice.type, onChange: (event) => setModelDraft((current) => ({ ...current, [kind]: event.target.value === "llm" ? { type: "llm", provider: "", model: "" } : { type: event.target.value } })) },
                  h("option", { value: kind === "reverse" ? "wd14" : "default" }, kind === "reverse" ? "本机 WD14" : "DSH 默认模型"), h("option", { value: "llm" }, "DSH 已配置模型")),
                choice.type === "llm" ? h(React.Fragment, null,
                  h("select", { "aria-label": `${label}提供商`, value: choice.provider, onChange: (event) => setModelDraft((current) => ({ ...current, [kind]: { type: "llm", provider: event.target.value, model: "" } })) }, h("option", { value: "" }, "选择提供商"), modelCatalog.map((item) => h("option", { key: item.id, value: item.id }, item.name))),
                  h("select", { "aria-label": `${label}模型`, value: choice.model, onChange: (event) => setModelDraft((current) => ({ ...current, [kind]: { ...current[kind], model: event.target.value } })) }, h("option", { value: "" }, "选择模型"), (provider?.models || []).filter((item) => kind !== "reverse" || item.inputModalities?.includes("image")).map((item) => h("option", { key: item.id, value: item.id }, item.name)))) : null);
            }) : h("p", { className: "ps-image-note" }, "正在读取模型设置…"),
            h("div", { className: "ps-project-actions" }, h("button", { type: "button", className: "ps-btn", onClick: () => setModelSettingsOpen(false) }, "取消"), h("button", { type: "button", className: "ps-btn ps-btn-primary", disabled: !modelDraft, onClick: saveModelSettings }, "保存模型设置")))) : null,
        collectionOpen ? h("div", { className: "ps-project-overlay", onClick: () => setCollectionOpen(false) },
          h("section", { className: "ps-project-dialog", role: "dialog", "aria-modal": "true", "aria-label": "提示词集", onClick: (event) => event.stopPropagation() },
            h("div", { className: "ps-project-head" }, h("strong", null, "提示词集"), h("button", { type: "button", className: "ps-icon-btn", onClick: () => setCollectionOpen(false), "aria-label": "关闭提示词集" }, h(Icon, { name: "close" }))),
            h("p", { className: "ps-image-note" }, "编辑并保存集合，在提示词编辑器中可将集合条目插入光标位置。"),
            error ? h("div", { className: "ps-error" }, error) : null,
            h("div", { className: "ps-project-list" }, collections.map((item) => h("div", { className: "ps-project-row", key: item.id }, h("button", { type: "button", className: "ps-project-load", onClick: () => openCollection(item.id) }, item.name, h("small", null, `${item.entryCount} 条`))))),
            h("button", { type: "button", className: "ps-btn", onClick: () => { setCollection(null); setCollectionName(""); setCollectionEntries(""); } }, "新建提示词集"),
            h("label", { className: "ps-field" }, "集合名称", h("input", { value: collectionName, onChange: (event) => setCollectionName(event.target.value), placeholder: "输入集合名称" })),
            h("label", { className: "ps-field" }, "提示词条目（以空行分隔）", h(PromptEditor, { rows: 6, value: collectionEntries, onChange: setCollectionEntries, nsfw, categories: boot.categories, label: "提示词条目", placeholder: "每个条目可包含多行文字" })),
            h("div", { className: "ps-project-actions" }, h("button", { type: "button", className: "ps-btn ps-btn-primary", onClick: saveCollection }, "保存集合"), collection ? h("button", { type: "button", className: "ps-btn", onClick: deleteCollection }, "删除集合") : null),
          )) : null,
        projectOpen ? h("div", { className: "ps-project-overlay", onClick: () => setProjectOpen(false) },
          h("section", { className: "ps-project-dialog", role: "dialog", "aria-modal": "true", "aria-label": "项目", onClick: (event) => event.stopPropagation() },
            h("div", { className: "ps-project-head" }, h("strong", null, "项目与示例"), h("button", { type: "button", className: "ps-icon-btn", onClick: () => setProjectOpen(false), "aria-label": "关闭项目" }, h(Icon, { name: "close" }))),
            error ? h("div", { className: "ps-error", role: "alert" }, error) : null,
            saveNotice ? h("div", { className: "ps-image-note", role: "status" }, "项目已保存。") : null,
            h("label", { className: "ps-field" }, h("span", null, "项目名称"), h("input", { value: projectName, onChange: (event) => setProjectName(event.target.value), placeholder: "输入项目名称" })),
            h("div", { className: "ps-project-actions" },
              h("button", { type: "button", className: "ps-btn ps-btn-primary", disabled: projectSaving || busy, onClick: () => saveProject(false) }, projectId ? "保存项目" : "新建项目"),
              projectId ? h("button", { type: "button", className: "ps-btn", disabled: projectSaving || busy, onClick: () => saveProject(true) }, "另存为新项目") : null),
            h("div", { className: "ps-project-list" }, projects.length ? projects.map((project) =>
              h("div", { className: "ps-project-row", key: project.id },
                h("button", { type: "button", className: "ps-project-load", onClick: () => loadProject(project.id) }, project.name, project.builtin ? h("small", null, "内置示例") : null),
                !project.builtin ? h("button", { type: "button", className: "ps-icon-btn", "aria-label": `删除项目 ${project.name}`, onClick: () => deleteProject(project.id) }, h(Icon, { name: "close", size: 14 })) : null)) : h("div", { className: "ps-empty" }, "暂无项目")),
          )) : null,
        h(
          "div",
          { className: "ps-body", style: { "--ps-right-width": `${widths.right}px` } },
          h(
            "main",
            { className: `ps-col ps-col-canvas ps-dock-${inspectorDock}`, style: { "--ps-inspector-height": `${inspectorHeight}px`, "--ps-inspector-width": `${widths.left}px` } },
            h(
              "div",
              { className: "ps-layout-strip", hidden: !layoutsExpanded, id: "ps-layout-templates" },
              layouts.map((item) =>
                h(
                  "button",
                  {
                    key: item.id,
                    type: "button",
                    className: `ps-layout-card${layout?.id === item.id ? " is-active" : ""}`,
                    onClick: () => selectLayout(item),
                    title: item.usage || item.name,
                  },
                  h("span", { className: "ps-layout-thumb" }, h(LayoutThumb, { layout: item })),
                  h("span", { className: "ps-layout-name" }, item.name),
                ),
              ),
            ),
            h(
              "div",
              { className: "ps-canvas-toolbar" },
              h("button", { type: "button", className: "ps-btn", "aria-expanded": layoutsExpanded, "aria-controls": "ps-layout-templates", onClick: () => setLayoutsExpanded(!layoutsExpanded) }, layoutsExpanded ? "收起模板" : "展开模板"),
              h("span", { className: "ps-canvas-title" }, layout ? layout.name : "未选择版式"),
              h("button", { type: "button", className: "ps-btn", "aria-pressed": contentPreview, onClick: () => setContentPreview(!contentPreview), title: "切换画布内容显示" }, contentPreview ? "内容预览：开" : "内容预览：关"),
              h("label", { className: "ps-toggle" }, h("input", { type: "checkbox", checked: comparisonEnabled, onChange: (event) => setComparisonEnabled(event.target.checked) }), "图片结果对照"),
              h("label", { className: "ps-btn ps-btn-primary ps-comparison-upload" }, "导入生成结果", h("input", { type: "file", accept: "image/png,image/jpeg,image/webp", "aria-label": "导入生成结果", onChange: (event) => { const file = event.target.files?.[0]; if (!file) return; if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 20 * 1024 * 1024) { setError("请选择不超过 20 MiB 的 PNG、JPEG 或 WebP 图片。"); event.target.value = ""; return; } setComparisonFile(file); setError(""); event.target.value = ""; } })),
              comparisonFile ? h("span", { className: "ps-image-filename", title: comparisonFile.name }, comparisonFile.name) : null,
              h("button", { type: "button", className: "ps-btn", disabled: !layout, onClick: () => { canvasWrapRef.current?.requestFullscreen?.().catch((reason) => setError(`无法全屏查看：${reason.message || reason}`)); } }, "全屏查看"),
              layout
                ? h(CanvasSizeControls, { layout, onResize: resizeCanvas })
                : null,
              layout
                ? h(
                    "button",
                    { type: "button", className: "ps-icon-btn", title: "重置版式", onClick: () => selectLayout(boot.layouts.find((item) => item.id === layout.id) || layout) },
                    h(Icon, { name: "refresh", size: 14 }),
                  )
                : null,
            ),
            h(
              "div",
              { className: "ps-canvas-wrap", ref: canvasWrapRef, tabIndex: 0, onKeyDown: onCanvasKeyDown, onPointerDown: onCanvasPointerDown, onPointerMove: onCanvasPointerMove, onPointerUp: onCanvasPointerUp, onPointerCancel: onCanvasPointerUp, onLostPointerCapture: onCanvasPointerUp },
              layout
                ? h(
                    "svg",
                    {
                      ref: svgRef,
                      className: "ps-canvas",
                      style: { transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`, cursor: placement ? "crosshair" : undefined },
                      viewBox: `0 0 ${layout.width} ${layout.height}`,
                      preserveAspectRatio: "xMidYMid meet",
                      onPointerMove,
                      onPointerLeave: () => { if (placement) setPlacementBox(null); },
                      onPointerUp,
                      onPointerCancel: onPointerUp,
                      onLostPointerCapture: onPointerUp,
                      onPointerDown: (event) => {
                        if (event.button === 0 && placement) { event.preventDefault(); insertPanel(placement, boxAtPointer(event, placement)); return; }
                        if (event.button === 0 && event.target === svgRef.current) setSelectedId("");
                      },
                    },
                     h("rect", { x: 0, y: 0, width: layout.width, height: layout.height, fill: "#ffffff" }),
                     comparisonEnabled && comparisonUrl ? h("image", { href: comparisonUrl, x: 0, y: 0, width: layout.width, height: layout.height, preserveAspectRatio: "none", pointerEvents: "none" }) : null,
                    panelsInPaintOrder(layout.panels, selectedId).map(({ panel, index }) => {
                      const color = contentPreview ? PREVIEW_COLORS[index % PREVIEW_COLORS.length] : (ROLE_COLOR[panel.role] || ROLE_COLOR.panel);
                      const active = panel.id === selectedId;
                      const boxWidth = Math.max(1, panel.bbox[2] - panel.bbox[0]);
                      const boxHeight = Math.max(1, panel.bbox[3] - panel.bbox[1]);
                       const isText = ["text", "bubble", "caption"].includes(panel.role) && typeof panel.text === "string" && Boolean(panel.text);
                       const previewContent = panelPreviewContent(panel, contentPreview);
                      const padding = Math.min(12, boxWidth / 12, boxHeight / 12);
                      return h(
                        "g",
                         { key: panel.id, className: "ps-panel" },
                          contentPreview && isText ? h("title", null, panel.text) : null,
                        h("rect", {
                          x: panel.bbox[0],
                          y: panel.bbox[1],
                          width: Math.max(1, panel.bbox[2] - panel.bbox[0]),
                          height: Math.max(1, panel.bbox[3] - panel.bbox[1]),
                          rx: 8,
                          fill: `${color}${active ? "33" : "1f"}`,
                          stroke: color,
                          strokeWidth: active ? 5 : 3,
                          strokeDasharray: panel.role === "panel" ? "none" : "14 10",
                          style: { cursor: placement ? "crosshair" : "move" },
                          onPointerDown: (event) => onPanelPointerDown(event, panel, "move"),
                        }),
                             previewContent ? h(FittedPanelText, { panel: { ...panel, text: previewContent.text }, width: boxWidth, height: boxHeight, padding, color: "#172033", placement, onSelect: setSelectedId, wrap: previewContent.wrap }) : contentPreview ? null : h(
                           "text",
                          {
                            x: panel.bbox[0] + 16,
                            y: panel.bbox[1] + 34,
                            fill: color,
                            fontSize: Math.max(20, Math.round(layout.width / 42)),
                            fontWeight: 600,
                            style: { pointerEvents: "none", userSelect: "none" },
                          },
                           `${index + 1} · ${panelRoleLabel(panel)}`,
                         ),
                        active
                          ? ["nw", "ne", "sw", "se"].map((handle) =>
                              h("circle", {
                                key: handle,
                                cx: handle.includes("w") ? panel.bbox[0] : panel.bbox[2],
                                cy: handle.includes("n") ? panel.bbox[1] : panel.bbox[3],
                                r: Math.max(10, Math.round(layout.width / 60)),
                                fill: "#ffffff",
                                stroke: color,
                                strokeWidth: 4,
                                style: {
                                  cursor: placement ? "crosshair" : `${handle}-resize`,
                                },
                                onPointerDown: (event) => onPanelPointerDown(event, panel, handle),
                              }),
                            )
                          : null,
                      );
                    }),
                    placement && placementBox ? h("rect", {
                      "data-placement-preview": placement,
                      x: placementBox[0], y: placementBox[1],
                      width: placementBox[2] - placementBox[0], height: placementBox[3] - placementBox[1],
                      fill: `${ROLE_COLOR[placement] || ROLE_COLOR.panel}55`,
                      stroke: ROLE_COLOR[placement] || ROLE_COLOR.panel,
                      strokeWidth: 4, strokeDasharray: "14 10", pointerEvents: "none",
                    }) : null,
                  )
                : h("div", { className: "ps-empty" }, "选择一个版式"),
              h("button", { type: "button", className: "ps-canvas-exit-fullscreen ps-btn", onPointerDown: (event) => event.stopPropagation(), onClick: () => document.exitFullscreen?.() }, "退出全屏"),
              dockDragging ? ["left", "bottom"].map((dock) => h("div", {
                key: dock, className: `ps-dock-target ps-dock-target-${dock}`,
                onDragOver: (event) => { event.preventDefault(); event.dataTransfer.dropEffect = "move"; },
                onDrop: (event) => { event.preventDefault(); setInspectorDock(dock); setDockDragging(false); },
              }, dock === "left" ? "停靠到画布左侧" : "停靠到画布下方")) : null,
            ),
            h(
              "div",
              { className: "ps-canvas-hint" },
              h("span", null, placement ? `移动鼠标预览${ROLE_LABEL[placement] || "方框"}，点击画布放置；按 Esc 取消。` : comparisonEnabled && !comparisonFile ? "请先导入生成结果，再查看图片结果对照。" : "画面文字始终显示；拖动区域边框可移动，拖角可缩放。滚轮缩放画布，中键拖动画布。"),
              contentPreview && selected?.desc ? h("div", { className: "ps-canvas-description", "aria-label": "选中区域内容预览" }, h("strong", null, `${(layout?.panels.findIndex((panel) => panel.id === selected.id) ?? -1) + 1} · ${panelRoleLabel(selected)}`), h("span", null, selected.desc)) : null,
            ),
            h(
                  "div",
                  { className: "ps-inspector", style: { height: inspectorHeight } },
                  h("div", { className: "ps-dock-bar" },
                    h("span", { className: "ps-dock-grip", draggable: true, title: "拖动到画布左侧或下方", onDragStart: (event) => { event.dataTransfer.setData("text/plain", "prompt-studio-inspector"); event.dataTransfer.effectAllowed = "move"; setDockDragging(true); }, onDragEnd: () => setDockDragging(false) }, "⠿ 分格编辑"),
                    h("button", { type: "button", className: "ps-dock-button", "aria-pressed": inspectorDock === "left", onClick: () => setInspectorDock("left") }, "左侧"),
                    h("button", { type: "button", className: "ps-dock-button", "aria-pressed": inspectorDock === "bottom", onClick: () => setInspectorDock("bottom") }, "下方")),
                  h("div", {
                    className: "ps-inspector-edge ps-inspector-bottom", role: "separator", tabIndex: 0,
                    "aria-label": "调整分格编辑区高度", "aria-orientation": "horizontal",
                    "aria-valuemin": 220, "aria-valuemax": 900, "aria-valuenow": inspectorHeight,
                    title: "拖动边界调整编辑区高度",
                    onPointerDown: (event) => { if (event.button !== 0) return; event.preventDefault(); inspectorDrag.current = { id: event.pointerId, y: event.clientY, height: inspectorHeight }; event.currentTarget.setPointerCapture(event.pointerId); },
                    onPointerMove: (event) => { const drag = inspectorDrag.current; if (drag?.id === event.pointerId) setInspectorHeight(Math.max(220, Math.min(900, Math.round(drag.height + event.clientY - drag.y)))); },
                    onPointerUp: () => { inspectorDrag.current = null; }, onPointerCancel: () => { inspectorDrag.current = null; }, onLostPointerCapture: () => { inspectorDrag.current = null; },
                    onKeyDown: (event) => { if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return; event.preventDefault(); setInspectorHeight((value) => Math.max(220, Math.min(900, value + (event.key === "ArrowDown" ? 20 : -20)))); },
                  }),
                  inspectorDock === "left" ? h("div", {
                    className: "ps-inspector-edge ps-inspector-right", role: "separator", tabIndex: 0,
                    "aria-label": "调整分格编辑区宽度", "aria-orientation": "vertical",
                    "aria-valuemin": 220, "aria-valuemax": 650, "aria-valuenow": widths.left,
                    title: "拖动边界调整编辑区宽度",
                    onPointerDown: (event) => { if (event.button !== 0) return; event.preventDefault(); const panel = event.currentTarget.parentElement, area = panel.parentElement, style = getComputedStyle(area); inspectorDrag.current = { id: event.pointerId, x: event.clientX, width: panel.getBoundingClientRect().width, max: Math.max(220, Math.min(650, area.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 280)) }; event.currentTarget.setPointerCapture(event.pointerId); },
                    onPointerMove: (event) => { const drag = inspectorDrag.current; if (drag?.id === event.pointerId) setWidth("left", Math.max(220, Math.min(drag.max, Math.round(drag.width + event.clientX - drag.x)))); },
                    onPointerUp: () => { inspectorDrag.current = null; }, onPointerCancel: () => { inspectorDrag.current = null; }, onLostPointerCapture: () => { inspectorDrag.current = null; },
                    onKeyDown: (event) => { if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return; event.preventDefault(); const area = event.currentTarget.parentElement.parentElement, style = getComputedStyle(area), max = Math.max(220, Math.min(650, area.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 280)); setWidth("left", Math.max(220, Math.min(max, widths.left + (event.key === "ArrowRight" ? 20 : -20)))); },
                  }) : null,
                  h("div", { className: "ps-insert-tools", role: "group", "aria-label": "插入布局元素" },
                    h("strong", null, "插入方框"),
                    [["panel-separate", "画面分隔"], ["panel-overlap", "重叠背景"], ["character", "人物"], ["object", "物件"], ["text", "文字 / 旁白"]].map(([role, label]) => h("button", { key: role, type: "button", className: "ps-insert-button", "aria-pressed": placement === role, onClick: () => beginPlacement(role) }, h(Icon, { name: "plus", size: 13 }), label))),
                  selected ? h(React.Fragment, null,
                  h(
                    "div",
                    { className: "ps-inspector-head" },
                    h("span", { className: "ps-role", style: { "--ps-role": ROLE_COLOR[selected.role] } }, panelRoleLabel(selected)),
                     h("span", { className: "ps-inspector-id", title: selected.id }, selected.id),
                     h("button", { type: "button", className: "ps-insert-button", onClick: removeSelectedPanel, "aria-label": "删除当前方框" }, "删除"),
                    h(
                      "div",
                      { className: "ps-bbox" },
                      ["x", "y", "w", "h"].map((key, index) =>
                        h(
                          "label",
                          { key },
                          key.toUpperCase(),
                          h("input", {
                            type: "number",
                            value:
                              index === 0
                                ? selected.bbox[0]
                                : index === 1
                                  ? selected.bbox[1]
                                  : index === 2
                                    ? selected.bbox[2] - selected.bbox[0]
                                    : selected.bbox[3] - selected.bbox[1],
                            onChange: (event) => {
                              const value = Number(event.target.value) || 0;
                              const box = [...selected.bbox];
                              if (index === 0) box[0] = value;
                              if (index === 1) box[1] = value;
                              if (index === 2) box[2] = box[0] + value;
                              if (index === 3) box[3] = box[1] + value;
                              updatePanel(selected.id, { bbox: clampBox(box, layout.width, layout.height) });
                            },
                          }),
                        ),
                      ),
                    ),
                  ),
                  contentBoxType(selected) ? h("label", { className: "ps-field" }, "方框类型", h("select", { "aria-label": "方框类型", value: contentBoxType(selected), onChange: (event) => { const patch = contentBoxTypePatch(selected, event.target.value); if (patch) updatePanel(selected.id, patch); } }, h("option", { value: "legacy" }, "分格"), h("option", { value: "separate" }, "画面分隔"), h("option", { value: "overlap" }, "重叠背景"), h("option", { value: "object" }, "物件"))) : null,
                  selected.role === "panel" && selected.sceneMode ? h("p", { className: "ps-image-note" }, selected.sceneMode === "separate" ? "该区域表示独立画面，背景与相邻画面分隔；人物可以跨越边界。" : "该区域表示可与其他区域重叠的背景，不创建画面分隔。") : null,
                  h(PromptEditor, {
                    className: "ps-desc",
                    rows: 6,
                    value: selected.desc || "",
                    nsfw,
                    categories: boot.categories,
                    label: "分格描述",
                    placeholder: "这个分格要画什么",
                    onChange: (value) => updatePanel(selected.id, { desc: value }),
                  }),
                  selected.role === "text" || selected.role === "bubble" || selected.role === "caption" || typeof selected.text === "string"
                     ? h(React.Fragment, null, h("textarea", {
                         className: "ps-text-input",
                         rows: 2,
                        value: selected.text || "",
                        placeholder: "标题、竖排文字或旁白内容",
                        "aria-label": "方框文字",
                        onChange: (event) => updatePanel(selected.id, { text: event.target.value }),
                       }),
                        ["text", "bubble", "caption"].includes(selected.role) ? h("div", { className: "ps-text-settings" },
                         h("label", { className: "ps-field" }, "书写方向", h("select", {
                           value: textWritingMode(selected), onChange: (event) => updatePanel(selected.id, { writingMode: event.target.value }),
                         }, [["horizontal", "横排"], ["vertical", "竖排"]].map(([value, label]) => h("option", { key: value, value }, label)))),
                         h("label", { className: "ps-field" }, "文字对齐", h("select", {
                           value: textAlignment(selected), onChange: (event) => updatePanel(selected.id, { textAlign: event.target.value }),
                         }, [["left", "左对齐"], ["center", "居中"], ["right", "右对齐"]].map(([value, label]) => h("option", { key: value, value }, label)))),
                          h("label", { className: "ps-field" }, "字体外观预设", h("select", {
                            value: !selected.fontFamily || (boot.textStylePresets || []).some((item) => item.value === selected.fontFamily) ? (selected.fontFamily || "") : "__custom__",
                            onChange: (event) => { if (event.target.value !== "__custom__") updatePanel(selected.id, { fontFamily: event.target.value }); else event.currentTarget.parentElement.parentElement.querySelector('input[aria-label="字体外观描述"]')?.focus(); },
                          }, h("option", { value: "" }, "不指定"), (boot.textStylePresets || []).map((item) => h("option", { key: item.value, value: item.value }, item.label)), h("option", { value: "__custom__" }, "自定义描述"))),
                          h("label", { className: "ps-field" }, "字体外观描述", h("input", {
                             type: "text", maxLength: 512, "aria-label": "字体外观描述", value: typeof selected.fontFamily === "string" ? selected.fontFamily : "", placeholder: "描述生成文字的外观，例如金色手写书法",
                            onChange: (event) => updatePanel(selected.id, { fontFamily: event.target.value }),
                          }))) : null)
                    : null)
                  : h("div", { className: "ps-inspector-empty" }, "选择画布中的方框进行编辑"),
                ),
            h(
              "button",
              { type: "button", className: "ps-link", onClick: () => setShowAllPanels(!showAllPanels) },
              showAllPanels ? "收起分格列表" : `展开全部分格（${panelCount}）`,
            ),
            showAllPanels && layout
              ? h(
                  "div",
                  { className: "ps-panel-list" },
                  layout.panels.map((panel, index) =>
                    h(
                      "button",
                      {
                        key: panel.id,
                        type: "button",
                        className: `ps-panel-row${panel.id === selectedId ? " is-active" : ""}`,
                        onClick: () => setSelectedId(panel.id),
                      },
                      h("span", { className: "ps-panel-index" }, index + 1),
                       h("span", { className: "ps-role", style: { "--ps-role": ROLE_COLOR[panel.role] } }, panelRoleLabel(panel)),
                      h("span", { className: "ps-panel-desc" }, panel.desc || "未填写描述"),
                    ),
                  ),
                )
              : null,
          ),
          h(Splitter, { className: "ps-split-right", label: "调整输出栏宽度", panel: ".ps-col-output", min: 310, max: 650, direction: -1, width: widths.right, onChange: (value) => setWidth("right", value) }),
          h(
             "aside",
             { className: "ps-col ps-col-output" },
            h(
              "section",
              { className: "ps-section ps-section-first" },
              h("div", { className: "ps-section-title" }, "目标模型"),
              characters.length ? h("div", { className: "ps-section" }, h("div", { className: "ps-section-title" }, "项目角色"), characters.map((character) => h("div", { key: character.en, className: "ps-character" }, h("span", { className: "ps-character-main" }, character.zh || character.en), h("button", { type: "button", className: "ps-icon-btn", onClick: () => setCharacters((current) => current.filter((item) => item.en !== character.en)), "aria-label": `移除角色 ${character.zh || character.en}` }, h(Icon, { name: "close", size: 13 }))))) : null,
              h(
                "div",
                { className: "ps-targets" },
                TARGETS.map((item) =>
                  h(
                    "button",
                    {
                      key: item,
                      type: "button",
                      className: `ps-target${target === item ? " is-active" : ""}`,
                      onClick: () => setTarget(item),
                    },
                    item,
                  ),
                ),
              ),
              h(
                "div",
                { className: "ps-field" },
                h("label", null, "画风"),
                h(
                  "select",
                  { value: visibleStyle, onChange: (event) => setStyle(event.target.value), "aria-label": "画风" },
                  ordinaryStyles.map((item) => h("option", { key: item.tag, value: item.tag }, `${item.zh} · ${item.tag}`)),
                  ordinaryStyles.some((item) => item.tag === "anime style") ? null : h("option", { value: "anime style" }, "动漫风格 · anime style"),
                  target === "MOSS" && mossPresets.length ? h("optgroup", { label: "MOSS 画风预设" }, mossPresets.map((item) => h("option", { key: item.tag, value: item.tag }, item.zh))) : null,
                  !ordinaryStyles.some((item) => item.tag === visibleStyle) && !mossPresets.some((item) => item.tag === visibleStyle) && visibleStyle !== "anime style" ? h("option", { value: visibleStyle }, visibleStyle.startsWith("moss-custom:") ? "自定义 MOSS 画风" : visibleStyle) : null,
                ),
                selectedPreset ? h("div", { className: "ps-image-note" }, h("strong", null, selectedPreset.zh), h("pre", { className: "ps-output" }, selectedPreset.prompt)) : null,
              ),
              h(
                "div",
                { className: "ps-field" },
                h("label", null, "场景与叙事"),
                h(PromptEditor, {
                  rows: 3,
                  value: scene,
                  nsfw,
                  categories: boot.categories,
                  label: "场景与叙事",
                  placeholder: "例如：黄昏的神社石阶，风吹动裙摆，人物回头看向镜头。",
                  onChange: setScene,
                }),
              ),
              h(
                "div",
                { className: "ps-row" },
                h(
                  "div",
                  { className: "ps-field" },
                  h("label", null, "密度"),
                  h(
                    "select",
                    { value: density, onChange: (event) => setDensity(event.target.value) },
                    h("option", { value: "compact" }, "精简"),
                    h("option", { value: "normal" }, "标准"),
                    h("option", { value: "complex" }, "复杂"),
                  ),
                ),
                h(
                  "div",
                  { className: "ps-field" },
                  h("label", null, "负向强度"),
                  h(
                    "select",
                    { value: negative, onChange: (event) => setNegative(event.target.value) },
                    h("option", { value: "full" }, "完整"),
                    h("option", { value: "simple" }, "精简"),
                    h("option", { value: "off" }, "关闭"),
                  ),
                ),
              ),
              h(
                "label",
                { className: "ps-toggle" },
                h("input", { type: "checkbox", checked: nsfw, onChange: (event) => setNsfw(event.target.checked) }),
                h("span", null, "允许成人内容"),
              ),
            ),
            error
              ? h("div", { className: "ps-error" }, error, h("button", { type: "button", className: "ps-clear", onClick: () => setError("") }, h(Icon, { name: "close", size: 12 })))
              : null,
            h(
              "section",
              { className: "ps-section" },
              h(
                "div",
                { className: "ps-result-head" },
                h("div", { className: "ps-tabs" },
                  [
                    ["positive", "正向"],
                    ["negative", "负向"],
                    ["layout", "MOSS 布局"],
                    ["checks", "检查"],
                  ].map(([key, label]) =>
                    h(
                      "button",
                      {
                        key,
                        type: "button",
                        className: `ps-tab${tab === key ? " is-active" : ""}`,
                        onClick: () => setTab(key),
                      },
                      label,
                    ),
                  ),
                ),
                result && currentText
                  ? h(
                      "button",
                      { type: "button", className: "ps-icon-btn", onClick: () => copy(tab, currentText), title: "复制" },
                      h(Icon, { name: copied === tab ? "check" : "copy", size: 14 }),
                    )
                  : null,
              ),
              visibleHistory.length ? h("label", { className: "ps-field" }, h("span", null, "提示词历史"), h("select", { value: String(result ? displayedHistoryIndex : -1), onChange: (event) => { const entry = visibleHistory[Number(event.target.value)]; if (entry) showGeneration(entry); } }, h("option", { value: "-1" }, "选择历史记录"), visibleHistory.map((entry, index) => h("option", { key: index, value: String(index) }, `${index + 1}. ${entry.source === "import" ? "图片导入" : "生成"}${entry.createdAt ? ` · ${new Date(entry.createdAt).toLocaleString()}` : " · 旧记录"}`)))) : null,
              result && displayedGeneration && displayedGeneration.request !== currentRequest ? h("p", { className: "ps-image-note" }, "当前显示的提示词与当前项目内容可能不同。") : null,
              !result
                ? h("div", { className: "ps-empty ps-empty-result" }, "设置参数后点击「生成提示词」", generation ? h("button", { type: "button", className: "ps-btn", onClick: () => showGeneration(generation) }, "查看上次生成结果") : null)
                : tab === "checks"
                  ? h(
                      "div",
                      { className: "ps-checks" },
                      result.notes.length
                        ? result.notes.map((note, index) =>
                            h("div", { key: index, className: `ps-check ps-check-${note.level}` }, note.message),
                          )
                        : h("div", { className: "ps-check ps-check-ok" }, h(Icon, { name: "check", size: 14 }), "没有发现问题"),
                    )
                  : h("pre", { className: "ps-output" }, currentText || "当前目标不输出这一项。"),
            ),
            h(
              "section",
              { className: "ps-section" },
              h("div", { className: "ps-section-title" }, "导出"),
              h(
                "div",
                { className: "ps-export" },
                [
                  ["txt", "TXT"],
                  ["json", "JSON"],
                  ["markdown", "Markdown"],
                  ["moss", "MOSS 布局"],
                ].map(([format, label]) =>
                  h(
                    "button",
                    {
                      key: format,
                      type: "button",
                      className: "ps-btn",
                      disabled: busy || (format === "moss" && !result?.layoutPrompt),
                      onClick: () => exportAs(format),
                    },
                    h(Icon, { name: "download", size: 14 }),
                    label,
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    }

    function SidebarIcon({ size }) {
      return h("span", { className: "ps-sidebar-icon" }, h(Icon, { name: "layout", size: typeof size === "number" ? size : 20 }));
    }

    const CSS = `
.ps-root{position:relative;display:flex;flex-direction:column;height:100%;min-height:0;color:inherit;font-size:13px;line-height:1.5;background:transparent}
.ps-center{align-items:center;justify-content:center}
.ps-header{display:flex;align-items:center;flex-wrap:wrap;gap:10px 12px;padding:10px 18px;border-bottom:1px solid rgba(128,128,128,.22);flex:0 0 auto}
.ps-brand{display:flex;align-items:center;gap:10px;min-width:190px}
.ps-logo{display:grid;place-items:center;width:34px;height:34px;border-radius:9px;background:linear-gradient(140deg,#5b8cff,#8b5cf6);color:#fff;flex:0 0 auto}
.ps-title{font-size:15px;font-weight:650;letter-spacing:.01em}
.ps-sub{font-size:11px;opacity:.55;margin-top:1px}
.ps-modes{display:flex;gap:2px;padding:3px;border-radius:10px;background:rgba(128,128,128,.1)}
.ps-mode{border:0;background:transparent;color:inherit;font:inherit;padding:6px 14px;border-radius:8px;cursor:pointer;opacity:.7;white-space:nowrap}
.ps-mode:hover{opacity:1;background:rgba(128,128,128,.1)}
.ps-mode.is-active{background:rgba(128,128,128,.2);opacity:1;font-weight:600}
.ps-header-actions{display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-left:auto}
.ps-meta{font-size:11px;opacity:.5;white-space:nowrap}
.ps-project-overlay{position:fixed;inset:0;z-index:1000;display:grid;place-items:center;padding:20px;background:rgba(0,0,0,.45)}
.ps-conflict-dialog{display:flex;flex-direction:column;gap:10px;width:min(700px,100%);max-height:calc(100dvh - 40px);overflow:auto;box-sizing:border-box;padding:18px;border-radius:12px;background:var(--background,#fff);color:var(--foreground,#222)}.ps-conflict-header{display:flex;align-items:center;justify-content:space-between;gap:12px}.ps-conflict-card{min-width:0;margin:0 0 10px;padding:12px;border:1px solid rgba(128,128,128,.3);border-radius:8px;overflow-wrap:anywhere}.ps-conflict-card p{white-space:pre-wrap}.ps-conflict-option{display:flex;align-items:flex-start;gap:8px;padding:4px 0}.ps-conflict-custom{box-sizing:border-box;width:100%;padding:7px;border:1px solid rgba(128,128,128,.35);border-radius:6px;background:transparent;color:inherit;font:inherit}.ps-conflict-error{color:#c03c3c}
.ps-project-dialog{width:min(480px,100%);max-height:min(700px,85vh);overflow:auto;box-sizing:border-box;display:flex;flex-direction:column;gap:12px;padding:18px;border:1px solid rgba(128,128,128,.3);border-radius:12px;background:var(--background,#fff);color:var(--foreground,#222);box-shadow:0 12px 40px rgba(0,0,0,.25)}
.ps-project-head,.ps-project-actions,.ps-project-row{display:flex;align-items:center;gap:8px}.ps-project-head{justify-content:space-between}.ps-project-list{overflow:auto;display:flex;flex-direction:column;gap:4px}.ps-project-row{border-bottom:1px solid rgba(128,128,128,.15)}.ps-project-load{flex:1;text-align:left;border:0;background:transparent;color:inherit;font:inherit;padding:8px;cursor:pointer}.ps-project-load:hover{background:rgba(128,128,128,.1)}.ps-project-load small{margin-left:8px;opacity:.55}
.ps-collection-entry{display:flex;align-items:flex-start;gap:8px;padding:6px;white-space:pre-wrap;overflow-wrap:anywhere}.ps-collection-text{flex:1;white-space:pre-wrap;overflow-wrap:anywhere}
.ps-project-actions{flex-wrap:wrap}.ps-preview-image{display:block;max-width:100%;max-height:50vh;object-fit:contain;align-self:center}
.ps-image-workspace{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;min-width:0;min-height:0;background:var(--background,#fff);color:var(--foreground,#222);font-size:13px;line-height:1.5}
.ps-image-head{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:16px 24px;border-bottom:1px solid rgba(128,128,128,.22)}
.ps-image-head strong{font-size:18px}.ps-image-head .ps-sub{font-size:12px}
.ps-image-toolbar{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:12px 24px;border-bottom:1px solid rgba(128,128,128,.18)}
.ps-image-reverse-controls,.ps-reverse-mode{display:flex;align-items:center;gap:8px}.ps-reverse-mode{white-space:nowrap}.ps-reverse-mode select{border:1px solid rgba(128,128,128,.3);border-radius:7px;background:var(--background,#fff);color:inherit;font:inherit;padding:6px 8px}.ps-image-reverse-controls .ps-toggle{white-space:nowrap}
.ps-image-upload{display:flex;align-items:center;gap:8px;font-weight:600}.ps-image-upload input{max-width:225px;font:inherit;font-weight:400}.ps-image-upload input::file-selector-button{border:1px solid #5b8cff;border-radius:8px;background:#5b8cff;color:#fff;font:inherit;font-weight:600;padding:7px 12px;margin-right:8px;cursor:pointer}.ps-image-upload input:disabled::file-selector-button{opacity:.5;cursor:not-allowed}.ps-image-filename{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:.6;flex:1}
.ps-image-error{margin:10px 24px 0}.ps-image-body{display:grid;grid-template-columns:minmax(0,1fr) minmax(330px,min(var(--ps-image-width,420px),calc(100% - 280px)));flex:1;min-height:0}
.ps-image-visuals{grid-column:1;grid-row:1}.ps-image-results{grid-column:2;grid-row:1}
.ps-model-overlay{z-index:1100;overscroll-behavior:contain}.ps-model-dialog{width:min(560px,100%);max-height:calc(100dvh - 32px);overscroll-behavior:contain}.ps-model-row{display:grid;grid-template-columns:1fr;gap:8px;padding:12px;border:1px solid rgba(128,128,128,.2);border-radius:10px}.ps-model-row select{width:100%;min-width:0;padding:8px;border:1px solid rgba(128,128,128,.3);border-radius:6px;background:var(--background,#fff);color:inherit;font:inherit}.ps-llm-toggle{display:flex;align-items:center;gap:8px;padding:7px 10px;border:1px solid rgba(91,140,255,.45);border-radius:8px;background:rgba(91,140,255,.1);font-weight:600;cursor:pointer;white-space:nowrap}.ps-llm-toggle input{accent-color:#5b8cff}
.ps-image-visuals{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));align-items:start;gap:16px;min-height:0;overflow:auto;padding:20px 24px}
.ps-image-visuals.ps-preview-right-compact{grid-template-columns:minmax(0,1fr) minmax(160px,200px)}.ps-image-visuals.ps-preview-left-compact{grid-template-columns:minmax(160px,200px) minmax(0,1fr)}
.ps-preview-column{display:flex;flex-direction:column;gap:16px;min-width:0;min-height:72px}.ps-preview-column.is-dragging{outline:2px dashed #5b8cff;outline-offset:4px;border-radius:8px}.ps-preview-empty{display:grid;place-items:center;min-height:72px;border:1px dashed #5b8cff;border-radius:8px;color:#5b8cff;font-size:12px}
.ps-image-panel{display:flex;flex-direction:column;gap:9px;min-width:0}.ps-image-panel-title{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:650}.ps-image-panel-title strong{flex:1;min-width:0}.ps-preview-grip{display:inline-grid;place-items:center;min-width:32px;min-height:32px;border:1px solid rgba(128,128,128,.4);border-radius:6px;cursor:grab;touch-action:none;font-size:20px;user-select:none}.ps-preview-grip:active{cursor:grabbing}.ps-preview-toggle{flex:none}.ps-preview-image{position:relative;display:flex;align-items:center;justify-content:center;align-self:stretch;width:100%;padding:0;border:0;background:transparent;cursor:zoom-in}.ps-preview-image span{position:absolute;right:8px;bottom:8px;padding:3px 8px;border-radius:6px;background:rgba(0,0,0,.7);color:#fff;font-size:12px}
.ps-image-lightbox{position:fixed;inset:0;z-index:1100;display:grid;place-items:center;padding:16px;background:rgba(0,0,0,.8)}.ps-image-lightbox-dialog{display:flex;flex-direction:column;width:min(96vw,1400px);height:90vh;min-height:0;border-radius:10px;background:var(--background,#fff);color:var(--foreground,#222)}.ps-image-lightbox-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 14px}.ps-image-lightbox-stage{flex:1;min-height:0;overflow:auto;text-align:center}.ps-image-lightbox-stage img{display:block;max-width:none;min-height:0;height:auto;margin:0 auto}
.ps-image-stage{display:flex;align-items:center;justify-content:center;flex:1;min-height:260px;overflow:hidden;border:1px solid rgba(128,128,128,.2);border-radius:10px;background:rgba(128,128,128,.08)}
.ps-image-stage img{display:block;width:100%;height:100%;max-height:calc(100vh - 260px);object-fit:contain}.ps-image-note{margin:0;font-size:12px;line-height:1.55;opacity:.65}
.ps-image-results{min-height:0;overflow:auto;padding:20px;border-left:1px solid rgba(128,128,128,.18)}.ps-image-result{display:flex;flex-direction:column;align-items:flex-start;gap:10px;padding:0 0 18px;margin-bottom:18px;border-bottom:1px solid rgba(128,128,128,.18)}
.ps-image-result h3{font-size:14px;margin:0}.ps-image-result .ps-output{box-sizing:border-box;width:100%;max-height:32vh}.ps-image-result>.ps-metadata-field{width:100%}
.ps-metadata{width:100%;min-width:0;display:flex;flex-direction:column;gap:14px}.ps-metadata-group{display:flex;flex-direction:column;gap:8px;min-width:0;padding:12px;border:1px solid rgba(128,128,128,.2);border-radius:8px;background:rgba(128,128,128,.035)}
.ps-metadata-group h4{font-size:13px;margin:0 0 2px}.ps-metadata-entry,.ps-metadata-list{display:flex;flex-direction:column;gap:7px;min-width:0}.ps-metadata-entry+.ps-metadata-entry{padding-top:10px;border-top:1px solid rgba(128,128,128,.16)}.ps-metadata-entry-title{font-size:12px;font-weight:600;overflow-wrap:anywhere}.ps-metadata-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;min-width:0}.ps-metadata-field{min-width:0;font-size:12px}.ps-metadata-field>span{font-size:11px;opacity:.72;overflow-wrap:anywhere}.ps-metadata-field textarea{max-height:240px;line-height:1.5;overflow-wrap:anywhere}.ps-metadata-field input,.ps-metadata-field textarea{background:rgba(128,128,128,.055)}
.ps-metadata-copy{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px}.ps-metadata-copy .ps-btn{padding:4px 8px}.ps-metadata-copy [role=status]{opacity:.75}
@media(max-width:1000px){.ps-image-body{grid-template-columns:minmax(0,1fr);grid-auto-rows:max-content;overflow:auto}.ps-image-visuals{grid-column:1;grid-row:auto;min-height:0;overflow:visible}.ps-image-results{grid-column:1;grid-row:auto;overflow:visible;border-left:0;border-top:1px solid rgba(128,128,128,.18)}.ps-split-image{display:none!important}}
@media(max-width:650px){.ps-image-head,.ps-image-toolbar{padding:12px}.ps-image-visuals,.ps-image-visuals.ps-preview-right-compact,.ps-image-visuals.ps-preview-left-compact{grid-template-columns:minmax(0,1fr);grid-auto-rows:max-content;padding:12px}.ps-image-stage img{max-height:55vh}.ps-image-results{padding:12px}.ps-image-filename{flex-basis:100%}}
.ps-btn{display:inline-flex;align-items:center;gap:6px;border:1px solid rgba(128,128,128,.3);background:transparent;color:inherit;font:inherit;padding:6px 11px;border-radius:8px;cursor:pointer;white-space:nowrap}
.ps-btn:hover:not(:disabled){background:rgba(128,128,128,.12)}
.ps-btn:disabled{opacity:.4;cursor:not-allowed}
.ps-btn-primary{background:#5b8cff;border-color:#5b8cff;color:#fff;font-weight:600}
.ps-btn-primary:hover:not(:disabled){background:#4a7bf0}
.ps-comparison-upload{position:relative;overflow:hidden;cursor:pointer;display:inline-flex;align-items:center}.ps-comparison-upload input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer}.ps-comparison-upload:focus-within{outline:2px solid #5b8cff;outline-offset:2px}
.ps-body{display:grid;grid-template-columns:minmax(0,1fr) minmax(310px,min(var(--ps-right-width,370px),calc(100% - 280px)));flex:1 1 auto;min-height:0}
.ps-col-canvas{grid-column:1;grid-row:1}.ps-col-output{grid-column:2;grid-row:1}
.ps-splitter{position:relative;z-index:2;grid-row:1;width:12px;cursor:col-resize;touch-action:none;outline:none}
.ps-splitter::after{content:"";position:absolute;top:0;bottom:0;left:5px;width:2px;background:transparent}
.ps-splitter:hover::after,.ps-splitter:focus-visible::after{background:#5b8cff}
.ps-split-right{grid-column:2;justify-self:start;transform:translateX(-50%)}
.ps-split-image{grid-column:2;justify-self:start;transform:translateX(-50%)}
.ps-col{min-height:0;overflow-y:auto;padding:14px;display:flex;flex-direction:column;gap:12px}
.ps-col-output{border-left:1px solid rgba(128,128,128,.18)}
.ps-col-canvas{overflow-x:hidden;overflow-y:auto;padding:12px 16px;gap:8px}
.ps-search{display:flex;align-items:center;gap:7px;padding:7px 9px;border:1px solid rgba(128,128,128,.28);border-radius:9px;background:rgba(128,128,128,.05);flex:0 0 auto}
.ps-search input{border:0;outline:0;background:transparent;color:inherit;font:inherit;flex:1;min-width:0}
.ps-search-small{margin-top:2px}
.ps-clear{border:0;background:transparent;color:inherit;opacity:.6;cursor:pointer;display:grid;place-items:center;padding:2px}
.ps-clear:hover{opacity:1}
.ps-chips{display:flex;flex-wrap:wrap;gap:4px;flex:0 0 auto}
.ps-chip{border:1px solid rgba(128,128,128,.24);background:transparent;color:inherit;font:inherit;font-size:11px;padding:2px 8px;border-radius:99px;cursor:pointer;opacity:.72}
.ps-chip:hover{opacity:1}
.ps-chip.is-active{background:rgba(91,140,255,.18);border-color:rgba(91,140,255,.55);color:#5b8cff;opacity:1}
.ps-toggle{display:flex;align-items:center;gap:7px;font-size:12px;opacity:.75;cursor:pointer;flex:0 0 auto}
.ps-toggle input{accent-color:#5b8cff}
.ps-tag-list{display:flex;flex-direction:column;gap:2px;max-height:34vh;overflow-y:auto;margin:0 -4px;padding:0 4px;flex:0 0 auto}
.ps-tag{display:flex;align-items:center;gap:8px;border:0;background:transparent;color:inherit;font:inherit;text-align:left;padding:5px 7px;border-radius:7px;cursor:pointer}
.ps-tag:hover{background:rgba(128,128,128,.12)}
.ps-tag-main{display:flex;flex-direction:column;min-width:0;flex:1}
.ps-tag-zh{font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ps-tag-en{font-size:10.5px;opacity:.45;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.ps-tag-cat{font-size:10px;opacity:.5;border:1px solid rgba(128,128,128,.24);border-radius:99px;padding:0 5px;flex:0 0 auto}
.ps-section{display:flex;flex-direction:column;gap:8px;padding-top:12px;border-top:1px solid rgba(128,128,128,.16)}
.ps-section-first{border-top:0;padding-top:0}
.ps-section-title{display:flex;align-items:center;justify-content:space-between;font-size:11px;font-weight:650;letter-spacing:.06em;opacity:.55;text-transform:uppercase}
.ps-selected{display:flex;flex-wrap:wrap;gap:5px}
.ps-selected-tag{display:inline-flex;align-items:center;gap:4px;background:rgba(91,140,255,.13);border:1px solid rgba(91,140,255,.3);border-radius:7px;padding:2px 4px 2px 7px;max-width:100%}
.ps-selected-name{font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:120px}
.ps-weight{width:42px;border:0;background:rgba(128,128,128,.12);color:inherit;font:inherit;font-size:11px;border-radius:4px;padding:1px 2px;text-align:center}
.ps-selected-remove{border:0;background:transparent;color:inherit;opacity:.55;cursor:pointer;display:grid;place-items:center;padding:1px}
.ps-selected-remove:hover{opacity:1}
.ps-character{display:flex;align-items:center;gap:8px;padding:5px 6px;border-radius:8px;background:rgba(128,128,128,.07)}
.ps-avatar{display:grid;place-items:center;width:26px;height:26px;border-radius:50%;background:rgba(255,138,76,.18);color:#ff8a4c;flex:0 0 auto}
.ps-character-main{min-width:0;flex:1}
.ps-character-name{font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ps-character-en{font-size:10.5px;opacity:.45;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ps-icon-btn{display:grid;place-items:center;width:26px;height:26px;border:1px solid transparent;border-radius:7px;background:transparent;color:inherit;opacity:.6;cursor:pointer;flex:0 0 auto}
.ps-icon-btn:hover{opacity:1;background:rgba(128,128,128,.14)}
.ps-char-results{display:flex;flex-direction:column;gap:1px;max-height:180px;overflow-y:auto;border:1px solid rgba(128,128,128,.18);border-radius:8px;padding:3px}
.ps-char-result{display:flex;justify-content:space-between;gap:8px;border:0;background:transparent;color:inherit;font:inherit;text-align:left;padding:5px 7px;border-radius:6px;cursor:pointer}
.ps-char-result:hover{background:rgba(128,128,128,.12)}
.ps-char-result small{opacity:.45;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px}
.ps-empty{font-size:12px;opacity:.4;padding:10px 4px;text-align:center}
.ps-layout-strip{display:flex;gap:8px;overflow-x:auto;flex:0 0 auto;padding-bottom:4px}
.ps-layout-strip[hidden]{display:none}
.ps-layout-card{display:flex;flex-direction:column;align-items:center;gap:5px;border:1px solid rgba(128,128,128,.22);background:transparent;color:inherit;font:inherit;padding:7px;border-radius:9px;cursor:pointer;flex:0 0 auto;width:88px}
.ps-layout-card:hover{background:rgba(128,128,128,.08)}
.ps-layout-card.is-active{border-color:#5b8cff;background:rgba(91,140,255,.1)}
.ps-layout-thumb{display:block;width:52px;height:62px}
.ps-thumb{width:100%;height:100%;background:#fff;border-radius:4px}
.ps-layout-name{font-size:10.5px;opacity:.7;max-width:74px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ps-canvas-toolbar{display:flex;align-items:center;flex-wrap:wrap;gap:10px;flex:0 0 auto;min-height:30px}
.ps-canvas-description{display:flex;gap:8px;align-items:flex-start;max-height:110px;overflow:auto;margin:8px 0 2px;padding:8px 10px;border:1px solid rgba(128,128,128,.25);border-radius:7px;background:var(--background,#fff);color:var(--foreground,#222);font-size:13px;line-height:1.5;text-align:left;overflow-wrap:anywhere}.ps-canvas-description strong{flex:none;white-space:nowrap}.ps-canvas-description span{white-space:pre-wrap}
.ps-canvas-title{font-size:12px;font-weight:600;opacity:.8}
.ps-size{display:flex;align-items:center;gap:5px;margin-left:auto;font-size:11px;opacity:.65}
.ps-size label{display:flex;align-items:center;gap:3px}
.ps-size input{width:56px;border:1px solid rgba(128,128,128,.24);border-radius:5px;background:transparent;color:inherit;font:inherit;font-size:11px;padding:2px 4px}
.ps-ratios{display:inline-flex;flex-wrap:wrap;gap:4px}.ps-ratios .ps-btn{padding:6px 7px}.ps-ratios .ps-btn[aria-pressed=true]{color:#5b8cff;border-color:#5b8cff;background:rgba(91,140,255,.1)}
.ps-canvas-wrap{position:relative;flex:1 1 auto;min-height:180px;display:flex;align-items:center;justify-content:center;background:rgba(128,128,128,.06);border:1px solid rgba(128,128,128,.16);border-radius:10px;padding:12px;overflow:hidden}
.ps-canvas-wrap:fullscreen{width:100vw;height:100vh;box-sizing:border-box;background:#0e1421;padding:24px;border:0;border-radius:0}
.ps-canvas-exit-fullscreen{display:none;position:absolute;top:12px;right:12px;z-index:2;background:#243044;color:#fff}
.ps-canvas-wrap:fullscreen .ps-canvas-exit-fullscreen{display:block}
.ps-canvas{max-width:100%;max-height:100%;width:auto;height:auto;display:block;border-radius:4px;box-shadow:0 6px 24px rgba(0,0,0,.16);touch-action:none;user-select:none}
.ps-canvas-hint{font-size:11px;text-align:center;flex:0 0 auto}.ps-canvas-hint>span{opacity:.6}
.ps-inspector{position:relative;box-sizing:border-box;display:flex;flex-direction:column;gap:7px;padding:9px 10px;border:1px solid rgba(128,128,128,.18);border-radius:9px;background:rgba(128,128,128,.04);flex:0 0 auto;min-height:min-content}
.ps-insert-tools{display:flex;align-items:center;flex-wrap:wrap;gap:5px;flex:0 0 auto}.ps-insert-tools strong{font-size:11px;margin-right:3px}.ps-insert-button{display:inline-flex;align-items:center;gap:3px;border:1px solid rgba(91,140,255,.5);border-radius:6px;background:rgba(91,140,255,.1);color:inherit;font:inherit;font-size:11px;padding:4px 7px;cursor:pointer}.ps-insert-button:hover{background:rgba(91,140,255,.2)}.ps-insert-button[aria-pressed="true"]{background:#416fe0;color:#fff;border-color:#416fe0}.ps-insert-button:focus-visible{outline:2px solid #5b8cff;outline-offset:1px}
.ps-dock-bar{display:flex;align-items:center;gap:4px;min-width:0}.ps-dock-grip{flex:1;cursor:grab;font-size:11px;opacity:.7;user-select:none}.ps-dock-grip:active{cursor:grabbing}.ps-dock-button{border:1px solid rgba(128,128,128,.24);border-radius:5px;background:transparent;color:inherit;font:inherit;font-size:11px;padding:3px 6px;cursor:pointer}.ps-dock-button[aria-pressed=true]{color:#5b8cff;border-color:#5b8cff;background:rgba(91,140,255,.1)}.ps-dock-button:focus-visible{outline:2px solid #5b8cff;outline-offset:1px}
.ps-dock-target{position:absolute;z-index:5;display:grid;place-items:center;background:rgba(91,140,255,.22);border:2px dashed #5b8cff;border-radius:8px;color:#315fcb;font-size:12px;font-weight:600;box-sizing:border-box}.ps-dock-target-left{left:4px;top:4px;bottom:4px;width:45%}.ps-dock-target-bottom{left:47%;right:4px;bottom:4px;height:35%}
.ps-col-canvas.ps-dock-left{display:grid;grid-template-columns:minmax(220px,min(var(--ps-inspector-width,300px),calc(100% - 280px))) minmax(0,1fr);grid-template-rows:auto auto minmax(var(--ps-inspector-height,280px),1fr) auto auto auto;align-content:start}.ps-dock-left>.ps-layout-strip,.ps-dock-left>.ps-canvas-toolbar,.ps-dock-left>.ps-link,.ps-dock-left>.ps-panel-list{grid-column:1/-1}.ps-dock-left>.ps-canvas-wrap{grid-column:2;grid-row:3}.ps-dock-left>.ps-canvas-hint{grid-column:2;grid-row:4}.ps-dock-left>.ps-inspector{grid-column:1;grid-row:3/5;align-self:start;min-width:0}.ps-dock-left>.ps-link{grid-row:5}.ps-dock-left>.ps-panel-list{grid-row:6}
.ps-inspector-edge{position:absolute;z-index:2;touch-action:none}.ps-inspector-edge:focus-visible{outline:2px solid #5b8cff}.ps-inspector-bottom{left:8px;right:8px;bottom:-5px;height:10px;cursor:row-resize}.ps-inspector-right{top:8px;bottom:8px;right:-5px;width:10px;cursor:col-resize}
.ps-inspector-empty{font-size:12px;opacity:.4;text-align:center}
.ps-inspector-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.ps-role{font-size:10px;font-weight:600;color:var(--ps-role,#5b8cff);border:1px solid color-mix(in srgb,var(--ps-role,#5b8cff) 45%,transparent);background:color-mix(in srgb,var(--ps-role,#5b8cff) 12%,transparent);border-radius:99px;padding:1px 7px;flex:0 0 auto}
.ps-inspector-id{font-size:10.5px;opacity:.4;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;max-width:75px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.ps-bbox{display:flex;gap:6px;margin-left:auto}
.ps-dock-left .ps-bbox{flex-wrap:wrap;margin-left:0;max-width:100%}
.ps-bbox label{display:flex;align-items:center;gap:3px;font-size:10px;opacity:.55}
.ps-bbox input{width:52px;border:1px solid rgba(128,128,128,.22);border-radius:5px;background:transparent;color:inherit;font:inherit;font-size:11px;padding:2px 4px}
.ps-desc,.ps-text-input{width:100%;box-sizing:border-box;border:1px solid rgba(128,128,128,.22);border-radius:7px;background:transparent;color:inherit;font:inherit;font-size:12px;padding:5px 7px;resize:vertical}
.ps-desc{flex:1 1 0;min-height:32px;line-height:1.5;overflow:auto;resize:none}
.ps-text-input{flex:0 0 auto;min-height:40px;resize:none}
.ps-text-settings{display:flex;flex-wrap:wrap;gap:7px}.ps-text-settings .ps-field{flex:1 1 120px;min-width:0;font-size:11px;opacity:.85}
.ps-desc:focus,.ps-text-input:focus{outline:1px solid rgba(91,140,255,.6);border-color:transparent}
.ps-link{border:0;background:transparent;color:#5b8cff;font:inherit;font-size:11.5px;text-align:left;padding:2px 0;cursor:pointer;flex:0 0 auto}
.ps-panel-list{display:flex;flex-direction:column;gap:2px;max-height:200px;overflow-y:auto;flex:0 0 auto}
.ps-panel-row{display:flex;align-items:center;gap:7px;border:0;background:transparent;color:inherit;font:inherit;text-align:left;padding:4px 6px;border-radius:6px;cursor:pointer}
.ps-panel-row:hover{background:rgba(128,128,128,.1)}
.ps-panel-row.is-active{background:rgba(91,140,255,.12)}
.ps-panel-index{font-size:10px;opacity:.4;width:16px;flex:0 0 auto}
.ps-panel-desc{font-size:11.5px;opacity:.65;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ps-targets{display:flex;gap:3px;flex-wrap:wrap}
.ps-target{border:1px solid rgba(128,128,128,.24);background:transparent;color:inherit;font:inherit;font-size:11.5px;padding:4px 9px;border-radius:7px;cursor:pointer;opacity:.7}
.ps-target:hover{opacity:1}
.ps-target.is-active{background:rgba(91,140,255,.16);border-color:rgba(91,140,255,.55);color:#5b8cff;opacity:1;font-weight:600}
.ps-field{display:flex;flex-direction:column;gap:4px}
.ps-field label{font-size:10.5px;opacity:.5}
.ps-field select,.ps-field textarea,.ps-field input{width:100%;box-sizing:border-box;border:1px solid rgba(128,128,128,.24);border-radius:7px;background:transparent;color:inherit;font:inherit;font-size:12px;padding:5px 7px;resize:vertical}
.ps-field select option{background:#1b1d22;color:#fff}
.ps-row{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.ps-error{display:flex;align-items:center;gap:6px;justify-content:space-between;font-size:12px;color:#e5484d;background:rgba(229,72,77,.1);border:1px solid rgba(229,72,77,.3);border-radius:8px;padding:7px 9px}
.ps-result-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.ps-tabs{display:flex;gap:2px;flex-wrap:wrap}
.ps-tab{border:0;background:transparent;color:inherit;font:inherit;font-size:11.5px;padding:3px 7px;border-radius:6px;cursor:pointer;opacity:.55}
.ps-tab:hover{opacity:.85}
.ps-tab.is-active{background:rgba(128,128,128,.16);opacity:1;font-weight:600}
.ps-output{margin:0;padding:10px;border:1px solid rgba(128,128,128,.18);border-radius:8px;background:rgba(128,128,128,.07);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:1.65;white-space:pre-wrap;word-break:break-word;max-height:34vh;overflow-y:auto}
.ps-empty-result{padding:22px 8px}
.ps-checks{display:flex;flex-direction:column;gap:5px;max-height:34vh;overflow-y:auto}
.ps-check{font-size:11.5px;padding:6px 8px;border-radius:6px;border:1px solid rgba(128,128,128,.18)}
.ps-check-error{color:#e5484d;border-color:rgba(229,72,77,.3);background:rgba(229,72,77,.08)}
.ps-check-warn{color:#d97706;border-color:rgba(217,119,6,.3);background:rgba(217,119,6,.08)}
.ps-check-ok{display:flex;align-items:center;gap:6px;color:#2fbf87;border-color:rgba(47,191,135,.3);background:rgba(47,191,135,.08)}
.ps-export{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.ps-export .ps-btn{justify-content:center;font-size:11.5px}
.ps-loading{display:flex;align-items:center;gap:9px;font-size:13px;opacity:.65}
.ps-spinner{width:14px;height:14px;border:2px solid rgba(128,128,128,.3);border-top-color:#5b8cff;border-radius:50%;animation:ps-spin .8s linear infinite}
@keyframes ps-spin{to{transform:rotate(360deg)}}
.ps-sidebar-icon{display:grid;place-items:center;width:100%;height:100%}
.ps-icon{display:block;flex:0 0 auto}
.ps-editor-popup{position:fixed;z-index:1100;color:#202531}
.ps-editor-plus{display:grid;place-items:center;width:27px;height:27px;padding:0;border:1px solid #d5dae3;border-radius:8px;background:#fff;color:#38465f;box-shadow:0 2px 8px #0002;cursor:pointer}
.ps-editor-plus:focus-visible,.ps-editor-menu button:focus-visible,.ps-editor-menu input:focus-visible,.ps-editor-menu select:focus-visible{outline:2px solid #5b8cff;outline-offset:2px}
.ps-editor-menu{position:fixed;width:min(500px,calc(100vw - 16px));height:min(500px,calc(100vh - 16px));box-sizing:border-box;display:flex;flex-direction:column;gap:8px;padding:10px;background:#fff;color:#202531;border:1px solid #dce1e9;border-radius:12px;box-shadow:0 10px 32px #0003}
.ps-editor-tabs{display:flex;align-items:center;gap:4px}.ps-editor-tabs button{padding:5px 9px;border:0;border-radius:7px;background:transparent;color:inherit;cursor:pointer}.ps-editor-tabs button[aria-pressed=true]{background:#e9efff;color:#315fcb}.ps-editor-tabs .ps-editor-close{margin-left:auto;display:grid;place-items:center;padding:5px;color:#687386}.ps-editor-tabs .ps-editor-close:hover{background:#eef3ff;color:#202531}
.ps-editor-menu input,.ps-editor-menu select{box-sizing:border-box;width:100%;padding:7px 9px;border:1px solid #d5dae3;border-radius:7px;background:#fff;color:#202531;font:inherit}
.ps-editor-results{overflow:auto;min-height:0;flex:1}.ps-editor-results button{display:flex;flex-direction:column;gap:2px;width:100%;padding:7px;border:0;border-radius:7px;background:transparent;color:inherit;text-align:left;font:inherit;cursor:pointer}.ps-editor-results button:hover{background:#eef3ff}.ps-editor-results strong{font-weight:500;white-space:pre-wrap;overflow-wrap:anywhere}.ps-editor-results small{color:#687386;overflow-wrap:anywhere}
@media (max-width:900px){.ps-body{grid-template-columns:minmax(0,1fr)}.ps-col-output{grid-column:1;grid-row:2;border-left:0;border-top:1px solid rgba(128,128,128,.18);max-height:42vh}.ps-split-right{display:none}}
@media (max-width:1100px){.ps-col-canvas.ps-dock-left{display:flex}.ps-dock-left>.ps-inspector{align-self:stretch}.ps-inspector-right{display:none}.ps-dock-target-left{width:45%}.ps-dock-target-bottom{left:47%}}
@media (max-width:700px){.ps-header{flex-wrap:wrap;gap:8px;padding:10px}.ps-brand{min-width:0}.ps-header-actions{margin-left:0;flex-wrap:wrap;gap:6px}.ps-body{display:flex;flex-direction:column;overflow:auto}.ps-col{overflow:visible;flex:none}.ps-col-tags{border-right:0}.ps-canvas-wrap{flex:none;height:40vh;box-sizing:border-box}.ps-col-output{max-height:none;border-left:0}.ps-bbox{flex-wrap:wrap;margin-left:0}}
`;

    function apply(ctx) {
      ctx.effect(() => {
        const style = document.createElement("style");
        style.dataset.plugin = PLUGIN_ID;
        style.textContent = CSS;
        document.head.append(style);
        return () => style.remove();
      }, "prompt-studio: styles");

      ctx.slots.inject("main", () =>
        ctx.slots.register({ name: "main", key: PLUGIN_ID }, App),
      );
      ctx.slots.inject("sidebar.panellist", () =>
        ctx.slots.register(
          { name: "sidebar.panellist", id: PLUGIN_ID, order: 40, label: () => "提示词工坊" },
          SidebarIcon,
        ),
      );
    }

    module.exports = { apply, inject: ["slots"] };
    return module.exports;
  },
});
