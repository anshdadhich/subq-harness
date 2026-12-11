import { mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const SIZE = 256;
const VIEW = 600;
const pixels = new Uint8Array(SIZE * SIZE * 4);

function fillRect(x0, y0, w, h, [r, g, b]) {
  const left = Math.round(x0);
  const top = Math.round(y0);
  const right = Math.round(x0 + w);
  const bottom = Math.round(y0 + h);
  for (let y = Math.max(0, top); y < Math.min(SIZE, bottom); y++) {
    for (let x = Math.max(0, left); x < Math.min(SIZE, right); x++) {
      const index = (y * SIZE + x) * 4;
      pixels[index] = r;
      pixels[index + 1] = g;
      pixels[index + 2] = b;
      pixels[index + 3] = 255;
    }
  }
}

const scale = SIZE / VIEW;
const unit = 143.13 * scale;
const squares = [
  [84.81, 85.57, [254, 226, 53]],
  [227.94, 228.7, [136, 136, 136]],
  [371.07, 85.57, [47, 73, 158]],
  [371.07, 371.84, [63, 125, 60]],
  [84.81, 371.84, [234, 83, 36]],
];
for (const [x, y, color] of squares) fillRect(x * scale, y * scale, unit, unit, color);

const stride = SIZE * 4 + 1;
const raw = Buffer.alloc(SIZE * stride);
for (let y = 0; y < SIZE; y++) {
  raw[y * stride] = 0;
  Buffer.from(pixels.buffer, y * SIZE * 4, SIZE * 4).copy(raw, y * stride + 1);
}

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typeBuffer = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])));
  return Buffer.concat([length, typeBuffer, data, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8;
ihdr[9] = 6;

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);

mkdirSync("build", { recursive: true });
writeFileSync("build/icon.png", png);
console.log(`wrote build/icon.png (${SIZE}x${SIZE}, ${png.length} bytes)`);
