"use strict";

const byId = (id) => document.getElementById(id);
const icon = (name) => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character]);
const resolutions = [[64, 20], [96, 16], [96, 20], [96, 32], [128, 32], [128, 64]];
const sizeLabel = (width, height) => `${width} × ${height}`;

// 五行字形用于模板的英文副标题，避免小字号系统字体丢失笔画。
const smallGlyphs = new Map(Object.entries({
  S: ["011", "100", "010", "001", "110"],
  h: ["100", "100", "110", "101", "101"],
  i: ["010", "000", "010", "010", "010"],
  n: ["000", "000", "110", "101", "101"],
  j: ["001", "000", "001", "101", "010"],
  u: ["000", "000", "101", "101", "011"],
  k: ["100", "101", "110", "101", "101"],
}));

const display = byId("display");
const preview = byId("preview-display");
const board = byId("board");
const area = byId("canvas-area");
const properties = byId("properties");
const layers = byId("layers");
const previewDialog = byId("preview-dialog");
const nativeFrame = document.createElement("canvas");
const targetFrame = document.createElement("canvas");
const glyphMask = document.createElement("canvas");
const history = [];
const redoHistory = [];
let nextLayerId = 5;
let view = "led";
let grid = false;
let zoom = 1;
let editingField = null;
let drag = null;

function template(kind, width = 64, height = 20) {
  if (kind === "blank") {
    return { title: "空白画布", width, height, selected: null, layers: [] };
  }

  return {
    title: "铁路方向幕", width: 64, height: 20, selected: 1,
    layers: [
      { id: 1, name: "目的地", type: "text", text: "新宿", x: 21, y: 1, w: 42, h: 12, size: 12, color: "#ffb73e", visible: true },
      { id: 2, name: "英文副标题", type: "text", text: "Shinjuku", x: 21, y: 13, w: 42, h: 6, size: 6, color: "#ffb73e", visible: true },
      { id: 3, name: "种别文字", type: "text", text: "快速", x: 1, y: 2, w: 18, h: 16, size: 8, color: "#fff1d6", visible: true },
      { id: 4, name: "种别底色", type: "block", x: 1, y: 1, w: 18, h: 18, color: "#c83224", visible: true },
    ],
  };
}

let project = template("rail");
const selectedLayer = () => project.layers.find((layer) => layer.id === project.selected);

function remember() {
  history.push(structuredClone(project));
  redoHistory.length = 0;
  updateHistoryButtons();
}

function updateHistoryButtons() {
  byId("undo").disabled = history.length === 0;
  byId("redo").disabled = redoHistory.length === 0;
}

function restore(from, to) {
  if (from.length === 0) return;
  to.push(structuredClone(project));
  project = from.pop();
  editingField = null;
  render();
}

function setFrameSize(canvas, width, height) {
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  return canvas.getContext("2d");
}

function drawSmallText(mask, layer) {
  const glyphs = Array.from(layer.text, (character) => smallGlyphs.get(character));
  if (layer.size < 5 || layer.size > 7 || !glyphs.length || glyphs.some((glyph) => !glyph)) return false;
  const left = layer.x + Math.floor((layer.w - (glyphs.length * 4 - 1)) / 2);
  const top = layer.y + Math.floor((layer.h - 5) / 2);
  glyphs.forEach((glyph, index) => glyph.forEach((row, y) => {
    Array.from(row).forEach((pixel, x) => {
      if (pixel === "1") mask.fillRect(left + index * 4 + x, top + y, 1, 1);
    });
  }));
  return true;
}

