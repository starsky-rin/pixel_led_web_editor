"use strict";

const byId = (id) => document.getElementById(id);
const icon = (name) => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character]);
const resolutions = [[64, 20], [96, 16], [96, 20], [96, 32], [128, 32], [128, 64]];
const sizeLabel = (width, height) => `${width} × ${height}`;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const display = byId("display");
const preview = byId("preview-display");
const board = byId("board");
const area = byId("canvas-area");
const brushColor = byId("brush-color");
const properties = byId("properties");
const layers = byId("layers");
const previewDialog = byId("preview-dialog");
const nativeFrame = document.createElement("canvas");
const targetFrame = document.createElement("canvas");
const history = [];
const redoHistory = [];
let nextLayerId = 5;
let view = "led";
let grid = false;
let zoom = 1;
let editingField = null;
let drag = null;
let layerDrag = null;
let brushEnabled = false;
let stroke = null;
let playhead = 0;
let playbackRequest = null;
let playbackOrigin = 0;
let renderedLayers = "";

let availableTemplates = projectTemplates;
let project = structuredClone(availableTemplates.find(({ id }) => id === "rail").project);
const selectedLayer = () => project.layers.find((layer) => layer.id === project.selected);

function allocateLayerId() {
  while (project.layers.some((layer) => layer.id === nextLayerId)) nextLayerId += 1;
  return nextLayerId++;
}

