"use strict";

const projectFileFormat = "led-web-editor";
const projectFileVersion = 1;
const isProjectObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isPixelInteger = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const isProjectColor = (value) => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);

function serializeProjectFile(project) {
  return JSON.stringify({ format: projectFileFormat, version: projectFileVersion, project }, null, 2) + "\n";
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
  if (file.version !== projectFileVersion) {
    throw new Error("此编辑器暂不支持该工程文件的格式版本。");
  }
  if (!isProjectObject(file.project)) throw new Error("工程文件缺少工程数据。");
  const { title, width, height, layers, selected } = file.project;
  if (typeof title !== "string" || !title.trim() ||
      !isPixelInteger(width, 1, 512) || !isPixelInteger(height, 1, 256) || !Array.isArray(layers)) {
    throw new Error("工程的名称、画布尺寸或图层列表无效。");
  }

  const seenIds = new Set();
  const validatedLayers = layers.map((layer, index) => {
    const validated = parseProjectLayer(layer);
    if (!validated || seenIds.has(validated.id)) {
      throw new Error(`第 ${index + 1} 个图层的数据无效，或使用了重复的图层编号。`);
    }
    seenIds.add(validated.id);
    return validated;
  });
  return { title, width, height, layers: validatedLayers, selected: seenIds.has(selected) ? selected : null };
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