function drawSystemText(mask, layer) {
  mask.font = `${layer.size < 10 ? "bold " : ""}${layer.size}px "Microsoft YaHei UI", "PingFang SC", sans-serif`;
  mask.textAlign = "center";
  mask.textBaseline = "alphabetic";
  const metrics = mask.measureText(layer.text);
  const centerOffset = (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2;
  mask.fillText(layer.text, layer.x + layer.w / 2, Math.round(layer.y + layer.h / 2 + centerOffset));
}

// 将字形遮罩转换为开关像素，供像素视图和 LED 点阵共用。
function drawText(context, layer, width, height) {
  const mask = setFrameSize(glyphMask, width, height);
  mask.clearRect(0, 0, width, height);
  mask.fillStyle = "#fff";
  mask.save();
  mask.beginPath();
  mask.rect(layer.x, layer.y, layer.w, layer.h);
  mask.clip();
  if (!drawSmallText(mask, layer)) drawSystemText(mask, layer);
  mask.restore();

  const pixels = mask.getImageData(0, 0, width, height).data;
  context.fillStyle = layer.color;
  for (let offset = 3; offset < pixels.length; offset += 4) {
    if (pixels[offset] < 108) continue;
    const index = (offset - 3) / 4;
    context.fillRect(index % width, Math.floor(index / width), 1, 1);
  }
}

function renderNativeFrame() {
  const { width, height } = project;
  const context = setFrameSize(nativeFrame, width, height);
  context.fillStyle = "#000";
  context.fillRect(0, 0, width, height);
  // 列表第一项在最上方，因此先画列表底部的图层。
  for (const layer of project.layers.toReversed()) {
    if (!layer.visible) continue;
    if (layer.type === "text") {
      drawText(context, layer, width, height);
    } else {
      context.fillStyle = layer.color;
      context.fillRect(layer.x, layer.y, layer.w, layer.h);
    }
  }
}

function drawView(output, frame, cssWidth, cssHeight, mode, showGrid = false) {
  const ratio = window.devicePixelRatio || 1;
  const width = Math.max(1, Math.round(cssWidth * ratio));
  const height = Math.max(1, Math.round(cssHeight * ratio));
  const context = setFrameSize(output, width, height);
  context.imageSmoothingEnabled = false;
  const stepX = width / frame.width;
  const stepY = height / frame.height;

  if (mode === "pixel" || Math.min(stepX, stepY) < 1.5) {
    context.drawImage(frame, 0, 0, width, height);
  } else {
    context.fillStyle = "#0b0c0b";
    context.fillRect(0, 0, width, height);
    const data = frame.getContext("2d").getImageData(0, 0, frame.width, frame.height).data;
    const radius = Math.min(stepX, stepY) * 0.36;
    for (let y = 0; y < frame.height; y += 1) {
      for (let x = 0; x < frame.width; x += 1) {
        const offset = (y * frame.width + x) * 4;
        const r = data[offset];
        const g = data[offset + 1];
        const b = data[offset + 2];
        context.fillStyle = r || g || b ? `rgb(${r} ${g} ${b})` : "#252622";
        context.beginPath();
        context.arc((x + 0.5) * stepX, (y + 0.5) * stepY, radius, 0, 2 * Math.PI);
        context.fill();
      }
    }
  }

  if (showGrid && Math.min(stepX, stepY) >= 4) {
    context.beginPath();
    context.lineWidth = 1;
    context.strokeStyle = "#ffffff38";
    for (let x = 1; x < frame.width; x += 1) {
      context.moveTo(x * stepX, 0);
      context.lineTo(x * stepX, height);
    }
    for (let y = 1; y < frame.height; y += 1) {
      context.moveTo(0, y * stepY);
      context.lineTo(width, y * stepY);
    }
    context.stroke();
  }

  return { context, stepX, stepY };
}

function updateRuler(element, length) {
  const intervals = Math.min(length, 4);
  const marks = Array.from({ length: intervals + 1 }, (_, index) => {
    const label = document.createElement("span");
    label.textContent = Math.round(index * length / intervals);
    return label;
  });
  element.replaceChildren(...marks);
}

function renderBoard() {
  const { width, height } = project;
  const styles = getComputedStyle(area);
  const availableWidth = area.clientWidth - parseFloat(styles.paddingLeft) - parseFloat(styles.paddingRight);
  const availableHeight = area.clientHeight - parseFloat(styles.paddingTop) - parseFloat(styles.paddingBottom);
  const scale = Math.max(1, Math.min(availableWidth / width, availableHeight / height, 13) * zoom);
  const screenWidth = Math.round(width * scale);
  const screenHeight = Math.round(height * scale);
  board.style.width = `${screenWidth}px`;
  board.style.height = `${screenHeight}px`;

  const { context, stepX, stepY } = drawView(display, nativeFrame, screenWidth, screenHeight, view, grid);
  const selected = selectedLayer();
  if (selected?.visible && (grid || drag)) {
    context.strokeStyle = "#e6d6b688";
    context.setLineDash([4, 3]);
    context.strokeRect(selected.x * stepX, selected.y * stepY, selected.w * stepX, selected.h * stepY);
    context.setLineDash([]);
  }
  byId("zoom-reset").textContent = `${Math.round(zoom * 100)}%`;
}

function renderLayers() {
  layers.innerHTML = project.layers.map((layer) => {
    const selected = layer.id === project.selected;
    const thumbnail = layer.type === "text" ? icon("type") : `<span class="swatch" style="background:${layer.color}"></span>`;
    return `<div class="layer-row${selected ? " selected" : ""}">
      <button type="button" class="layer-select" data-select="${layer.id}" aria-pressed="${selected}">
        <span class="layer-icon">${thumbnail}</span>
        <span class="layer-copy"><strong>${layer.name}</strong><small>${escapeHtml(layer.text ?? "色块")}</small></span>
      </button>
      <button type="button" class="icon-button visibility" data-visible="${layer.id}" aria-label="${layer.visible ? "隐藏" : "显示"}${layer.name}" title="${layer.visible ? "隐藏" : "显示"}${layer.name}">${icon(layer.visible ? "eye" : "eye-off")}</button>
    </div>`;
  }).join("");
}

function numberField(label, key, value, min, max) {
  return `<label class="field">${label}<input type="number" name="${key}" value="${value}" min="${min}" max="${max}" step="1"></label>`;
}

function renderProperties() {
  const layer = selectedLayer();
  if (!layer) {
    properties.innerHTML = '<p class="empty-properties">选择或添加一个图层。</p>';
    return;
  }
  const isText = layer.type === "text";
  const index = project.layers.indexOf(layer);
  properties.innerHTML = `
    ${isText ? `<section class="inspector-section"><h3>内容</h3><label class="field">显示文字<input name="text" maxlength="120" value="${escapeHtml(layer.text)}"></label></section>` : ""}
    <section class="inspector-section"><h3>位置与尺寸</h3>
      <div class="split-fields">
        ${numberField("X", "x", layer.x, -512, 512)}
        ${numberField("Y", "y", layer.y, -256, 256)}
        ${numberField("宽度", "w", layer.w, 1, 512)}
        ${numberField("高度", "h", layer.h, 1, 256)}
      </div>
    </section>
    <section class="inspector-section"><h3>外观</h3>
      <div class="${isText ? "split-fields" : ""}">
        <label class="field">${isText ? "文字颜色" : "填充颜色"}<span class="color-readout"><input name="color" type="color" value="${layer.color}"><output>${layer.color.toUpperCase()}</output></span></label>
        ${isText ? numberField("字高", "size", layer.size, 1, 128) : ""}
      </div>
    </section>
    <div class="layer-actions">
      <button class="icon-button" type="button" data-move="-1" title="上移图层" aria-label="上移图层" ${index === 0 ? "disabled" : ""}>${icon("up")}</button>
      <button class="icon-button" type="button" data-move="1" title="下移图层" aria-label="下移图层" ${index === project.layers.length - 1 ? "disabled" : ""}>${icon("chevron")}</button>
      <button class="button delete" type="button" data-delete>删除图层</button>
    </div>`;
}

function render() {
  byId("project-title").textContent = project.title;
  byId("template-label").textContent = project.title;
  byId("project-size").textContent = sizeLabel(project.width, project.height);
  byId("canvas-size").textContent = `${sizeLabel(project.width, project.height)} px`;
  updateRuler(byId("ruler-x"), project.width);
  updateRuler(byId("ruler-y"), project.height);
  updateHistoryButtons();
  renderLayers();
  renderProperties();
  renderNativeFrame();
  renderBoard();
}

function changeProperty(input) {
  const layer = selectedLayer();
  if (!layer || !(input instanceof HTMLInputElement)) return;
  let value = input.value;
  if (input.type === "number") {
    const next = input.valueAsNumber;
    value = Number.isFinite(next)
      ? Math.min(Number(input.max), Math.max(Number(input.min), Math.round(next)))
      : layer[input.name];
    input.value = value;
  }
  if (layer[input.name] === value) return;

  // 连续输入一个字段只生成一个撤销点，从该字段第一次改动前恢复。
  if (editingField !== input) remember();
  editingField = input;
  layer[input.name] = value;
  if (input.name === "color") properties.querySelector("output").textContent = value.toUpperCase();
  renderLayers();
  renderNativeFrame();
  renderBoard();
}

layers.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.dataset.select) {
    project.selected = Number(button.dataset.select);
    renderLayers();
    layers.querySelector(`[data-select="${project.selected}"]`).focus();
    renderProperties();
    renderBoard();
  } else {
    const layer = project.layers.find(({ id }) => id === Number(button.dataset.visible));
    remember();
    layer.visible = !layer.visible;
    render();
    layers.querySelector(`[data-visible="${layer.id}"]`).focus();
  }
});

