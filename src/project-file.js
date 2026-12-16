"use strict";

const projectFileFormat = "led-web-editor";
const projectFileVersion = 2;
const defaultLoopDuration = 4000;
const maxLoopDuration = 600000;
const isProjectObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isPixelInteger = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const isProjectColor = (value) => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);

// 单次滚动只保存起点，终点与绘制共用字形边界。播放时复用测量结果。
const onceMeasurements = new WeakMap();
function layerEnd(layer) {
  if (layer.timing?.mode !== "once") return layer.timing?.end;
  const { text, font, size, w } = layer;
  let cached = onceMeasurements.get(layer);
  if (!cached || cached.text !== text || cached.font !== font || cached.size !== size || cached.w !== w) {
    const travel = layoutPixelText(layer)?.travel ?? 0;
    cached = { text, font, size, w, travel };
    onceMeasurements.set(layer, cached);
  }
  const length = Math.max(1, Math.ceil(cached.travel * 1000 / layer.scroll.speed));
  return Math.min(maxLoopDuration, layer.timing.start + length);
}

function projectLoopDuration(project) {
  let end = project.autoDuration ? 0 : project.duration ?? defaultLoopDuration;
  for (const layer of project.layers) end = Math.max(end, layerEnd(layer) ?? 0);
  return end || defaultLoopDuration;
}

function serializeProjectFile(project) {
  if (project.autoDuration) project = { ...project, duration: projectLoopDuration(project) };
  return JSON.stringify({ format: projectFileFormat, version: project.duration === undefined ? 1 : projectFileVersion, project }, null, 2) + "\n";
}

function parseProjectFile(source) {
  let file;
  try {
    file = JSON.parse(source);
  } catch {
    throw new Error("无法读取工程。文件中的 JSON 格式有误。");
  }
  if (!isProjectObject(file) || file.format !== projectFileFormat) {
    throw new Error("请选择本编辑器导出的 JSON 工程文件。");
  }
  // 在这里按文件版本处理旧格式，渲染器和编辑操作使用同一种工程结构。
  if (file.version !== 1 && file.version !== projectFileVersion) {
    throw new Error("此编辑器暂不支持该工程文件的格式版本。");
  }
  if (!isProjectObject(file.project)) throw new Error("工程文件缺少工程数据。");
  const { title, width, height, layers, selected } = file.project;
  if (typeof title !== "string" || !title.trim() ||
      !isPixelInteger(width, 1, 512) || !isPixelInteger(height, 1, 256) || !Array.isArray(layers)) {
    throw new Error("工程的名称、画布尺寸或图层列表无效。");
  }

  const { duration, autoDuration } = file.project;
  const animated = file.version === projectFileVersion;
  // 动画时长和图层时段以整数毫秒保存，结束点不包含在显示范围内。
  if (animated && !isPixelInteger(duration, 1, maxLoopDuration)) {
    throw new Error("工程的循环时长无效。");
  }

  if (animated && autoDuration !== undefined && typeof autoDuration !== "boolean") {
    throw new Error("工程的自动时长设置无效。");
  }

  const seenIds = new Set();
  const validatedLayers = layers.map((layer, index) => {
    const validated = parseProjectLayer(layer);
    if (!validated || seenIds.has(validated.id)) {
      throw new Error(`第 ${index + 1} 个图层的数据无效，或使用了重复的图层编号。`);
    }
    if (animated && layer.timing !== undefined) {
      const timing = layer.timing;
      if (!isProjectObject(timing) || (timing.mode !== undefined && timing.mode !== "once") ||
          !isPixelInteger(timing.start, 0, duration - 1) ||
          (timing.mode === "once" ? !layer.scroll || Object.hasOwn(timing, "end") : !isPixelInteger(timing.end, timing.start + 1, duration))) {
        throw new Error(`第 ${index + 1} 个图层的显示时段无效。`);
      }
      validated.timing = timing.mode === "once" ? { mode: "once", start: timing.start } : { start: timing.start, end: timing.end };
    }
    if (animated && layer.scroll !== undefined) {
      const scroll = layer.scroll;
      if (validated.type !== "text" || !isProjectObject(scroll) ||
          !["left", "right"].includes(scroll.direction) || !isPixelInteger(scroll.speed, 1, 120)) {
        throw new Error(`第 ${index + 1} 个图层的滚动设置无效。`);
      }
      validated.scroll = { direction: scroll.direction, speed: scroll.speed };
    }
    seenIds.add(validated.id);
    return validated;
  });
  return { title, width, height, layers: validatedLayers, selected: seenIds.has(selected) ? selected : null,
    ...(animated ? { duration, ...(autoDuration ? { autoDuration: true } : {}) } : {}) };
}

function parseProjectLayer(layer) {
  if (!isProjectObject(layer)) return null;
  const { id, type, name, x, y, w, h, visible } = layer;
  if (!Number.isSafeInteger(id) || id < 1 || typeof name !== "string" || !name.trim() ||
      !isPixelInteger(x, -512, 512) || !isPixelInteger(y, -256, 256) ||
      !isPixelInteger(w, 1, 512) || !isPixelInteger(h, 1, 256) || typeof visible !== "boolean") {
    return null;
  }

  const core = { id, name, type, x, y, w, h, visible };
  if (type === "pixels") {
    if (!isProjectObject(layer.pixels)) return null;
    const pixels = {};
    for (const [position, color] of Object.entries(layer.pixels)) {
      // 像素可在当前图层边界之外，扩大图层后应恢复这些被裁切的笔迹。
      if (!/^(0|[1-9][0-9]{0,2}),(0|[1-9][0-9]{0,2})$/.test(position) || !isProjectColor(color)) return null;
      const [column, row] = position.split(",").map(Number);
      if (column >= 512 || row >= 256) return null;
      pixels[position] = color;
    }
    return { ...core, pixels };
  }
  if (!isProjectColor(layer.color)) return null;
  if (type === "block") return { ...core, color: layer.color };
  if (type === "text" && typeof layer.text === "string" && layer.text.length <= 120 && typeof layer.font === "string" &&
      Object.hasOwn(pixelFontSizes, layer.font) && pixelFontSizes[layer.font].includes(layer.size)) {
    return { ...core, color: layer.color, text: layer.text, font: layer.font, size: layer.size };
  }
  return null;
}
