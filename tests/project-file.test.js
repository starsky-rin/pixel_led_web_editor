"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const scripts = ["fonts/bitmap.js", "project-file.js"].map((file) =>
  fs.readFileSync(path.join(__dirname, "../src", file), "utf8"));
const { parseProjectFile, serializeProjectFile } = vm.runInNewContext(
  `${scripts.join("\n")}\n({ parseProjectFile, serializeProjectFile })`,
);

const project = {
  title: "铁路方向幕",
  width: 64,
  height: 20,
  selected: 8,
  layers: [
    { id: 8, name: "笔迹", type: "pixels", x: -2, y: 3, w: 8, h: 4, visible: true, pixels: { "0,0": "#00ff22", "10,3": "#ff00ff" } },
    { id: 4, name: "目的地", type: "text", x: 23, y: 2, w: 40, h: 16, visible: true, color: "#ffb73e", text: "东京", font: "liora", size: 16 },
    { id: 2, name: "底色", type: "block", x: 0, y: 0, w: 18, h: 20, visible: false, color: "#c83224" },
  ],
};

test("保存并打开工程会恢复图层次序、属性和已裁切的笔迹", () => {
  const json = serializeProjectFile(project);
  assert.equal(JSON.parse(json).version, 1);
  const restored = parseProjectFile(json);
  assert.deepEqual(JSON.parse(JSON.stringify(restored)), project);
});

test("工程标题保留中文和文件名特殊字符，拒绝空白标题", () => {
  const title = "快速｜新宿 / Shinjuku";
  assert.equal(parseProjectFile(serializeProjectFile({ ...project, title })).title, title);
  for (const invalid of ["", "   ", "　"]) {
    assert.throws(() => parseProjectFile(serializeProjectFile({ ...project, title: invalid })), /名称/);
  }
});

test("可以打开没有图层的空白工程", () => {
  const blank = { ...project, layers: [], selected: null };
  const restored = parseProjectFile(serializeProjectFile(blank));
  assert.deepEqual(JSON.parse(JSON.stringify(restored)), blank);
});

test("拒绝截断文件、其他 JSON 和不支持的版本", () => {
  const file = JSON.parse(serializeProjectFile(project));
  assert.throws(() => parseProjectFile('{"format":'), /JSON/);
  assert.throws(() => parseProjectFile("{}"), /工程文件/);
  assert.throws(() => parseProjectFile(JSON.stringify({ ...file, version: 3 })), /格式版本/);
});

test("拒绝无效尺寸、重复图层编号及超出支持范围的绘制数据", () => {
  const [pixels, text, block] = project.layers;
  for (const invalid of [
    { ...project, width: 513 },
    { ...project, layers: [pixels, { ...block, id: pixels.id }] },
    { ...project, layers: [{ ...pixels, pixels: { "512,0": "#112233" } }] },
    { ...project, layers: [{ ...pixels, pixels: { "0,0": '"><img>' } }] },
    { ...project, layers: [{ ...text, size: 5 }] },
    { ...project, layers: [{ ...text, font: "toString" }] },
  ]) {
    assert.throws(() => parseProjectFile(serializeProjectFile(invalid)), /无效/);
  }
});

test("动画工程写入版本 2 并恢复循环时长、各层显示时段和滚动设置", () => {
  const animated = { ...project, duration: 4000,
    layers: project.layers.map((layer, index) => index === 1
      ? { ...layer, timing: { start: 2000, end: 4000 }, scroll: { direction: "left", speed: 24 } } : layer) };
  const json = serializeProjectFile(animated);
  assert.equal(JSON.parse(json).version, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(parseProjectFile(json))), animated);
  for (const timing of [{ start: 2, end: 2 }, { start: 0, end: 4001 }, { start: 0.5, end: 3 }]) {
    const invalid = { ...animated, layers: [{ ...animated.layers[0], timing }] };
    assert.throws(() => parseProjectFile(serializeProjectFile(invalid)), /显示时段/);
  }
  const invalidScroll = { ...animated, layers: [{ ...animated.layers[1], scroll: { direction: "left", speed: 0 } }] };
  assert.throws(() => parseProjectFile(serializeProjectFile(invalidScroll)), /滚动设置/);
  assert.throws(() => parseProjectFile(serializeProjectFile({ ...animated, duration: 0 })), /循环时长/);
});

test("自动时长随最后一个指定时段保存，旧版读取仍有有效的数值时长", () => {
  const done = { ...project, duration: 4000, autoDuration: true, layers: [
    { ...project.layers[0], timing: { start: 2000, end: 7500 } },
    { ...project.layers[1], timing: { start: 0, end: 3100 } },
  ] };
  const file = JSON.parse(serializeProjectFile(done));
  assert.equal(file.project.duration, 7500);
  assert.equal(parseProjectFile(JSON.stringify(file)).autoDuration, true);
  assert.equal(JSON.parse(serializeProjectFile({ ...done, layers: [] })).project.duration, 4000);
  file.project.autoDuration = "yes";
  assert.throws(() => parseProjectFile(JSON.stringify(file)), /自动时长/);
});

test("单次播放保留非零起点并拒绝不支持的时段类型", () => {
  const layer = { ...project.layers[1], scroll: { direction: "left", speed: 20 },
    timing: { mode: "once", start: 1250 } };
  const animated = { ...project, duration: 8000, layers: [layer] };
  const restored = parseProjectFile(serializeProjectFile(animated));
  assert.equal(restored.layers[0].timing.start, 1250);
  assert.equal(restored.layers[0].timing.mode, "once");
  for (const invalid of [
    { ...layer, scroll: undefined },
    { ...layer, timing: { mode: "unknown", start: 0, end: 1000 } },
    { ...layer, timing: { mode: "once", start: 8000 } },
  ]) {
    assert.throws(() => parseProjectFile(serializeProjectFile({ ...animated, layers: [invalid] })), /显示时段/);
  }
});