properties.addEventListener("submit", (event) => event.preventDefault());
properties.addEventListener("input", (event) => {
  if (event.target.type !== "number") changeProperty(event.target);
});
properties.addEventListener("change", (event) => {
  changeProperty(event.target);
  editingField = null;
});
properties.addEventListener("focusout", () => { editingField = null; });
properties.addEventListener("click", (event) => {
  const button = event.target.closest("[data-move], [data-delete]");
  const layer = selectedLayer();
  if (!button || !layer) return;
  const index = project.layers.indexOf(layer);
  remember();
  project.layers.splice(index, 1);
  if (button.hasAttribute("data-delete")) {
    project.selected = project.layers[Math.min(index, project.layers.length - 1)]?.id ?? null;
  } else {
    project.layers.splice(index + Number(button.dataset.move), 0, layer);
  }
  render();
});

byId("add-layer-menu").addEventListener("click", (event) => {
  const button = event.target.closest("[data-add]");
  if (!button) return;
  remember();
  const isText = button.dataset.add === "text";
  const id = nextLayerId++;
  const layer = {
    id, name: isText ? "文字" : "色块", type: button.dataset.add, x: 0, y: 0,
    w: Math.min(20, project.width), h: Math.min(12, project.height),
    color: "#ffb73e", visible: true,
  };
  if (isText) Object.assign(layer, { text: "文字", size: Math.min(10, layer.h) });
  project.layers.unshift(layer);
  project.selected = id;
  byId("add-layer-menu").open = false;
  render();
});

