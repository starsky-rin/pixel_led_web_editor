"use strict";

const pixelFontFamilies = {
  "fusion-bold": "缝合粗像素", liora: "小莉電芯黑 10×12", denki: "DenkiChip",
  terrarum: "Terrarum Sans Bitmap", fusion: "缝合像素字体", cg: "CG pixel 4x5 mono",
  unifont: "GNU Unifont", zheng: "正格点黑 16", wqy: "文泉驿点阵宋体",
};
const pixelFontSizes = {
  "fusion-bold": [8, 10, 12], liora: [12, 16, 18], denki: [12],
  terrarum: [20], fusion: [8, 10, 12], cg: [4, 5, 8, 10, 12],
  unifont: [16], zheng: [16], wqy: [12, 13, 14, 15, 16],
};
const decodedPixelFonts = new Map();

function pixelGlyphs(face) {
  if (decodedPixelFonts.has(face)) return decodedPixelFonts.get(face);

  // 格式依次为 Unicode 码位、步进、宽高、BBX 偏移和原始 BDF 行位图。
  const bytes = Uint8Array.from(atob(pixelFontData[face]), (byte) => byte.charCodeAt(0));
  const data = new DataView(bytes.buffer);
  const glyphs = new Map();
  for (let start = 0; start < bytes.length;) {
    const advance = data.getUint8(start + 4);
    const w = data.getUint8(start + 5);
    const h = data.getUint8(start + 6);
    const x = data.getInt8(start + 7);
    const y = data.getInt8(start + 8);
    const stride = Math.ceil(w / 8);
    const end = start + 9 + stride * h;
    glyphs.set(data.getUint32(start), { advance, w, h, x, y, stride, rows: bytes.subarray(start + 9, end) });
    start = end;
  }
  decodedPixelFonts.set(face, glyphs);
  return glyphs;
}

function compactCgGlyph(glyph, character) {
  if (character === " ") return { ...glyph, advance: 3 };
  if (glyph.h <= 4) return glyph;

  // 保留原有像素列。合并差异最小的相邻行，优先合并内部行以保留上下轮廓。
  const rows = Array.from(glyph.rows);
  let mergeAt = 0;
  let bestScore = Infinity;
  for (let row = 0; row < rows.length - 1; row += 1) {
    let difference = rows[row] ^ rows[row + 1];
    let score = Math.abs(row - (rows.length - 2) / 2);
    while (difference) {
      score += rows.length;
      difference &= difference - 1;
    }
    if (score < bestScore) {
      bestScore = score;
      mergeAt = row;
    }
  }
  rows.splice(mergeAt, 2, rows[mergeAt] | rows[mergeAt + 1]);
  return { ...glyph, h: rows.length, rows };
}

function layoutPixelText(layer) {
  const isCg = layer.font === "cg";
  const compact = isCg && layer.size === 4;
  const nativeSize = { cg: 5, liora: 12 }[layer.font] ?? layer.size;
  const glyphs = pixelGlyphs(isCg ? "cg" : `${layer.font}-${nativeSize}`);
  // 放大档映射到整数像素；CG 的 4 px 档已单独压到四行。
  const scale = compact ? 1 : layer.size / nativeSize;
  const run = Array.from(layer.text.normalize("NFC"), (character) => {
    const glyph = glyphs.get(character.codePointAt(0)) ?? glyphs.get(63);
    return compact ? compactCgGlyph(glyph, character) : glyph;
  });
  const visible = run.filter((glyph) => glyph.w && glyph.h);
  if (!visible.length) return null;
  const width = run.reduce((total, glyph) => total + glyph.advance, 0);
  const last = run.at(-1);
  const lineWidth = compact && last.w ? width - last.advance + last.x + last.w : width;
  const top = Math.max(...visible.map((glyph) => glyph.y + glyph.h));
  const bottom = Math.min(...visible.map((glyph) => glyph.y));
  let first = 0;
  let end = 0;
  let left = layer.x + Math.floor((layer.w - Math.round(lineWidth * scale)) / 2);
  if (layer.scroll) {
    // 使用字形边界处理带偏移的字体，并在图层的固定窗口内裁切。
    let pen = 0;
    first = Infinity;
    end = -Infinity;
    for (const glyph of run) {
      if (glyph.w && glyph.h) {
        first = Math.min(first, Math.round((pen + glyph.x) * scale));
        end = Math.max(end, Math.round((pen + glyph.x + glyph.w) * scale));
      }
      pen += glyph.advance;
    }
  }
  return { run, scale, top, bottom, first, end, left, travel: layer.w + end - first };
}

function drawPixelText(context, layer, scrollSteps = 0) {
  const layout = layoutPixelText(layer);
  if (!layout) return;
  const { run, scale, top, bottom, first, end, travel } = layout;
  let left = layout.left;
  if (layer.scroll) {
    const step = scrollSteps % travel;
    left = layer.scroll.direction === "left"
      ? layer.x + layer.w - first - step
      : layer.x - end + step;
  }
  const baseline = layer.y + Math.floor((layer.h - Math.round((top - bottom) * scale)) / 2) + Math.round(top * scale);

  context.save();
  context.beginPath();
  context.rect(layer.x, layer.y, layer.w, layer.h);
  context.clip();
  context.fillStyle = layer.color;
  let pen = 0;
  for (const glyph of run) {
    for (let y = 0; y < glyph.h; y += 1) {
      const baselineOffset = y - glyph.y - glyph.h;
      const row = baseline + Math.round(baselineOffset * scale);
      const height = baseline + Math.round((baselineOffset + 1) * scale) - row;
      for (let x = 0; x < glyph.w; x += 1) {
        if (!(glyph.rows[y * glyph.stride + Math.floor(x / 8)] & (0x80 >> (x % 8)))) continue;
        const penOffset = pen + glyph.x + x;
        const column = left + Math.round(penOffset * scale);
        const pixelWidth = left + Math.round((penOffset + 1) * scale) - column;
        context.fillRect(column, row, pixelWidth, height);
      }
    }
    pen += glyph.advance;
  }
  context.restore();
}