function remember() {
  pauseAnimation();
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
  pauseAnimation();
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

function renderNativeFrame() {
  const visibleLayers = project.layers.filter((layer) => isLayerOnFrame(layer));
  renderedLayers = frameLayerKey(visibleLayers);
  drawProjectFrame(nativeFrame, project, visibleLayers, playhead);
}

function drawProjectFrame(canvas, { width, height }, visibleLayers, time) {
  const context = setFrameSize(canvas, width, height);
  context.fillStyle = "#000";
  context.fillRect(0, 0, width, height);
  // 列表第一项在最上方，因此先画列表底部的图层。
  for (const layer of visibleLayers.toReversed()) {
    if (layer.type === "text") {
      drawPixelText(context, layer, scrollStepsAt(layer, time));
    } else if (layer.type === "pixels") {
      for (const [position, color] of Object.entries(layer.pixels)) {
        const [x, y] = position.split(",").map(Number);
        if (x >= layer.w || y >= layer.h) continue;
        context.fillStyle = color;
        context.fillRect(layer.x + x, layer.y + y, 1, 1);
      }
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
  // 以滚动条出现前的区域为基准。放大时滚动条不会反过来改变适屏倍率。
  const availableWidth = area.offsetWidth - parseFloat(styles.paddingLeft) - parseFloat(styles.paddingRight);
  const availableHeight = area.offsetHeight - parseFloat(styles.paddingTop) - parseFloat(styles.paddingBottom);
  const scale = Math.min(availableWidth / width, availableHeight / height, 13) * zoom;
  const screenWidth = Math.max(1, Math.round(width * scale));
  const screenHeight = Math.max(1, Math.round(height * scale));
  board.style.width = `${screenWidth}px`;
  board.style.height = `${screenHeight}px`;

  const { context, stepX, stepY } = drawView(display, nativeFrame, screenWidth, screenHeight, view, grid);
  const selected = selectedLayer();
  if (selected && isLayerOnFrame(selected) && (grid || drag || (brushEnabled && selected.type === "pixels") || display.matches(":focus-visible"))) {
    context.strokeStyle = "#e6d6b688";
    context.setLineDash([4, 3]);
    context.strokeRect(selected.x * stepX, selected.y * stepY, selected.w * stepX, selected.h * stepY);
    context.setLineDash([]);
  }
  byId("zoom-reset").textContent = `${Math.round(zoom * 100)}%`;
}

function renderLayers() {
  renderTracks();
  layers.innerHTML = project.layers.map((layer) => {
    const selected = layer.id === project.selected;
    const name = escapeHtml(layer.name);
    const thumbnail = layer.type === "block"
      ? `<span class="swatch" style="background:${layer.color}"></span>`
      : icon(layer.type === "text" ? "type" : "grid");
    return `<div class="layer-row${selected ? " selected" : ""}">
      <span class="layer-grip" data-layer-grip="${layer.id}" title="拖动调整图层顺序" aria-hidden="true">${icon("grip")}</span>
      <button type="button" class="layer-select" data-select="${layer.id}" aria-pressed="${selected}">
        <span class="layer-icon">${thumbnail}</span>
        <span class="layer-copy"><strong>${name}</strong>${layer.type === "pixels" ? "" : `<small>${escapeHtml(layer.text ?? "色块")}</small>`}</span>
      </button>
      <button type="button" class="icon-button visibility" data-visible="${layer.id}" aria-label="${layer.visible ? "隐藏" : "显示"}${name}" title="${layer.visible ? "隐藏" : "显示"}${name}">${icon(layer.visible ? "eye" : "eye-off")}</button>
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
    <section class="inspector-section"><h3>图层</h3>
      <label class="field">图层名称<input name="name" maxlength="80" value="${escapeHtml(layer.name)}"></label>
      ${isText ? `<label class="field">显示文字<input name="text" maxlength="120" value="${escapeHtml(layer.text)}"></label>` : ""}
    </section>
    <section class="inspector-section"><h3>位置与尺寸</h3>
      <div class="split-fields">
        ${numberField("X", "x", layer.x, -512, 512)}
        ${numberField("Y", "y", layer.y, -256, 256)}
        ${numberField("宽度", "w", layer.w, 1, 512)}
        ${numberField("高度", "h", layer.h, 1, 256)}
      </div>
    </section>
    ${layer.type !== "pixels" ? `<section class="inspector-section"><h3>外观</h3>
      ${isText ? `<label class="field font-field">字体<select name="font">${Object.entries(pixelFontFamilies).map(([key, label]) =>
        `<option value="${key}" ${layer.font === key ? "selected" : ""}>${label}</option>`).join("")}</select></label>` : ""}
      <div class="${isText ? "split-fields" : ""}">
        <label class="field">${isText ? "文字颜色" : "填充颜色"}<span class="color-readout"><input name="color" type="color" value="${layer.color}"><output>${layer.color.toUpperCase()}</output></span></label>
        ${isText ? `<label class="field">字高<select name="size">${pixelFontSizes[layer.font].map((size) =>
          `<option value="${size}" ${layer.size === size ? "selected" : ""}>${size} px</option>`).join("")}</select></label>` : ""}
      </div>
    </section>` : ""}
    ${isText ? `<section class="inspector-section"><h3>文字滚动</h3>
      <label class="field">方向<select name="scrollDirection">
        <option value="none" ${!layer.scroll ? "selected" : ""}>静止</option>
        <option value="left" ${layer.scroll?.direction === "left" ? "selected" : ""}>向左</option>
        <option value="right" ${layer.scroll?.direction === "right" ? "selected" : ""}>向右</option>
      </select></label>
      ${layer.scroll ? numberField("速度（像素/秒）", "scrollSpeed", layer.scroll.speed, 1, 120) : ""}
    </section>` : ""}
    <section class="inspector-section"><h3>显示时段</h3>
      <label class="field timing-mode">显示方式<select name="timingMode">
        <option value="always" ${!layer.timing ? "selected" : ""}>整个循环</option>
        <option value="timed" ${layer.timing?.mode !== "once" && layer.timing ? "selected" : ""}>指定时段</option>
        ${layer.scroll ? '<option value="once"' + (layer.timing?.mode === "once" ? ' selected' : '') + '>单次播放</option>' : ""}
      </select></label>
      ${timingFields(layer)}
    </section>
    <div class="layer-actions">
      <button class="icon-button" type="button" data-move="-1" title="上移图层" aria-label="上移图层" ${index === 0 ? "disabled" : ""}>${icon("up")}</button>
      <button class="icon-button" type="button" data-move="1" title="下移图层" aria-label="下移图层" ${index === project.layers.length - 1 ? "disabled" : ""}>${icon("chevron")}</button>
      <button class="button delete" type="button" data-delete>删除图层</button>
    </div>`;
}

const titleInput = byId("project-title");
function renderTitle() {
  titleInput.value = project.title;
  document.title = "点阵编辑器 · " + project.title;
}

titleInput.addEventListener("focus", () => titleInput.select());
titleInput.addEventListener("keydown", (event) => {
  if (event.isComposing || !["Enter", "Escape"].includes(event.key)) return;
  event.preventDefault();
  if (event.key === "Escape") titleInput.value = project.title;
  titleInput.blur();
});
titleInput.addEventListener("blur", () => {
  // 失焦时一次提交，点击保存或导出也会先使用新标题。空标题无法通过工程校验。
  const title = titleInput.value.trim();
  if (title && title !== project.title) {
    remember();
    project.title = title;
  }
  renderTitle();
});

function render() {
  // 手动循环扩展后立即记住新长度，确保保存重开前后的行为一致。
  if (project.duration !== undefined && !project.autoDuration) project.duration = loopDuration();
  playhead = Math.min(playhead, loopDuration() - 1);
  byId("loop-mode").value = project.autoDuration ? "auto" : "manual";
  byId("loop-duration").disabled = Boolean(project.autoDuration);
  byId("loop-duration").value = loopDuration() / 1000;
  byId("loop-error").hidden = true;
  updatePlaybackControls();
  renderTitle();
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
  if (!layer) return;
  if (input.name === "scrollDirection") {
    const direction = input.value;
    if (direction === (layer.scroll?.direction ?? "none")) return;
    remember();
    if (direction === "none") {
      if (layer.timing?.mode === "once") {
        layer.timing = { start: layer.timing.start, end: layerEnd(layer) };
      }
      delete layer.scroll;
    } else {
      project.duration = loopDuration();
      layer.scroll = { direction, speed: layer.scroll?.speed ?? 24 };
    }
    render();
    properties.elements.scrollDirection.focus();
    return;
  }
  if (input.name === "scrollSpeed") {
    const speed = Number.isFinite(input.valueAsNumber) ? clamp(Math.round(input.valueAsNumber), 1, 120) : layer.scroll.speed;
    input.value = speed;
    if (speed === layer.scroll.speed) return;
    remember();
    layer.scroll.speed = speed;
    syncOnceTiming(layer);
    renderNativeFrame();
    renderBoard();
    return;
  }
  if (input.name.startsWith("timing")) {
    changeLayerTiming(input, layer);
    return;
  }
  if (input instanceof HTMLSelectElement) {
    const value = input.name === "size" ? Number(input.value) : input.value;
    if (layer[input.name] === value) return;
    remember();
    layer[input.name] = value;
    if (input.name === "font") {
      const sizes = pixelFontSizes[layer.font];
      if (!sizes.includes(layer.size)) layer.size = sizes[0];
      renderProperties();
      properties.elements.font.focus();
    }
    syncOnceTiming(layer);
    renderNativeFrame();
    renderBoard();
    return;
  }
  if (!(input instanceof HTMLInputElement)) return;
  let value = input.value;
  if (input.name === "name") {
    value = value.trim() || layer.name;
    input.value = value;
  }
  if (input.type === "number") {
    const next = input.valueAsNumber;
    value = Number.isFinite(next)
      ? clamp(Math.round(next), Number(input.min), Number(input.max))
      : layer[input.name];
    input.value = value;
  }
  if (layer[input.name] === value) return;

  // 连续输入一个字段只生成一个撤销点，从该字段第一次改动前恢复。
  if (editingField !== input) remember();
  editingField = input;
  layer[input.name] = value;
  syncOnceTiming(layer);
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
properties.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || event.isComposing || (event.target.type !== "number" && event.target.name !== "name")) return;
  event.preventDefault();
  changeProperty(event.target);
  editingField = null;
});
properties.addEventListener("input", (event) => {
  if (event.target instanceof HTMLInputElement && event.target.type !== "number" && event.target.name !== "name") {
    changeProperty(event.target);
  }
});
properties.addEventListener("change", (event) => {
  changeProperty(event.target);
  editingField = null;
});
properties.addEventListener("focusout", () => { editingField = null; });

function reorderLayer(from, to) {
  if (from === to) return;
  remember();
  const [layer] = project.layers.splice(from, 1);
  project.layers.splice(to, 0, layer);
  render();
}

layers.addEventListener("pointerdown", (event) => {
  const grip = event.target.closest("[data-layer-grip]");
  if (!grip || !event.isPrimary || event.button !== 0) return;
  event.preventDefault();
  layerDrag = { id: Number(grip.dataset.layerGrip), pointer: event.pointerId, startY: event.clientY, slot: null };
  grip.setPointerCapture(event.pointerId);
});

function moveLayerGrip(event) {
  if (layerDrag?.pointer !== event.pointerId) return;
  layers.querySelector(".drop-before, .drop-after")?.classList.remove("drop-before", "drop-after");
  layerDrag.slot = null;
  const bounds = layers.getBoundingClientRect();
  if (Math.abs(event.clientY - layerDrag.startY) < 4 || event.clientX < bounds.left ||
      event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) return;

  // 按每一行的中点判定插到前面还是后面，最后一个槽位落在列表末尾。
  const rows = Array.from(layers.children);
  const index = rows.findIndex((row) => {
    const box = row.getBoundingClientRect();
    return event.clientY < box.top + box.height / 2;
  });
  layerDrag.slot = index < 0 ? rows.length : index;
  if (index < 0) rows.at(-1)?.classList.add("drop-after");
  else rows[index].classList.add("drop-before");
}

window.addEventListener("pointermove", moveLayerGrip);
function finishLayerGrip(event) {
  if (layerDrag?.pointer !== event.pointerId) return;
  if (event.type === "pointerup") moveLayerGrip(event);
  const { id, slot } = layerDrag;
  layerDrag = null;
  layers.querySelector(".drop-before, .drop-after")?.classList.remove("drop-before", "drop-after");
  if (event.type !== "pointerup" || slot === null) return;
  const from = project.layers.findIndex((layer) => layer.id === id);
  if (from >= 0) reorderLayer(from, slot > from ? slot - 1 : slot);
}
window.addEventListener("pointerup", finishLayerGrip);
window.addEventListener("pointercancel", finishLayerGrip);

properties.addEventListener("click", (event) => {
  const button = event.target.closest("[data-move], [data-delete]");
  const layer = selectedLayer();
  if (!button || !layer) return;
  const index = project.layers.indexOf(layer);
  if (button.hasAttribute("data-move")) {
    reorderLayer(index, index + Number(button.dataset.move));
    return;
  }
  remember();
  project.layers.splice(index, 1);
  project.selected = project.layers[Math.min(index, project.layers.length - 1)]?.id ?? null;
  render();
});

function insertPixelLayer() {
  const layer = {
    id: allocateLayerId(), name: "像素图层", type: "pixels", x: 0, y: 0,
    w: project.width, h: project.height, pixels: {}, visible: true,
  };
  project.layers.unshift(layer);
  project.selected = layer.id;
  return layer;
}

byId("add-layer-menu").addEventListener("click", (event) => {
  const button = event.target.closest("[data-add]");
  if (!button) return;
  remember();
  byId("add-layer-menu").open = false;
  if (button.dataset.add === "pixels") {
    insertPixelLayer();
    render();
    return;
  }
  const isText = button.dataset.add === "text";
  const id = allocateLayerId();
  const layer = {
    id, name: isText ? "文字" : "色块", type: button.dataset.add, x: 0, y: 0,
    w: Math.min(20, project.width), h: Math.min(12, project.height),
    color: "#ffb73e", visible: true,
  };
  if (isText) Object.assign(layer, { text: "文字", font: "fusion", size: 8 });
  project.layers.unshift(layer);
  project.selected = id;
  render();
});

function canvasPoint(event) {
  const bounds = display.getBoundingClientRect();
  return {
    x: (event.clientX - bounds.left) * project.width / bounds.width,
    y: (event.clientY - bounds.top) * project.height / bounds.height,
  };
}

function layerPosition(x, y) {
  return { x: clamp(x, -512, 512), y: clamp(y, -256, 256) };
}

function paintTo(point) {
  const x = clamp(Math.floor(point.x), 0, project.width - 1);
  const y = clamp(Math.floor(point.y), 0, project.height - 1);
  const layer = stroke.layer;
  let { x: column, y: row } = stroke.last ?? { x, y };
  const dx = Math.abs(x - column);
  const dy = -Math.abs(y - row);
  const stepX = Math.sign(x - column);
  const stepY = Math.sign(y - row);
  let error = dx + dy;
  let changed = false;

  // 补齐指针采样点之间的整数像素。用图层局部坐标存储，移动图层时笔迹随之移动。
  while (true) {
    const localX = column - layer.x;
    const localY = row - layer.y;
    const key = `${localX},${localY}`;
    if (localX >= 0 && localX < layer.w && localY >= 0 && localY < layer.h && layer.pixels[key] !== stroke.color) {
      if (!stroke.recorded) {
        remember();
        stroke.recorded = true;
      }
      layer.pixels[key] = stroke.color;
      changed = true;
    }
    if (column === x && row === y) break;
    const doubledError = 2 * error;
    if (doubledError >= dy) { error += dy; column += stepX; }
    if (doubledError <= dx) { error += dx; row += stepY; }
  }

  stroke.last = { x, y };
  if (changed) {
    renderNativeFrame();
    renderBoard();
  }
}

byId("brush-toggle").addEventListener("click", (event) => {
  brushEnabled = !brushEnabled;
  event.currentTarget.setAttribute("aria-pressed", brushEnabled);
  brushColor.hidden = !brushEnabled;
  display.dataset.tool = brushEnabled ? "brush" : "select";
  renderBoard();
});

display.addEventListener("pointerdown", (event) => {
  if (!event.isPrimary || event.button !== 0) return;
  pauseAnimation();
  const point = canvasPoint(event);
  if (brushEnabled) {
    let layer = selectedLayer();
    // 时段外的像素图层与手动隐藏的图层一样，另起可见图层承接笔迹。
    const createLayer = layer?.type !== "pixels" || !isLayerOnFrame(layer);
    if (createLayer) {
      remember();
      layer = insertPixelLayer();
      renderLayers();
      renderProperties();
    }
    stroke = { layer, pointer: event.pointerId, color: brushColor.value, recorded: createLayer, last: null };
    display.setPointerCapture(event.pointerId);
    paintTo(point);
    return;
  }
  const layer = project.layers.find(candidate => {
    const { x, y, w, h, type, pixels } = candidate;
    if (!isLayerOnFrame(candidate) || point.x < x || point.y < y || point.x >= x + w || point.y >= y + h) return false;
    // 像素图层只有落笔的位置可命中，透明处继续检查下方图层。
    return type !== "pixels" || Object.hasOwn(pixels, `${Math.floor(point.x) - x},${Math.floor(point.y) - y}`);
  });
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
  if (!(event.buttons & 1)) {
    finishPointerAction(event);
    return;
  }
  if (stroke?.pointer === event.pointerId) {
    const point = canvasPoint(event);
    // 离开画布时结束当前线段，重新进入时从新位置起笔。
    if (point.x < 0 || point.x >= project.width || point.y < 0 || point.y >= project.height) {
      if (stroke.last) paintTo(point);
      stroke.last = null;
    } else {
      paintTo(point);
    }
    return;
  }
  if (drag?.pointer !== event.pointerId) return;
  const layer = selectedLayer();
  const point = canvasPoint(event);
  const { x, y } = layerPosition(
    drag.x + Math.round(point.x - drag.start.x),
    drag.y + Math.round(point.y - drag.start.y),
  );
  if (layer.x === x && layer.y === y) return;
  if (!drag.moved) remember();
  drag.moved = true;
  layer.x = x;
  layer.y = y;
  renderProperties();
  renderNativeFrame();
  renderBoard();
});

function finishPointerAction(event) {
  // 部分浏览器会在按住主键时先释放捕获，画布内仍能收到接下来的移动事件。
  if (event.type === "lostpointercapture" && (event.buttons & 1)) return;
  if (stroke?.pointer === event.pointerId) {
    if (event.type === "pointerup" && event.target === display && stroke.last) paintTo(canvasPoint(event));
    stroke = null;
  }
  if (drag?.pointer !== event.pointerId) return;
  drag = null;
  renderBoard();
}

window.addEventListener("pointerup", finishPointerAction);
window.addEventListener("pointercancel", finishPointerAction);
display.addEventListener("lostpointercapture", finishPointerAction);

const nudgeDirections = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};
display.addEventListener("keydown", (event) => {
  const direction = nudgeDirections[event.key];
  const layer = selectedLayer();
  if (!direction || !layer || !isLayerOnFrame(layer) || drag || stroke || event.ctrlKey || event.metaKey || event.altKey) return;
  event.preventDefault();
  const [dx, dy] = direction;
  const { x, y } = layerPosition(layer.x + dx, layer.y + dy);
  if (layer.x === x && layer.y === y) return;
  remember();
  Object.assign(layer, { x, y });
  renderProperties();
  renderNativeFrame();
  renderBoard();
});
display.addEventListener("focus", renderBoard);
display.addEventListener("blur", renderBoard);

byId("undo").addEventListener("click", () => restore(history, redoHistory));
byId("redo").addEventListener("click", () => restore(redoHistory, history));
document.addEventListener("keydown", (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.isComposing || drag || stroke || trackDrag) return;
  if (document.querySelector("dialog[open]") || event.target.closest?.("input, select, textarea, [contenteditable]")) return;
  const key = event.key.toLowerCase();
  if (key === "z" && !event.shiftKey) {
    event.preventDefault();
    restore(history, redoHistory);
  } else if (key === "y" || (key === "z" && event.shiftKey)) {
    event.preventDefault();
    restore(redoHistory, history);
  }
});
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
const previewPreset = byId("preview-preset");
const previewWidth = byId("preview-width");
const previewHeight = byId("preview-height");
const customPreviewSize = byId("custom-preview-size");
canvasPreset.innerHTML = resolutionOptions("自定义");
previewPreset.innerHTML = resolutionOptions("工程画布") + '<option value="custom">自定义</option>';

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
settingsDialog.querySelectorAll("[data-close-settings]").forEach((button) => {
  button.addEventListener("click", () => settingsDialog.close());
});
byId("settings-form").addEventListener("submit", () => {
  const width = canvasWidth.valueAsNumber;
  const height = canvasHeight.valueAsNumber;
  if (width === project.width && height === project.height) return;
  remember();
  Object.assign(project, { width, height });
  zoom = 1;
  render();
});

const templateDialog = byId("template-dialog");
const templateOptions = byId("template-options");
function renderTemplateOptions() {
  templateOptions.replaceChildren(...availableTemplates.map((template) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button";
    button.dataset.template = template.id;
    const title = template.project.title;
    const duplicate = availableTemplates.some((other) => other !== template && other.project.title === title);
    button.textContent = duplicate ? `${title}（${template.id}）` : title;
    return button;
  }));
}
renderTemplateOptions();
byId("open-templates").addEventListener("click", () => templateDialog.showModal());
templateOptions.addEventListener("click", (event) => {
  const button = event.target.closest("[data-template]");
  if (!button) return;
  const template = availableTemplates.find(({ id }) => id === button.dataset.template);
  const { width, height } = project;
  remember();
  project = structuredClone(template.project);
  playhead = 0;
  if (template.keepCanvasSize) Object.assign(project, { width, height });
  zoom = 1;
  templateDialog.close();
  render();
});