function canvasPoint(event) {
  const bounds = display.getBoundingClientRect();
  return {
    x: (event.clientX - bounds.left) * project.width / bounds.width,
    y: (event.clientY - bounds.top) * project.height / bounds.height,
  };
}

display.addEventListener("pointerdown", (event) => {
  if (!event.isPrimary || event.button !== 0) return;
  const point = canvasPoint(event);
  const layer = project.layers.find(({ visible, x, y, w, h }) =>
    visible && point.x >= x && point.y >= y && point.x < x + w && point.y < y + h);
  project.selected = layer?.id ?? null;
  if (layer) {
    display.setPointerCapture(event.pointerId);
    drag = { pointer: event.pointerId, start: point, x: layer.x, y: layer.y, moved: false };
  }
  renderLayers();
  renderProperties();
  renderBoard();
});

display.addEventListener("pointermove", (event) => {
  if (drag?.pointer !== event.pointerId) return;
  const layer = selectedLayer();
  const point = canvasPoint(event);
  const x = Math.min(512, Math.max(-512, drag.x + Math.round(point.x - drag.start.x)));
  const y = Math.min(256, Math.max(-256, drag.y + Math.round(point.y - drag.start.y)));
  if (layer.x === x && layer.y === y) return;
  if (!drag.moved) remember();
  drag.moved = true;
  layer.x = x;
  layer.y = y;
  renderProperties();
  renderNativeFrame();
  renderBoard();
});

display.addEventListener("lostpointercapture", (event) => {
  if (drag?.pointer !== event.pointerId) return;
  drag = null;
  renderBoard();
});

