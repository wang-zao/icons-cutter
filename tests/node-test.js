// Headless sanity tests for the pure-logic modules (no DOM needed).
global.window = {};
require("../js/utils.js");
require("../js/detect.js");
const IC = global.window.IC;

let pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; console.log("  ✓ " + msg); }
  else { fail++; console.log("  ✗ " + msg); }
}

// ---- build a synthetic RGBA "image" ----
function makeImage(W, H) {
  const data = new Uint8ClampedArray(W * H * 4);
  return { data, width: W, height: H };
}
function fillRect(img, x, y, w, h, a = 255) {
  for (let yy = y; yy < y + h; yy++)
    for (let xx = x; xx < x + w; xx++) {
      const i = (yy * img.width + xx) * 4;
      img.data[i] = 80; img.data[i + 1] = 160; img.data[i + 2] = 240; img.data[i + 3] = a;
    }
}

const params = {
  mode: "grid", gridAuto: "auto", gridRows: 2, gridCols: 3,
  alphaThreshold: 12, noiseArea: 10, minSize: 3, mergeGap: 6,
  ignoreLabel: false, snapSquare: false,
};

console.log("Test 1: clean 2×3 grid");
{
  const img = makeImage(100, 70);
  const cols = [10, 40, 70], rows = [10, 40];
  for (const ry of rows) for (const cx of cols) fillRect(img, cx, ry, 10, 10);
  img.data[(60 * 100 + 5) * 4 + 3] = 255; // single-pixel noise
  const icons = IC.detect(img, params);
  ok(icons.length === 6, `found 6 icons (got ${icons.length})`);
  // reading order: first three on top row, left→right
  ok(icons[0].x === 10 && icons[0].y === 10, "icon[0] is top-left");
  ok(icons[2].x === 70 && icons[2].y === 10, "icon[2] is top-right");
  ok(icons[3].y === 40, "icon[3] starts second row");
  ok(icons[0].w === 10 && icons[0].h === 10, "tight bbox is 10×10");
}

console.log("Test 2: broken icon merges via mergeGap");
{
  const img = makeImage(60, 30);
  // two fragments 4px apart -> one icon
  fillRect(img, 10, 10, 8, 8);
  fillRect(img, 22, 10, 8, 8);
  const icons = IC.detect(img, { ...params, mode: "proximity" });
  ok(icons.length === 1, `merged into 1 icon (got ${icons.length})`);
  ok(icons[0].w === 20, `merged width spans both (got ${icons[0].w})`);
}

console.log("Test 3: noise filter drops tiny specks");
{
  const img = makeImage(40, 40);
  fillRect(img, 5, 5, 12, 12); // real
  fillRect(img, 30, 30, 2, 2); // 4px speck < noiseArea 10
  const icons = IC.detect(img, { ...params, mode: "proximity" });
  ok(icons.length === 1, `kept only the real icon (got ${icons.length})`);
}

console.log("Test 4: bottom-label stripping");
{
  const img = makeImage(40, 50);
  fillRect(img, 8, 5, 24, 24);   // main body
  fillRect(img, 16, 38, 8, 4);   // small mark below
  const noStrip = IC.detect(img, { ...params, mode: "proximity", mergeGap: 40 });
  const strip = IC.detect(img, { ...params, mode: "proximity", mergeGap: 40, ignoreLabel: true, noiseArea: 4 });
  ok(noStrip[0].h > 30, `without strip includes label (h=${noStrip[0].h})`);
  ok(strip[0].h <= 26, `with strip excludes label (h=${strip[0].h})`);
}

console.log("Test 5: manual grid R×C");
{
  const img = makeImage(100, 70);
  const cols = [10, 40, 70], rows = [10, 40];
  for (const ry of rows) for (const cx of cols) fillRect(img, cx, ry, 10, 10);
  const icons = IC.detect(img, { ...params, gridAuto: "manual", gridRows: 2, gridCols: 3 });
  ok(icons.length === 6, `manual 2×3 found 6 (got ${icons.length})`);
}

console.log("Test 6: ZIP container is well-formed");
{
  const enc = new TextEncoder();
  const files = [
    { name: "a.txt", data: enc.encode("hello") },
    { name: "b.txt", data: enc.encode("world!!") },
  ];
  const blob = IC.utils.buildZip(files);
  ok(blob && blob.size > 0, "buildZip returns a non-empty Blob");
  blob.arrayBuffer().then((buf) => {
    const dv = new DataView(buf);
    ok(dv.getUint32(0, true) === 0x04034b50, "starts with local file header signature");
    const tail = new DataView(buf, buf.byteLength - 22);
    ok(tail.getUint32(0, true) === 0x06054b50, "ends with EOCD signature");
    ok(tail.getUint16(10, true) === 2, "EOCD records 2 entries");
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  });
}
