function isLink(value) {
  return Array.isArray(value) && value.length === 2 && ["string", "number"].includes(typeof value[0]) && Number.isInteger(value[1]) && value[1] >= 0;
}

function primitive(graph, value, seen = new Set()) {
  if (!isLink(value)) return value;
  const id = String(value[0]);
  if (seen.has(id) || seen.size >= 4096) return undefined;
  seen.add(id);
  const node = graph[id];
  if (!node) return undefined;
  const inputs = node.inputs || {};
  if (/^Primitive(?:Int|Float|String|Boolean)/i.test(node.class_type || "") && value[1] === 0) return primitive(graph, inputs.value, seen);
  if (node.class_type === "ResolutionPreset" && typeof inputs.resolution_json === "string") {
    try {
      const resolution = JSON.parse(inputs.resolution_json);
      return value[1] === 0 ? resolution.width : value[1] === 1 ? resolution.height : undefined;
    } catch { return undefined; }
  }
  return undefined;
}

function scalar(graph, value) {
  const result = primitive(graph, value);
  return typeof result === "string" || typeof result === "boolean" || (typeof result === "number" && Number.isFinite(result)) ? result : undefined;
}

function fields(graph, inputs, keys) {
  const result = {};
  for (const key of keys) {
    const value = scalar(graph, inputs[key]);
    if (value !== undefined) result[key] = value;
  }
  return result;
}