byId("undo").addEventListener("click", () => restore(history, redoHistory));
byId("redo").addEventListener("click", () => restore(redoHistory, history));
document.querySelectorAll("[data-view]").forEach((button) => button.addEventListener("click", () => {
  view = button.dataset.view;
  document.querySelectorAll("[data-view]").forEach((option) => option.setAttribute("aria-pressed", option === button));
  renderBoard();
}));
byId("toggle-grid").addEventListener("click", (event) => {
  grid = !grid;
  event.currentTarget.setAttribute("aria-pressed", grid);
  renderBoard();
});
byId("zoom-in").addEventListener("click", () => { zoom = Math.min(2, zoom + 0.25); renderBoard(); });
byId("zoom-out").addEventListener("click", () => { zoom = Math.max(0.5, zoom - 0.25); renderBoard(); });
byId("zoom-reset").addEventListener("click", () => { zoom = 1; renderBoard(); });

function resolutionOptions(firstLabel) {
  return `<option value="">${firstLabel}</option>` + resolutions.map(([width, height]) =>
    `<option value="${width}x${height}">${sizeLabel(width, height)}</option>`).join("");
}

const canvasPreset = byId("canvas-preset");
const canvasWidth = byId("canvas-width");
const canvasHeight = byId("canvas-height");
const settingsDialog = byId("settings-dialog");
canvasPreset.innerHTML = resolutionOptions("自定义");
byId("preview-preset").innerHTML = resolutionOptions("工程画布");

function matchPreset() {
  const size = `${canvasWidth.value}x${canvasHeight.value}`;
  canvasPreset.value = resolutions.some(([w, h]) => `${w}x${h}` === size) ? size : "";
}

byId("canvas-settings").addEventListener("click", () => {
  canvasWidth.value = project.width;
  canvasHeight.value = project.height;
  matchPreset();
  settingsDialog.showModal();
});
canvasPreset.addEventListener("change", () => {
  if (canvasPreset.value) [canvasWidth.value, canvasHeight.value] = canvasPreset.value.split("x");
});
canvasWidth.addEventListener("input", matchPreset);
canvasHeight.addEventListener("input", matchPreset);
byId("settings-form").addEventListener("submit", (event) => {
  if (event.submitter?.value !== "apply") return;
  const width = canvasWidth.valueAsNumber;
  const height = canvasHeight.valueAsNumber;
  if (width === project.width && height === project.height) return;
  remember();
  Object.assign(project, { width, height });
  zoom = 1;
  render();
});

const templateDialog = byId("template-dialog");
byId("open-templates").addEventListener("click", () => templateDialog.showModal());
templateDialog.addEventListener("click", (event) => {
  const button = event.target.closest("[data-template]");
  if (!button) return;
  remember();
  project = template(button.dataset.template, project.width, project.height);
  zoom = 1;
  templateDialog.close();
  render();
});

function renderPreview() {
  if (!previewDialog.open) return;
  const preset = byId("preview-preset").value;
  const [width, height] = preset ? preset.split("x").map(Number) : [project.width, project.height];
  const context = setFrameSize(targetFrame, width, height);
  context.imageSmoothingEnabled = false;
  context.fillStyle = "#000";
  context.fillRect(0, 0, width, height);

  // 只在预览缓冲区执行等比缩放或居中裁切，工程坐标仍由画布设置控制。
  const fit = byId("preview-fit").value === "contain" ? Math.min(width / project.width, height / project.height) : 1;
  const frameWidth = Math.max(1, Math.round(project.width * fit));
  const frameHeight = Math.max(1, Math.round(project.height * fit));
  context.drawImage(nativeFrame, Math.floor((width - frameWidth) / 2), Math.floor((height - frameHeight) / 2), frameWidth, frameHeight);
  const maxWidth = preview.parentElement.clientWidth - 40;
  const scale = Math.min(maxWidth / width, 320 / height, 14);
  const cssWidth = Math.round(width * scale);
  const cssHeight = Math.round(height * scale);
  preview.style.width = `${cssWidth}px`;
  preview.style.height = `${cssHeight}px`;
  drawView(preview, targetFrame, cssWidth, cssHeight, view);
}

byId("open-preview").addEventListener("click", () => {
  previewDialog.showModal();
  renderPreview();
});
byId("preview-preset").addEventListener("change", renderPreview);
byId("preview-fit").addEventListener("change", renderPreview);
new ResizeObserver(renderBoard).observe(area);
window.addEventListener("resize", renderPreview);
render();