const refreshTemplatesButton = byId("refresh-templates");
const templateFolderInput = byId("template-folder");
const templateRefreshStatus = byId("template-refresh-status");

async function refreshProjectTemplateDirectory(reportResult) {
  if (!/^https?:$/.test(location.protocol)) return false;
  const initialProject = JSON.stringify(project);
  refreshTemplatesButton.disabled = true;
  try {
    const response = await fetch("./templates/index.json", { cache: "no-store" });
    if (response.status === 404 || !response.headers.get("content-type")?.includes("application/json")) return false;
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "无法读取项目模板目录。");
    availableTemplates = result.templates;
    renderTemplateOptions();
    if (reportResult) {
      templateRefreshStatus.textContent = `已刷新 ${availableTemplates.length} 个模板。`;
    } else if (!history.length && !redoHistory.length && !drag && !stroke &&
        playbackRequest === null && playhead === 0 &&
        !document.activeElement.matches("input, select, textarea") &&
        JSON.stringify(project) === initialProject) {
      // 首次加载采用目录里的默认模板。请求期间的编辑和手动刷新保留当前工程。
      const rail = availableTemplates.find(({ id }) => id === "rail");
      if (rail) {
        project = structuredClone(rail.project);
        render();
        renderPreview();
      }
    }
  } catch (error) {
    templateRefreshStatus.textContent = error.message;
  } finally {
    refreshTemplatesButton.disabled = false;
  }
  return true;
}

