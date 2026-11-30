#!/usr/bin/env node
// Draws the toolbar icons (a pointer arrow) as PNGs, no dependencies.
//   idle:   grey outline          → extension/icons/<size>.png
//   active: filled blue pointer   → extension/icons/active-<size>.png
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'extension', 'icons');
const POINTER = [[4.5, 4.5], [20.5, 11], [13.4, 13.4], [11, 20.5]]; // on a 24×24 grid
const STROKE = 2;
const SAMPLES = 4;

function distanceToSegment(px, py, [ax, ay], [bx, by]) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function inside(px, py) {
  let hit = false;
  for (let i = 0, j = POINTER.length - 1; i < POINTER.length; j = i++) {
    const [xi, yi] = POINTER[i];
    const [xj, yj] = POINTER[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

function covered(px, py, filled) {
  const edge = Math.min(...POINTER.map((point, i) => distanceToSegment(px, py, point, POINTER[(i + 1) % POINTER.length])));
  return edge <= STROKE / 2 || (filled && inside(px, py));
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body) >>> 0);
  return Buffer.concat([length, body, crc]);
}

function png(size, [r, g, b], filled) {
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let hits = 0;
      for (let sy = 0; sy < SAMPLES; sy++) {
        for (let sx = 0; sx < SAMPLES; sx++) {
          const px = ((x + (sx + 0.5) / SAMPLES) / size) * 24;
          const py = ((y + (sy + 0.5) / SAMPLES) / size) * 24;
          if (covered(px, py, filled)) hits++;
        }
      }
      const offset = y * stride + 1 + x * 4;
      raw[offset] = r;
      raw[offset + 1] = g;
      raw[offset + 2] = b;
      raw[offset + 3] = Math.round((hits / (SAMPLES * SAMPLES)) * 255);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

fs.mkdirSync(OUT, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  fs.writeFileSync(path.join(OUT, `${size}.png`), png(size, [0x6b, 0x72, 0x80], false));
  fs.writeFileSync(path.join(OUT, `active-${size}.png`), png(size, [0x3b, 0x82, 0xf6], true));
}
console.log(`Icons written to ${OUT}`);