function numeric(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

function hasSamplerAncestor(graph, link, seen = new Set()) {
  if (!isLink(link)) return false;
  const id = String(link[0]);
  if (seen.has(id) || seen.size >= 4096) return false;
  seen.add(id);
  const node = graph[id];
  if (!node) return false;
  if (/sampler/i.test(node.class_type || "") && ("seed" in (node.inputs || {}) || "noise_seed" in (node.inputs || {}))) return true;
  return Object.values(node.inputs || {}).some(value => hasSamplerAncestor(graph, value, seen));
}

function graphFromWorkflow(workflow) {
  if (!Array.isArray(workflow?.nodes)) return {};
  const links = new Map((Array.isArray(workflow.links) ? workflow.links : []).filter(Array.isArray).map((link) => [link[0], link]));
  const graph = {};
  for (const node of workflow.nodes) {
    if (!node || node.id == null || (node.mode != null && node.mode !== 0)) continue;
    const inputs = {};
    const values = Array.isArray(node.widgets_values) ? node.widgets_values : [];
    const widgets = (Array.isArray(node.inputs) ? node.inputs : []).filter((input) => input?.widget?.name);
    let index = 0;
    for (const widget of widgets) {
      const key = widget.widget.name;
      if (index < values.length) inputs[key] = values[index++];
      if (/^(?:seed|noise_seed)$/i.test(key) && ["fixed", "increment", "decrement", "randomize"].includes(values[index])) index++;
    }
    for (const input of Array.isArray(node.inputs) ? node.inputs : []) {
      const link = links.get(input?.link);
      if (link) inputs[input.name] = [String(link[1]), link[2]];
    }
    const type = node.type || "";
    if (/^KSampler$/i.test(type) && !widgets.length && values.length >= 7) {
      [inputs.seed, , inputs.steps, inputs.cfg, inputs.sampler_name, inputs.scheduler, inputs.denoise] = values;
    }
    if (/Lora Loader \(LoraManager\)/i.test(type)) {
      const list = values.find((value) => Array.isArray(value) && value.every((item) => item && typeof item === "object" && typeof item.name === "string"));
      if (list) inputs.loras = { __value__: list };
    }
    if (/^Primitive(?:Int|Float|String|Boolean)/i.test(type) && inputs.value === undefined && values.length) inputs.value = values[0];
    if (/^ResolutionPreset$/i.test(type) && inputs.resolution_json === undefined && typeof values[0] === "string") inputs.resolution_json = values[0];
    for (const key of ["ckpt_name", "unet_name", "clip_name", "vae_name", "model_name", "lora_name"]) {
      if (inputs[key] === undefined && /loader/i.test(type) && typeof values[0] === "string" && /\.(?:safetensors|ckpt|pt|pth|gguf)$/i.test(values[0])) {
        const match = (/checkpoint/i.test(type) && key === "ckpt_name") || (/unet|diffusionmodel/i.test(type) && key === "unet_name") || (/cliploader/i.test(type) && key === "clip_name") || (/vaeloader/i.test(type) && key === "vae_name") || (/upscalemodelloader/i.test(type) && key === "model_name") || (/^LoraLoader/i.test(type) && key === "lora_name");
        if (match) inputs[key] = values[0];
      }
    }
    graph[String(node.id)] = { class_type: type, inputs };
  }
  return graph;
}

export function extractWorkflowParameters(prompt, positive = [], workflow) {
  const graph = prompt && typeof prompt === "object" && !Array.isArray(prompt) && Object.keys(prompt).length ? prompt : graphFromWorkflow(workflow);
  const result = { models: [], textEncoders: [], vaes: [], loras: [], samplers: [], dimensions: [], upscalers: [], colorMatches: [], styleTerms: [], acceleration: [], flowShift: [] };
  for (const [nodeId, node] of Object.entries(graph)) {
    if (!node || typeof node !== "object") continue;
    const classType = typeof node.class_type === "string" ? node.class_type : "";
    const inputs = node.inputs && typeof node.inputs === "object" ? node.inputs : {};
    const identity = { nodeId, classType };
    for (const [field, target] of [["ckpt_name", result.models], ["unet_name", result.models], ["clip_name", result.textEncoders], ["clip_name1", result.textEncoders], ["clip_name2", result.textEncoders], ["clip_name3", result.textEncoders], ["vae_name", result.vaes]]) {
      if (typeof inputs[field] === "string" && inputs[field]) target.push({ ...identity, field, name: inputs[field] });
    }
    if (/lora/i.test(classType)) {
      const list = inputs.loras?.__value__;
      if (Array.isArray(list)) {
        for (const item of list) {
          if (!item || item.active !== true || typeof item.name !== "string" || !item.name) continue;
          const lora = { ...identity, name: item.name };
          const modelStrength = numeric(item.strength), clipStrength = numeric(item.clipStrength);
          if (modelStrength !== undefined) lora.modelStrength = modelStrength;
          if (clipStrength !== undefined) lora.clipStrength = clipStrength;
          result.loras.push(lora);
        }
      } else if (typeof inputs.lora_name === "string" && inputs.lora_name && inputs.active !== false && inputs.enabled !== false) {
        const lora = { ...identity, name: inputs.lora_name };
        const modelStrength = numeric(scalar(graph, inputs.strength_model)), clipStrength = numeric(scalar(graph, inputs.strength_clip));
        if (modelStrength !== undefined) lora.modelStrength = modelStrength;
        if (clipStrength !== undefined) lora.clipStrength = clipStrength;
        result.loras.push(lora);
      }
    }
    if (/sampler/i.test(classType) && ("seed" in inputs || "noise_seed" in inputs || "positive" in inputs || "negative" in inputs || "latent_image" in inputs)) {
      const sampler = { ...identity, ...fields(graph, inputs, ["seed", "noise_seed", "steps", "cfg", "sampler_name", "scheduler", "denoise", "start_at_step", "end_at_step", "add_noise", "return_with_leftover_noise"]) };
      if (hasSamplerAncestor(graph, inputs.latent_image)) sampler.stage = "secondary";
      else if (isLink(inputs.latent_image) && /^Empty.*LatentImage$/i.test(graph[String(inputs.latent_image[0])]?.class_type || "")) sampler.stage = "base";
      result.samplers.push(sampler);
    }
    if (/^Empty.*LatentImage$/i.test(classType)) result.dimensions.push({ ...identity, ...fields(graph, inputs, ["width", "height", "batch_size"]) });
    if (/UpscaleModelLoader|ImageUpscaleWithModel|ImageScaleBy|ImageScale$/i.test(classType)) result.upscalers.push({ ...identity, ...fields(graph, inputs, ["model_name", "upscale_method", "scale_by", "width", "height", "crop"]) });
    if (/^ColorMatch$/i.test(classType)) result.colorMatches.push({ ...identity, ...fields(graph, inputs, ["method", "strength", "multithread"]) });
    if (/^TESpeedMoss$/i.test(classType)) result.acceleration.push({ ...identity, ...fields(graph, inputs, ["attention", "step_cache", "reuse_threshold", "start_percent", "end_percent", "predictor_error_limit", "uncond_cache", "verbose"]) });
    if (/^ModelSamplingAuraFlow$/i.test(classType)) result.flowShift.push({ ...identity, ...fields(graph, inputs, ["shift", "sampling"]) });
  }
  for (const item of positive) {
    for (const match of item.text.matchAll(/@[\p{L}\p{N}_-]+(?:\s+[\p{L}\p{N}_-]+)*/gu)) result.styleTerms.push({ nodeId: item.nodeId, text: match[0].trim() });
  }
  return result;
}