async function refreshTemplateIndex(files, directory) {
  refreshTemplatesButton.disabled = true;
  try {
    const jsonFiles = files.filter((file) => file.name.endsWith(".json"))
      .sort((a, b) => a.name < b.name ? -1 : Number(a.name > b.name));
    const templates = await Promise.all(jsonFiles.map(async (file) => {
      try {
        const source = await file.text();
        const project = parseProjectFile(source);
        const { keepCanvasSize = false } = JSON.parse(source);
        if (typeof keepCanvasSize !== "boolean") throw new Error("keepCanvasSize 须为布尔值。");
        return { id: file.name.slice(0, -5), keepCanvasSize, project };
      } catch (error) {
        throw new Error(`${file.name} — ${error.message}`);
      }
    }));
    if (!templates.some(({ id }) => id === "rail")) throw new Error("缺少 rail.json，请选择项目的 templates 目录。");

    if (directory) {
      const handle = await directory.getFileHandle("catalog.js", { create: true });
      const output = await handle.createWritable();
      // 与命令行生成器使用同一格式，供下次离线启动时加载。
      await output.write("// Generated by scripts/build-templates.js from templates/*.json.\n" +
        `const projectTemplates = ${JSON.stringify(templates, null, 2)};\n`);
      await output.close();
    }
    availableTemplates = templates;
    renderTemplateOptions();
    templateRefreshStatus.textContent = directory
      ? `索引已保存，共 ${templates.length} 个模板。`
      : `已刷新 ${templates.length} 个模板，本次打开页面有效。`;
  } catch (error) {
    templateRefreshStatus.textContent = error.message;
  } finally {
    refreshTemplatesButton.disabled = false;
  }
}

