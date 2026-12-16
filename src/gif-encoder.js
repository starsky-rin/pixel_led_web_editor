"use strict";

// GIF 使用每帧调色板。普通点阵项目保留原色，超过 256 色时使用 RGB 3-3-2。
function gifPalette(rgba) {
  const colors = new Map();
  const palette = [];
  const indices = new Uint8Array(rgba.length / 4);
  for (let pixel = 0; pixel < indices.length; pixel++) {
    const offset = pixel * 4;
    const red = rgba[offset];
    const green = rgba[offset + 1];
    const blue = rgba[offset + 2];
    const color = (red << 16) | (green << 8) | blue;
    if (!colors.has(color)) {
      if (colors.size === 256) return gifReducedPalette(rgba, indices);
      colors.set(color, colors.size);
      palette.push(red, green, blue);
    }
    indices[pixel] = colors.get(color);
  }
  return { palette, indices };
}

function gifReducedPalette(rgba, indices) {
  const palette = [];
  for (let index = 0; index < 256; index++) {
    palette.push(Math.round((index >> 5) * 255 / 7),
      Math.round(((index >> 2) & 7) * 255 / 7), (index & 3) * 85);
  }
  for (let pixel = 0; pixel < indices.length; pixel++) {
    const offset = pixel * 4;
    const red = Math.round(rgba[offset] * 7 / 255);
    const green = Math.round(rgba[offset + 1] * 7 / 255);
    const blue = Math.round(rgba[offset + 2] * 3 / 255);
    indices[pixel] = (red << 5) | (green << 2) | blue;
  }
  return { palette, indices };
}

function gifLzw(indices, minimumBits) {
  const clear = 1 << minimumBits;
  const end = clear + 1;
  const dictionary = new Map();
  const bytes = [];
  let nextCode = end + 1;
  let codeBits = minimumBits + 1;
  let pending = 0;
  let pendingBits = 0;

  function writeCode(code) {
    pending |= code << pendingBits;
    pendingBits += codeBits;
    while (pendingBits >= 8) {
      bytes.push(pending & 255);
      pending >>>= 8;
      pendingBits -= 8;
    }
  }

  writeCode(clear);
  let prefix = indices[0];
  for (let index = 1; index < indices.length; index++) {
    const suffix = indices[index];
    const key = (prefix << 8) | suffix;
    if (dictionary.has(key)) {
      prefix = dictionary.get(key);
      continue;
    }
    writeCode(prefix);
    // 解码器读到本次代码后才添加前一个字典项，码宽在此时与它同步。
    if (nextCode === 1 << codeBits && codeBits < 12) codeBits++;
    if (nextCode < 4096) {
      dictionary.set(key, nextCode++);
    } else {
      writeCode(clear);
      dictionary.clear();
      nextCode = end + 1;
      codeBits = minimumBits + 1;
    }
    prefix = suffix;
  }
  writeCode(prefix);
  if (nextCode === 1 << codeBits && codeBits < 12) codeBits++;
  writeCode(end);
  if (pendingBits) bytes.push(pending & 255);
  return bytes;
}

const gifWord = (number) => [number & 255, number >>> 8];

class LoopGifEncoder {
  constructor(width, height, repeatCount = 0) {
    this.width = width;
    this.height = height;
    const header = new TextEncoder().encode("GIF89a");
    this.parts = [header, Uint8Array.of(...gifWord(width), ...gifWord(height), 0x70, 0, 0)];
    // GIF 记录首次播放后的重复次数。0 表示无限循环，播放一次时省略扩展块。
    if (repeatCount !== null) {
      const loopId = new TextEncoder().encode("NETSCAPE2.0");
      this.parts.push(Uint8Array.of(0x21, 0xff, 11, ...loopId, 3, 1, ...gifWord(repeatCount), 0));
    }
  }

  addFrame(rgba, delay) {
    const { palette, indices } = gifPalette(rgba);
    const tableBits = Math.max(1, Math.ceil(Math.log2(palette.length / 3)));
    const minimumBits = Math.max(2, tableBits);
    const table = new Uint8Array(3 << tableBits);
    table.set(palette);
    const compressed = gifLzw(indices, minimumBits);
    const bytes = Uint8Array.of(
      0x21, 0xf9, 4, 0x04, ...gifWord(delay), 0, 0,
      0x2c, 0, 0, 0, 0, ...gifWord(this.width), ...gifWord(this.height), 0x80 | (tableBits - 1),
      ...table, minimumBits,
    );
    const blocks = new Uint8Array(compressed.length + Math.ceil(compressed.length / 255) + 1);
    let offset = 0;
    for (let start = 0; start < compressed.length; start += 255) {
      const block = compressed.slice(start, start + 255);
      blocks[offset++] = block.length;
      blocks.set(block, offset);
      offset += block.length;
    }
    this.parts.push(bytes, blocks);
  }

  finish() {
    return new Blob([...this.parts, Uint8Array.of(0x3b)], { type: "image/gif" });
  }
}
