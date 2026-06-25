/* global window */
// Global namespace for the Icon Cutter app.
window.IC = window.IC || {};

(function (IC) {
  "use strict";

  const U = {};

  // ---------- math / geometry ----------
  U.clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

  // Axis-aligned rectangle helpers. Rects are {x, y, w, h}.
  U.rectUnion = (a, b) => {
    const x1 = Math.min(a.x, b.x);
    const y1 = Math.min(a.y, b.y);
    const x2 = Math.max(a.x + a.w, b.x + b.w);
    const y2 = Math.max(a.y + a.h, b.y + b.h);
    return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
  };

  U.rectFromPoints = (x1, y1, x2, y2) => ({
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    w: Math.abs(x2 - x1),
    h: Math.abs(y2 - y1),
  });

  U.rectCenter = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

  U.pointInRect = (px, py, r) =>
    px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h;

  // Gap between two rects (0 if they overlap / touch).
  U.rectGap = (a, b) => {
    const dx = Math.max(0, Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w)));
    const dy = Math.max(0, Math.max(a.y - (b.y + b.h), b.y - (a.y + a.h)));
    return Math.max(dx, dy);
  };

  U.expandRect = (r, p) => ({ x: r.x - p, y: r.y - p, w: r.w + 2 * p, h: r.h + 2 * p });

  // ---------- union-find ----------
  U.makeUF = (n) => {
    const parent = new Int32Array(n);
    for (let i = 0; i < n; i++) parent[i] = i;
    const find = (i) => {
      let root = i;
      while (parent[root] !== root) root = parent[root];
      while (parent[i] !== root) {
        const next = parent[i];
        parent[i] = root;
        i = next;
      }
      return root;
    };
    const union = (a, b) => {
      const ra = find(a), rb = find(b);
      if (ra !== rb) parent[ra] = rb;
    };
    return { find, union, parent };
  };

  // ---------- 1D clustering by gap (for grid line inference) ----------
  // values: array of numbers. Returns array of clusters {center, min, max, items[]}.
  U.clusterByGap = (values, gap) => {
    if (!values.length) return [];
    const sorted = values.slice().sort((a, b) => a - b);
    const clusters = [];
    let cur = [sorted[0]];
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i] - sorted[i - 1] > gap) {
        clusters.push(cur);
        cur = [];
      }
      cur.push(sorted[i]);
    }
    clusters.push(cur);
    return clusters.map((items) => {
      const min = items[0], max = items[items.length - 1];
      const center = items.reduce((s, v) => s + v, 0) / items.length;
      return { center, min, max, items };
    });
  };

  U.median = (arr) => {
    if (!arr.length) return 0;
    const s = arr.slice().sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };

  // ---------- CRC32 (for ZIP) ----------
  const crcTable = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  U.crc32 = (bytes) => {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };

  // ---------- ZIP writer (store / no compression) ----------
  // files: [{ name: string, data: Uint8Array }]
  U.buildZip = (files) => {
    const enc = new TextEncoder();
    const now = new Date();
    const dosTime =
      ((now.getHours() & 0x1f) << 11) |
      ((now.getMinutes() & 0x3f) << 5) |
      ((Math.floor(now.getSeconds() / 2)) & 0x1f);
    const dosDate =
      (((now.getFullYear() - 1980) & 0x7f) << 9) |
      (((now.getMonth() + 1) & 0xf) << 5) |
      (now.getDate() & 0x1f);

    const locals = [];
    const centrals = [];
    let offset = 0;

    for (const f of files) {
      const nameBytes = enc.encode(f.name);
      const data = f.data;
      const crc = U.crc32(data);

      // local file header (30 bytes + name)
      const lh = new Uint8Array(30 + nameBytes.length);
      const ldv = new DataView(lh.buffer);
      ldv.setUint32(0, 0x04034b50, true);
      ldv.setUint16(4, 20, true);          // version needed
      ldv.setUint16(6, 0x0800, true);      // flags: UTF-8 names
      ldv.setUint16(8, 0, true);           // method: store
      ldv.setUint16(10, dosTime, true);
      ldv.setUint16(12, dosDate, true);
      ldv.setUint32(14, crc, true);
      ldv.setUint32(18, data.length, true);
      ldv.setUint32(22, data.length, true);
      ldv.setUint16(26, nameBytes.length, true);
      ldv.setUint16(28, 0, true);
      lh.set(nameBytes, 30);

      locals.push(lh, data);

      // central directory header (46 bytes + name)
      const ch = new Uint8Array(46 + nameBytes.length);
      const cdv = new DataView(ch.buffer);
      cdv.setUint32(0, 0x02014b50, true);
      cdv.setUint16(4, 20, true);
      cdv.setUint16(6, 20, true);
      cdv.setUint16(8, 0x0800, true);
      cdv.setUint16(10, 0, true);
      cdv.setUint16(12, dosTime, true);
      cdv.setUint16(14, dosDate, true);
      cdv.setUint32(16, crc, true);
      cdv.setUint32(20, data.length, true);
      cdv.setUint32(24, data.length, true);
      cdv.setUint16(28, nameBytes.length, true);
      cdv.setUint32(42, offset, true);
      ch.set(nameBytes, 46);
      centrals.push(ch);

      offset += lh.length + data.length;
    }

    const centralSize = centrals.reduce((s, c) => s + c.length, 0);
    const eocd = new Uint8Array(22);
    const edv = new DataView(eocd.buffer);
    edv.setUint32(0, 0x06054b50, true);
    edv.setUint16(8, files.length, true);
    edv.setUint16(10, files.length, true);
    edv.setUint32(12, centralSize, true);
    edv.setUint32(16, offset, true);

    return new Blob([...locals, ...centrals, eocd], { type: "application/zip" });
  };

  // ---------- file helpers ----------
  U.canvasToBlob = (canvas, type = "image/png") =>
    new Promise((resolve) => canvas.toBlob((b) => resolve(b), type));

  U.blobToU8 = async (blob) => new Uint8Array(await blob.arrayBuffer());

  U.downloadBlob = (blob, filename) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  };

  U.sanitizeName = (name, fallback) => {
    let n = (name || "").trim().replace(/[\/\\:*?"<>|]+/g, "_").replace(/\s+/g, "_");
    return n || fallback;
  };

  // ---------- toast ----------
  let toastTimer = null;
  U.toast = (msg, kind = "") => {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = msg;
    el.className = "toast" + (kind ? " " + kind : "");
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.hidden = true), 2600);
  };

  IC.utils = U;
})(window.IC);