refreshTemplatesButton.addEventListener("click", async () => {
  templateRefreshStatus.textContent = "";
  if (/^https?:$/.test(location.protocol) && await refreshProjectTemplateDirectory(true)) return;
  if (typeof window.showDirectoryPicker !== "function") {
    templateFolderInput.click();
    return;
  }
  let directory;
  try {
    directory = await window.showDirectoryPicker({ id: "led-templates", mode: "readwrite" });
  } catch (error) {
    if (error.name !== "AbortError") templateFolderInput.click();
    return;
  }
  try {
    const files = [];
    for await (const handle of directory.values()) {
      if (handle.kind === "file" && handle.name.endsWith(".json")) files.push(await handle.getFile());
    }
    await refreshTemplateIndex(files, directory);
  } catch (error) {
    templateRefreshStatus.textContent = error.message;
  }
});

templateFolderInput.addEventListener("change", () => {
  // 目录上传也包含子目录，只把根目录中的 JSON 当作模板。
  const files = Array.from(templateFolderInput.files).filter((file) => file.webkitRelativePath.split("/").length === 2);
  templateFolderInput.value = "";
  if (files.length) void refreshTemplateIndex(files);
});

function renderPreview() {
  if (!previewDialog.open) return;
  const preset = previewPreset.value;
  let { width, height } = project;
  const invalidSize = preset === "custom" && (!previewWidth.validity.valid || !previewHeight.validity.valid);
  preview.hidden = invalidSize;
  byId("preview-size-error").hidden = !invalidSize;
  if (invalidSize) return;
  if (preset === "custom") {
    width = previewWidth.valueAsNumber;
    height = previewHeight.valueAsNumber;
  } else if (preset) {
    [width, height] = preset.split("x").map(Number);
  }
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
  const cssWidth = Math.max(1, Math.round(width * scale));
  const cssHeight = Math.max(1, Math.round(height * scale));
  preview.style.width = `${cssWidth}px`;
  preview.style.height = `${cssHeight}px`;
  drawView(preview, targetFrame, cssWidth, cssHeight, view);
}

