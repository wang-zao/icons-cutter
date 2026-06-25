// Generates a realistic transparent PNG icon sheet for testing:
// 6×5 grid, anti-aliased shapes, soft drop shadows, slight per-icon offset
// and size variation, plus a couple of tiny stray specks.
const fs = require("fs");
const zlib = require("zlib");

const COLS = 6, ROWS = 5, CELL = 100;
const W = COLS * CELL, H = ROWS * CELL;
const buf = new Float64Array(W * H * 4); // premultiplied-ish RGBA accumulator

// simple deterministic PRNG
let seed = 1234567;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

function blend(x, y, r, g, b, a) {
  x = Math.round(x); y = Math.round(y);
  if (x < 0 || y < 0 || x >= W || y >= H || a <= 0) return;
  const i = (y * W + x) * 4;
  const dstA = buf[i + 3];
  const outA = a + dstA * (1 - a);
  if (outA <= 0) return;
  buf[i] = (r * a + buf[i] * dstA * (1 - a)) / outA;
  buf[i + 1] = (g * a + buf[i + 1] * dstA * (1 - a)) / outA;
  buf[i + 2] = (b * a + buf[i + 2] * dstA * (1 - a)) / outA;
  buf[i + 3] = outA;
}

function softShadow(cx, cy, rad) {
  const sx = cx + 4, sy = cy + 6, sigma = rad * 0.9;
  const R = Math.ceil(rad + 16);
  for (let y = sy - R; y <= sy + R; y++)
    for (let x = sx - R; x <= sx + R; x++) {
      const d2 = (x - sx) ** 2 + (y - sy) ** 2;
      const a = 0.35 * Math.exp(-d2 / (2 * sigma * sigma));
      if (a > 0.004) blend(x, y, 10, 10, 20, a);
    }
}

function circle(cx, cy, rad, col) {
  for (let y = cy - rad - 1; y <= cy + rad + 1; y++)
    for (let x = cx - rad - 1; x <= cx + rad + 1; x++) {
      const d = Math.hypot(x - cx, y - cy);
      const cov = Math.max(0, Math.min(1, rad - d + 0.5));
      if (cov > 0) blend(x, y, col[0], col[1], col[2], cov);
    }
}

function roundRect(cx, cy, half, col) {
  for (let y = cy - half - 1; y <= cy + half + 1; y++)
    for (let x = cx - half - 1; x <= cx + half + 1; x++) {
      const dx = Math.abs(x - cx) - half + 8, dy = Math.abs(y - cy) - half + 8;
      const d = Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) - 8;
      const cov = Math.max(0, Math.min(1, -d + 0.5));
      if (cov > 0) blend(x, y, col[0], col[1], col[2], cov);
    }
}

const palette = [
  [76, 141, 255], [62, 207, 142], [255, 159, 67], [255, 93, 108],
  [180, 120, 255], [255, 206, 84], [80, 200, 220], [240, 110, 170],
];

for (let r = 0; r < ROWS; r++)
  for (let c = 0; c < COLS; c++) {
    const baseX = c * CELL + CELL / 2 + (rnd() * 12 - 6); // slight offset
    const baseY = r * CELL + CELL / 2 + (rnd() * 12 - 6);
    const rad = 26 + rnd() * 12; // size variation
    const col = palette[(r * COLS + c) % palette.length];
    softShadow(baseX, baseY, rad);
    if ((r + c) % 2 === 0) circle(baseX, baseY, rad, col);
    else roundRect(baseX, baseY, rad, col);
  }

// a couple of stray specks (noise)
blend(5, 5, 200, 200, 200, 0.9);
blend(W - 4, H - 8, 200, 200, 200, 0.8);

// ---- encode PNG (truecolor + alpha) ----
const raw = Buffer.alloc(H * (W * 4 + 1));
let p = 0;
for (let y = 0; y < H; y++) {
  raw[p++] = 0; // filter: none
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    raw[p++] = Math.round(buf[i]) & 255;
    raw[p++] = Math.round(buf[i + 1]) & 255;
    raw[p++] = Math.round(buf[i + 2]) & 255;
    raw[p++] = Math.round(buf[i + 3] * 255) & 255;
  }
}

const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(b) { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const t = Buffer.from(type);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk("IHDR", ihdr),
  chunk("IDAT", zlib.deflateSync(raw)),
  chunk("IEND", Buffer.alloc(0)),
]);

const out = __dirname + "/../samples/sample-sheet.png";
fs.mkdirSync(__dirname + "/../samples", { recursive: true });
fs.writeFileSync(out, png);
console.log(`wrote ${out} (${W}×${H}, ${png.length} bytes)`);
