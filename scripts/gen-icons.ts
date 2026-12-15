/**
 * 生成 PWA 图标（纯 Node，无 canvas 依赖：手写 PNG 编码 + 几何绘制）。
 * 运行：npx tsx scripts/gen-icons.ts
 */
import fs from 'node:fs';
/* eslint-disable no-console */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  // 每行前加 filter 0
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 4)] = 0;
    rgba.subarray(y * width * 4, (y + 1) * width * 4).forEach((v, i) => {
      raw[y * (1 + width * 4) + 1 + i] = v;
    });
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 深墨蓝底 + 鎏金菱形 + 内芯 + 底点 */
function drawIcon(size: number): Uint8Array {
  const px = new Uint8Array(size * size * 4);
  const set = (x: number, y: number, r: number, g: number, b: number, a = 255) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const i = (y * size + x) * 4;
    px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = a;
  };
  // 底（圆角）
  const c = size / 2;
  const R = size * 0.46;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x + 0.5 - c, y + 0.5 - c);
      if (d <= R) set(x, y, 14, 22, 34);
    }
  }
  // 外菱形（描边）
  const gold = [200, 169, 110];
  const bright = [232, 207, 154];
  const cx = c, cy = c - size * 0.04;
  const wHalf = size * 0.36, hHalf = size * 0.19;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x + 0.5 - cx) / wHalf;
      const dy = (y + 0.5 - cy) / hHalf;
      const d = Math.abs(dx) + Math.abs(dy);
      if (d <= 1.0 && d > 0.86) set(x, y, gold[0], gold[1], gold[2]);
      if (d <= 0.6) set(x, y, bright[0], bright[1], bright[2], 235);
    }
  }
  // 底点
  const dotY = Math.round(c + size * 0.26);
  for (let y = dotY - size * 0.045; y < dotY + size * 0.045; y++) {
    for (let x = c - size * 0.045; x < c + size * 0.045; x++) {
      if (Math.hypot(x - c, y - dotY) <= size * 0.045) set(Math.round(x), Math.round(y), bright[0], bright[1], bright[2]);
    }
  }
  return px;
}

const dir = path.resolve(__dirname, '../public/icons');
fs.mkdirSync(dir, { recursive: true });
for (const size of [192, 512]) {
  const png = encodePng(size, size, drawIcon(size));
  fs.writeFileSync(path.join(dir, `icon-${size}.png`), png);
  console.log(`icon-${size}.png (${png.length} bytes)`);
}