function projectFilename(extension, { title, width, height } = project) {
  const name = Array.from(title.trim()).slice(0, 80).join("").replace(/[<>:"/\\|?*]|[\u0000-\u001f]/g, "_");
  return `${name}-${width}x${height}.${extension}`;
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  // 给浏览器留出读取 Blob 的时间，再释放临时地址。
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const openProjectButton = byId("open-project");
const projectFileInput = byId("project-file-input");

byId("save-project").addEventListener("click", () => {
  const blob = new Blob([serializeProjectFile(project)], { type: "application/json" });
  downloadBlob(blob, projectFilename("json"));
});

openProjectButton.addEventListener("click", () => {
  projectFileInput.click();
});

projectFileInput.addEventListener("change", async () => {
  const file = projectFileInput.files[0];
  projectFileInput.value = "";
  if (!file || openProjectButton.disabled) return;

  openProjectButton.disabled = true;
  let loadedProject;
  try {
    loadedProject = parseProjectFile(await file.text());
  } catch (error) {
    window.alert(error.message);
    return;
  } finally {
    openProjectButton.disabled = false;
  }

  // 校验全部通过后才替换工程，原来的工程可通过一次撤销恢复。
  remember();
  project = loadedProject;
  playhead = 0;
  drag = stroke = layerDrag = editingField = null;
  zoom = 1;
  render();
});

byId("export-png").addEventListener("click", () => {
  pauseAnimation();
  const filename = projectFilename("png");
  // 工程像素帧包含已合成的可见图层。编辑辅助线和目标屏适配绘制在其他画布上。
  nativeFrame.toBlob((blob) => {
    if (!blob) {
      window.alert("无法生成 PNG，请重试。");
      return;
    }
    downloadBlob(blob, filename);
  }, "image/png");
});

function gifFrameTimes(snapshot, duration, fps = 25) {
  const times = new Set([0, duration]);
  for (const layer of snapshot.layers) {
    if (!layer.visible) continue;
    // 20 ms 是常见浏览器能可靠播放的最短 GIF 帧延时。时段对齐到下一个 20 ms 边界。
    const start = Math.ceil((layer.timing?.start ?? 0) / 20) * 20;
    const end = Math.ceil((layerEnd(layer) ?? duration) / 20) * 20;
    times.add(start);
    times.add(end);
    if (layer.scroll && layer.text.trim()) {
      // 每个采样点从起点独立换算，15/20/30 fps 对齐后不会逐帧累积误差。
      for (let frame = 1; ; frame++) {
        const time = start + Math.round(frame * 50 / fps) * 20;
        if (time >= end) break;
        times.add(time);
      }
    }
  }
  return [...times].sort((a, b) => a - b);
}

const exportGifButton = byId("export-gif");
const gifDialog = byId("gif-dialog");
const gifProgress = byId("gif-progress");
const gifSettingsDialog = byId("gif-settings-dialog");
const gifSettingsForm = byId("gif-settings-form");

function updateGifSettings() {
  const { loop, playCount, scale } = gifSettingsForm.elements;
  const customCount = loop.value === "count";
  byId("gif-count-field").hidden = !customCount;
  playCount.disabled = !customCount;
  const factor = Number(scale.value);
  byId("gif-output-size").textContent = "输出尺寸 " + sizeLabel(project.width * factor, project.height * factor) + " 像素";
}

gifSettingsForm.addEventListener("change", updateGifSettings);
gifSettingsForm.addEventListener("reset", () => queueMicrotask(updateGifSettings));
byId("gif-settings-cancel").addEventListener("click", () => gifSettingsDialog.close());
exportGifButton.addEventListener("click", () => {
  if (exportGifButton.disabled) return;
  updateGifSettings();
  gifSettingsDialog.showModal();
});

gifSettingsForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (exportGifButton.disabled) return;
  const { fps, loop, playCount, scale } = gifSettingsForm.elements;
  const factor = Number(scale.value);
  const repeatCount = loop.value === "infinite" ? 0 : loop.value === "once" ? null : playCount.valueAsNumber - 1;
  const snapshot = structuredClone(project);
  const width = snapshot.width * factor;
  const height = snapshot.height * factor;
  const duration = Math.ceil(projectLoopDuration(snapshot) / 20) * 20;
  const times = gifFrameTimes(snapshot, duration, Number(fps.value));
  const canvas = document.createElement("canvas");
  const scaledCanvas = factor === 1 ? canvas : document.createElement("canvas");
  scaledCanvas.width = width;
  scaledCanvas.height = height;
  const context = scaledCanvas.getContext("2d", { willReadFrequently: true });
  context.imageSmoothingEnabled = false;
  const encoder = new LoopGifEncoder(width, height, repeatCount);
  let previousKey;
  let previousTime;
  let lastYield = performance.now();

  exportGifButton.disabled = true;
  gifProgress.value = 0;
  gifSettingsDialog.close();
  gifDialog.showModal();
  try {
    for (const time of times) {
      if (!gifDialog.open) return;
      const visibleLayers = snapshot.layers.filter((layer) => isLayerOnFrame(layer, time));
      const key = frameLayerKey(visibleLayers, time);
      if (time === duration || key !== previousKey) {
        if (previousTime !== undefined) {
          if (factor !== 1) context.drawImage(canvas, 0, 0, width, height);
          const rgba = context.getImageData(0, 0, width, height).data;
          encoder.addFrame(rgba, (time - previousTime) / 10);
        }
        if (time === duration) break;
        drawProjectFrame(canvas, snapshot, visibleLayers, time);
        previousKey = key;
        previousTime = time;
      }
      if (performance.now() - lastYield >= 16) {
        gifProgress.value = time / duration;
        await new Promise((resolve) => setTimeout(resolve, 0));
        lastYield = performance.now();
      }
    }
    downloadBlob(encoder.finish(), projectFilename("gif", { title: snapshot.title, width, height }));
  } catch (error) {
    console.error(error);
    gifDialog.close();
    window.alert("GIF 导出失败，请重试。");
  } finally {
    if (gifDialog.open) gifDialog.close();
    exportGifButton.disabled = false;
    exportGifButton.focus();
  }
});

byId("open-preview").addEventListener("click", () => {
  previewDialog.showModal();
  renderPreview();
});
previewPreset.addEventListener("change", () => {
  customPreviewSize.hidden = previewPreset.value !== "custom";
  if (!customPreviewSize.hidden && previewWidth.value === "" && previewHeight.value === "") {
    previewWidth.value = project.width;
    previewHeight.value = project.height;
  }
  renderPreview();
});
previewWidth.addEventListener("input", renderPreview);
previewHeight.addEventListener("input", renderPreview);
byId("preview-fit").addEventListener("change", renderPreview);
new ResizeObserver(renderBoard).observe(area);
window.addEventListener("resize", renderPreview);

function loopDuration() {
  return projectLoopDuration(project);
}

function isLayerOnFrame(layer, time = playhead) {
  return layer.visible && (!layer.timing ||
    (time >= layer.timing.start && time < layerEnd(layer)));
}

function updatePlaybackControls() {
  updateTrackHead();
  const playing = playbackRequest !== null;
  for (const button of document.querySelectorAll("[data-play]")) {
    button.textContent = playing ? "暂停" : "播放";
  }
  for (const seek of document.querySelectorAll("[data-seek]")) {
    seek.max = loopDuration() - 1;
    seek.value = playhead;
    seek.setAttribute("aria-valuetext", (playhead / 1000).toFixed(3) + " 秒");
  }
  for (const label of document.querySelectorAll("[data-playhead]")) {
    label.textContent = (playhead / 1000).toFixed(3);
  }
}

function scrollStepsAt(layer, time = playhead) {
  if (!layer.scroll) return 0;
  // 每次进入显示时段时从窗口边缘起滚。定位和播放使用同一整数像素位置。
  const elapsed = time - (layer.timing?.start ?? 0);
  return Math.floor(elapsed * layer.scroll.speed / 1000);
}

function frameLayerKey(visibleLayers, time = playhead) {
  return visibleLayers.map((layer) => layer.id + ":" + scrollStepsAt(layer, time)).join(",");
}

function showFrameAt(time) {
  playhead = time;
  updatePlaybackControls();
  // 显隐和滚动像素位置都没变化时沿用上一帧。
  if (frameLayerKey(project.layers.filter((layer) => isLayerOnFrame(layer))) === renderedLayers) return;
  renderNativeFrame();
  renderBoard();
  renderPreview();
}

function advancePlayback(now) {
  playbackRequest = requestAnimationFrame(advancePlayback);
  // 使用单调时钟计算位置，后台标签页停帧也不会累积时序误差。
  showFrameAt(Math.floor(Math.max(0, now - playbackOrigin)) % loopDuration());
}

function pauseAnimation() {
  if (playbackRequest === null) return;
  cancelAnimationFrame(playbackRequest);
  playbackRequest = null;
  updatePlaybackControls();
}

for (const button of document.querySelectorAll("[data-play]")) {
  button.addEventListener("click", () => {
    if (playbackRequest !== null) {
      pauseAnimation();
      return;
    }
    playbackOrigin = performance.now() - playhead;
    playbackRequest = requestAnimationFrame(advancePlayback);
    updatePlaybackControls();
  });
}
for (const seek of document.querySelectorAll("[data-seek]")) {
  seek.addEventListener("input", () => {
    pauseAnimation();
    showFrameAt(seek.valueAsNumber);
  });
}

byId("loop-mode").addEventListener("change", (event) => {
  const automatic = event.target.value === "auto";
  if (automatic === Boolean(project.autoDuration)) return;
  remember();
  project.duration = loopDuration();
  if (automatic) project.autoDuration = true;
  else delete project.autoDuration;
  render();
});

byId("loop-duration").addEventListener("change", (event) => {
  const input = event.target;
  const duration = Math.round(input.valueAsNumber * 1000);
  const error = byId("loop-error");
  const conflicting = project.layers.find((layer) => layerEnd(layer) > duration);
  if (!input.validity.valid || conflicting) {
    error.textContent = conflicting
      ? `请先缩短「${conflicting.name}」的显示时段。`
      : "请输入 0.001–600 秒，最多三位小数。";
    error.hidden = false;
    input.value = loopDuration() / 1000;
    return;
  }
  error.hidden = true;
  if (duration === loopDuration()) return;
  remember();
  project.duration = duration;
  render();
});

function layerRange(layer) {
  return { ...layer.timing, start: layer.timing?.start ?? 0, end: layerEnd(layer) ?? loopDuration() };
}

function timingFields(layer) {
  const { start, end, mode } = layerRange(layer);
  const locked = mode === "once" ? "readonly" : "";
  return `<div class="split-fields">
    <label class="field">开始（秒）<input name="timingStart" type="number" min="0" step="0.001" value="${start / 1000}" required></label>
    <label class="field">结束（秒）<input name="timingEnd" type="number" min="0.001" step="0.001" value="${end / 1000}" ${locked} required></label>
  </div>
  <label class="field">时长（秒）<input name="timingLength" type="number" min="0.001" step="0.001" value="${(end - start) / 1000}" ${locked} required></label>
  <p class="timing-error" role="status" hidden></p>`;
}

// 连续输入文字时只刷新派生字段，保留输入焦点和光标。
function syncOnceTiming(layer) {
  if (layer.timing?.mode !== "once") return;
  const { start, end } = layerRange(layer);
  if (!project.autoDuration) project.duration = loopDuration();
  properties.elements.timingEnd.value = end / 1000;
  properties.elements.timingLength.value = (end - start) / 1000;
  playhead = Math.min(playhead, loopDuration() - 1);
  byId("loop-duration").value = loopDuration() / 1000;
  updatePlaybackControls();
  renderTracks();
}

function changeLayerTiming(input, layer) {
  const { start, end, mode } = layerRange(layer);
  let next;
  if (input.name === "timingMode") {
    const current = layer.timing ? mode ?? "timed" : "always";
    if (input.value === current) return;
    if (input.value === "once" && layer.scroll) next = { mode: "once", start };
    if (input.value === "timed") next = { start, end };
  } else {
    if (input.readOnly) return;
    const value = Math.round(input.valueAsNumber * 1000);
    const length = end - start;
    const old = { timingStart: start, timingEnd: end, timingLength: length }[input.name];
    if (value === old) {
      properties.querySelector(".timing-error").hidden = true;
      return;
    }
    next = { start, end };
    if (input.name === "timingStart") {
      next.start = value;
      next.end = value + length;
    } else {
      next.end = input.name === "timingLength" ? start + value : value;
    }
    if (!input.validity.valid || next.end > maxLoopDuration || next.end <= next.start) {
      input.value = old / 1000;
      const error = properties.querySelector(".timing-error");
      error.textContent = "结束须晚于开始且不超过 600 秒，最多三位小数。";
      error.hidden = false;
      return;
    }
    if (mode === "once") next = { mode, start: next.start };
  }
  remember();
  project.duration = loopDuration();
  if (next) layer.timing = next;
  else delete layer.timing;
  render();
}

// 时间线只保存拖动草稿。工程和历史在松开指针时统一更新。
const tracks = byId("tracks");
const trackStatus = byId("track-status");
let trackDrag = null;

function trackPercent(time) {
  return (100 * time / loopDuration()) + "%";
}

function updateTrackHead() {
  tracks.style.setProperty("--head", trackPercent(playhead));
}

function positionBar(bar, { start, end }) {
  bar.style.left = trackPercent(start);
  bar.style.width = trackPercent(end - start);
  const label = (start / 1000).toFixed(3) + " – " + (end / 1000).toFixed(3) +
    " 秒 · 时长 " + ((end - start) / 1000).toFixed(3) + " 秒";
  bar.title = label;
  return label;
}

function trackTicks(duration) {
  const divisions = duration < 4 ? 1 : 4;
  return Array.from({ length: divisions + 1 }, (_, index) => Math.round(duration * index / divisions));
}

function renderTracks() {
  const duration = loopDuration();
  const marks = trackTicks(duration).map(time => "<span>" + time / 1000 + "</span>").join("");
  tracks.innerHTML = `<div class="track-row track-header"><span>时间（秒）</span>
    <div class="track-lane scale">${marks}<i class="head-grip"></i></div></div>` +
    project.layers.map(layer => `<div class="track-row" data-track="${layer.id}">
      <button type="button" class="track-name" aria-pressed="${project.selected === layer.id}"
        title="${escapeHtml(layer.name)}">${escapeHtml(layer.name)}</button>
      <div class="track-lane"><div class="time-bar${layer.visible ? "" : " muted"}">
        <i data-edge="start"></i><i data-edge="end"></i></div></div></div>`).join("");
  tracks.querySelectorAll(".time-bar").forEach((bar, index) => {
    const layer = project.layers[index];
    bar.classList.toggle("once", layer.timing?.mode === "once");
    positionBar(bar, layerRange(layer));
  });
  updateTrackHead();
}

function selectTrack(id) {
  project.selected = id;
  renderLayers();
  renderProperties();
  renderBoard();
}

tracks.addEventListener("click", event => {
  if (!event.target.matches(".track-name")) return;
  const id = Number(event.target.closest("[data-track]").dataset.track);
  selectTrack(id);
  tracks.querySelector(`[data-track="${id}"] button`).focus({ preventScroll: true });
});

tracks.addEventListener("pointerdown", event => {
  const lane = event.target.closest(".track-lane");
  if (!lane || !event.isPrimary || event.button !== 0 || trackDrag) return;
  event.preventDefault();
  pauseAnimation();
  const bounds = lane.getBoundingClientRect();
  const bar = event.target.closest(".time-bar");
  const edge = event.target.dataset.edge;
  const id = Number(lane.parentElement.dataset.track);
  tracks.setPointerCapture(event.pointerId);
  trackDrag = { pointer: event.pointerId, origin: event.clientX, bounds, duration: loopDuration() };
  if (!bar) {
    moveTrack(event);
    return;
  }
  const narrow = bar.offsetWidth < 28;
  selectTrack(id);
  const layer = selectedLayer();
  trackDrag.original = layerRange(layer);
  trackDrag.edge = narrow || layer.timing?.mode === "once" ? undefined : edge;
  trackDrag.layer = layer;
  trackDrag.bar = tracks.querySelector(`[data-track="${id}"] .time-bar`);
  moveTrack(event);
});

// 按屏幕像素定义吸附范围，缩放或更换时长后手感保持一致。
function snapTrackOffset(draft, offset, anchors, min, max, event) {
  if (!byId("track-snap").checked || event.altKey) return offset;
  const targets = trackTicks(draft.duration);
  if (draft.layer) targets.push(playhead);
  for (const layer of project.layers) {
    if (layer !== draft.layer && layer.timing) targets.push(layer.timing.start, layerEnd(layer));
  }
  let best = offset;
  let distance = 8 * draft.duration / draft.bounds.width;
  for (const anchor of anchors) {
    for (const target of targets) {
      const candidate = target - anchor;
      const gap = Math.abs(candidate - offset);
      if (candidate >= min && candidate <= max && gap < distance) {
        best = candidate;
        distance = gap;
      }
    }
  }
  return best;
}

function moveTrack(event) {
  const draft = trackDrag;
  if (draft?.pointer !== event.pointerId) return;
  const duration = draft.duration;
  const msPerPixel = duration / draft.bounds.width;
  if (!draft.layer) {
    const time = Math.round((event.clientX - draft.bounds.left) * msPerPixel);
    showFrameAt(clamp(snapTrackOffset(draft, time, [0], 0, duration, event), 0, duration - 1));
    return;
  }
  const delta = Math.round((event.clientX - draft.origin) * msPerPixel);
  let { start, end } = draft.original;
  if (event.clientX !== draft.origin) {
    if (draft.edge === "start") {
      start += clamp(snapTrackOffset(draft, delta, [start], -start, end - start - 1, event), -start, end - start - 1);
    } else if (draft.edge === "end") {
      end += clamp(snapTrackOffset(draft, delta, [end], start + 1 - end, duration - end, event), start + 1 - end, duration - end);
    } else {
      // 单次播放允许向右推迟起点，松手后再扩展时间轴，拖动期间保持比例稳定。
      const limit = draft.layer.timing?.mode === "once" ? maxLoopDuration : duration;
      const shift = clamp(snapTrackOffset(draft, delta, [start, end], -start, limit - end, event), -start, limit - end);
      start += shift;
      end += shift;
    }
  }
  draft.next = { start, end };
  trackStatus.textContent = positionBar(draft.bar, draft.next);
}

function finishTrack(event) {
  const draft = trackDrag;
  if (!draft || (event.pointerId !== undefined && draft.pointer !== event.pointerId)) return;
  if (event.type === "pointerup") moveTrack(event);
  trackDrag = null;
  trackStatus.textContent = "";
  if (tracks.hasPointerCapture(draft.pointer)) tracks.releasePointerCapture(draft.pointer);
  if (!draft.layer) return;
  const { original, next, layer } = draft;
  if (event.type === "pointerup" && layer === selectedLayer() &&
      (original.start !== next.start || original.end !== next.end)) {
    remember();
    project.duration = loopDuration();
    layer.timing = original.mode === "once" ? { mode: "once", start: next.start } : next;
    render();
  } else {
    renderTracks();
  }
}

tracks.addEventListener("pointermove", moveTrack);
for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
  tracks.addEventListener(type, finishTrack);
}
document.addEventListener("keydown", event => {
  if (trackDrag && event.key === "Escape") finishTrack(event);
});
window.addEventListener("blur", finishTrack);

if (window.matchMedia("(max-width: 800px)").matches) tracks.parentElement.open = false;
render();
void refreshProjectTemplateDirectory(false);
