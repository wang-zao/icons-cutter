/* global window */
window.IC = window.IC || {};

(function (IC) {
  "use strict";
  const U = IC.utils;

  // ---------------------------------------------------------------------------
  // The detector uses TWO alpha thresholds:
  //   - core threshold (high, auto via Otsu): isolates solid icon bodies so the
  //     grid / seeds can be found even when soft shadows bridge neighbours.
  //   - alpha threshold (low): captures soft shadows + anti-aliased edges for
  //     the final tight bbox. Shadow overflow is bounded by the grid cell
  //     (grid mode) or by nearest-core assignment (proximity mode).
  // ---------------------------------------------------------------------------

  function buildMask(data, W, H, threshold) {
    const mask = new Uint8Array(W * H);
    for (let i = 0, p = 3; i < W * H; i++, p += 4) {
      if (data[p] > threshold) mask[i] = 1;
    }
    return mask;
  }

  // Otsu threshold over non-transparent alpha values → splits faint vs solid.
  function otsuAlpha(data, n) {
    const hist = new Float64Array(256);
    let total = 0;
    for (let p = 3, i = 0; i < n; i++, p += 4) {
      const a = data[p];
      if (a > 0) { hist[a]++; total++; }
    }
    if (!total) return 0;
    let sum = 0;
    for (let t = 0; t < 256; t++) sum += t * hist[t];
    let sumB = 0, wB = 0, max = -1, thr = 0;
    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (!wB) continue;
      const wF = total - wB;
      if (!wF) break;
      sumB += t * hist[t];
      const mB = sumB / wB;
      const mF = (sum - sumB) / wF;
      const between = wB * wF * (mB - mF) * (mB - mF);
      if (between > max) { max = between; thr = t; }
    }
    return thr;
  }

  // 8-connected component labeling over a binary mask.
  function connectedComponents(mask, W, H) {
    const N = W * H;
    const labels = new Int32Array(N).fill(-1);
    const stack = new Int32Array(N);
    const comps = [];
    let label = 0;
    for (let start = 0; start < N; start++) {
      if (!mask[start] || labels[start] !== -1) continue;
      let sp = 0;
      stack[sp++] = start;
      labels[start] = label;
      let minX = W, minY = H, maxX = 0, maxY = 0, area = 0, sumX = 0, sumY = 0;
      while (sp > 0) {
        const p = stack[--sp];
        const x = p % W, y = (p / W) | 0;
        area++; sumX += x; sumY += y;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= H) continue;
          const off = ny * W;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = x + dx;
            if (nx < 0 || nx >= W) continue;
            const np = off + nx;
            if (mask[np] && labels[np] === -1) { labels[np] = label; stack[sp++] = np; }
          }
        }
      }
      comps.push({ x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1, area, cx: sumX / area, cy: sumY / area });
      label++;
    }
    return comps;
  }

  // Remove connected components smaller than minArea from a mask (despeckle).
  function denoiseMask(mask, W, H, minArea) {
    if (minArea <= 1) return mask;
    const N = W * H;
    const labels = new Int32Array(N).fill(-1);
    const stack = new Int32Array(N);
    const area = [];
    let label = 0;
    for (let s = 0; s < N; s++) {
      if (!mask[s] || labels[s] !== -1) continue;
      let sp = 0; stack[sp++] = s; labels[s] = label;
      let a = 0;
      while (sp > 0) {
        const p = stack[--sp]; a++;
        const x = p % W, y = (p / W) | 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy; if (ny < 0 || ny >= H) continue;
          const off = ny * W;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = x + dx; if (nx < 0 || nx >= W) continue;
            const np = off + nx;
            if (mask[np] && labels[np] === -1) { labels[np] = label; stack[sp++] = np; }
          }
        }
      }
      area.push(a); label++;
    }
    const out = new Uint8Array(N);
    for (let i = 0; i < N; i++) if (mask[i] && area[labels[i]] >= minArea) out[i] = 1;
    return out;
  }

  function blobFromParts(parts) {
    let rect = { x: parts[0].x, y: parts[0].y, w: parts[0].w, h: parts[0].h };
    let area = 0, wcx = 0, wcy = 0;
    for (const p of parts) {
      rect = U.rectUnion(rect, p);
      area += p.area; wcx += p.cx * p.area; wcy += p.cy * p.area;
    }
    return { x: rect.x, y: rect.y, w: rect.w, h: rect.h, area, cx: wcx / area, cy: wcy / area };
  }

  function mergeByProximity(comps, gap) {
    const n = comps.length;
    const uf = U.makeUF(n);
    for (let i = 0; i < n; i++)
      for (let j = i + 1; j < n; j++)
        if (U.rectGap(comps[i], comps[j]) <= gap) uf.union(i, j);
    const groups = new Map();
    for (let i = 0; i < n; i++) {
      const r = uf.find(i);
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r).push(comps[i]);
    }
    return [...groups.values()].map(blobFromParts);
  }

  function bandIndex(value, boundaries) {
    for (let i = 0; i < boundaries.length; i++) if (value < boundaries[i]) return i;
    return boundaries.length;
  }

  function centersToBoundaries(centers) {
    const c = centers.slice().sort((a, b) => a - b);
    const b = [];
    for (let i = 0; i < c.length - 1; i++) b.push((c[i] + c[i + 1]) / 2);
    return b;
  }

  function inferGridAuto(blobs) {
    const gapX = Math.max(U.median(blobs.map((b) => b.w)) * 0.5, 4);
    const gapY = Math.max(U.median(blobs.map((b) => b.h)) * 0.5, 4);
    return {
      colCenters: U.clusterByGap(blobs.map((b) => b.cx), gapX).map((c) => c.center),
      rowCenters: U.clusterByGap(blobs.map((b) => b.cy), gapY).map((c) => c.center),
    };
  }

  function inferGridManual(blobs, rows, colsN) {
    let bb = { x: blobs[0].x, y: blobs[0].y, w: blobs[0].w, h: blobs[0].h };
    for (const b of blobs) bb = U.rectUnion(bb, b);
    const colCenters = [], rowCenters = [];
    for (let c = 0; c < colsN; c++) colCenters.push(bb.x + bb.w * (c + 0.5) / colsN);
    for (let r = 0; r < rows; r++) rowCenters.push(bb.y + bb.h * (r + 0.5) / rows);
    return { colCenters, rowCenters };
  }

  // Build a per-pixel column/row index lookup from grid boundaries.
  function bandLookup(boundaries, size) {
    const lut = new Int32Array(size);
    let band = 0;
    for (let v = 0; v < size; v++) {
      while (band < boundaries.length && v >= boundaries[band]) band++;
      lut[v] = band;
    }
    return lut;
  }

  function emptyAcc() { return { minX: Infinity, minY: Infinity, maxX: -1, maxY: -1 }; }
  function accToRect(a) { return { x: a.minX, y: a.minY, w: a.maxX - a.minX + 1, h: a.maxY - a.minY + 1 }; }
  function accPixel(a, x, y) {
    if (x < a.minX) a.minX = x;
    if (x > a.maxX) a.maxX = x;
    if (y < a.minY) a.minY = y;
    if (y > a.maxY) a.maxY = y;
  }

  // Grid mode: assign every full-mask pixel to its grid cell; the bbox of an
  // occupied cell becomes the icon (shadow overflow naturally clipped to cell).
  function gridDetect(fullMask, W, H, coreBlobs, grid) {
    const colB = centersToBoundaries(grid.colCenters);
    const rowB = centersToBoundaries(grid.rowCenters);
    const colLut = bandLookup(colB, W);
    const rowLut = bandLookup(rowB, H);
    const nCols = colB.length + 1;

    const occupied = new Map(); // key -> core union rect (fallback)
    for (const b of coreBlobs) {
      const key = bandIndex(b.cy, rowB) * nCols + bandIndex(b.cx, colB);
      occupied.set(key, occupied.has(key) ? U.rectUnion(occupied.get(key), b) : { x: b.x, y: b.y, w: b.w, h: b.h });
    }

    const acc = new Map();
    for (let y = 0; y < H; y++) {
      const rowOff = y * W;
      const ri = rowLut[y];
      for (let x = 0; x < W; x++) {
        if (!fullMask[rowOff + x]) continue;
        const key = ri * nCols + colLut[x];
        if (!occupied.has(key)) continue;
        let a = acc.get(key);
        if (!a) { a = emptyAcc(); acc.set(key, a); }
        accPixel(a, x, y);
      }
    }

    const icons = [];
    for (const [key, coreRect] of occupied) {
      const a = acc.get(key);
      icons.push(a && a.maxX >= 0 ? accToRect(a) : coreRect);
    }
    return icons;
  }

  // Proximity mode: assign every full-mask pixel to the nearest core centroid.
  function proximityDetect(fullMask, W, H, coreBlobs) {
    const k = coreBlobs.length;
    const cxs = coreBlobs.map((b) => b.cx);
    const cys = coreBlobs.map((b) => b.cy);
    const acc = coreBlobs.map(() => emptyAcc());
    for (let y = 0; y < H; y++) {
      const rowOff = y * W;
      for (let x = 0; x < W; x++) {
        if (!fullMask[rowOff + x]) continue;
        let best = 0, bestD = Infinity;
        for (let i = 0; i < k; i++) {
          const dx = x - cxs[i], dy = y - cys[i];
          const d = dx * dx + dy * dy;
          if (d < bestD) { bestD = d; best = i; }
        }
        accPixel(acc[best], x, y);
      }
    }
    return acc.map((a, i) => (a.maxX >= 0 ? accToRect(a) : coreBlobs[i]));
  }

  function snapToSquare(r) {
    const side = Math.max(r.w, r.h);
    return { x: r.x + r.w / 2 - side / 2, y: r.y + r.h / 2 - side / 2, w: side, h: side };
  }

  // Strip a small detached mark below the main body (bottom numbering/label).
  function stripBottomLabel(data, W, H, box, alphaThr, noiseArea) {
    const sub = buildMaskRegion(data, W, H, alphaThr, box);
    const comps = connectedComponents(sub, W, H).filter(
      (c) => c.area >= Math.max(2, noiseArea * 0.25)
    );
    if (comps.length < 2) return box;
    let main = comps[0];
    for (const c of comps) if (c.area > main.area) main = c;
    const mainBottom = main.y + main.h;
    const keep = comps.filter((c) => {
      if (c === main) return true;
      const below = c.y >= mainBottom - 1;
      const small = c.area < main.area * 0.25;
      const overlap = c.cx > main.x - main.w * 0.4 && c.cx < main.x + main.w * 1.4;
      return !(below && small && overlap);
    });
    if (keep.length === comps.length) return box;
    return blobFromParts(keep);
  }

  function buildMaskRegion(data, W, H, threshold, region) {
    const mask = new Uint8Array(W * H);
    const x0 = U.clamp(Math.floor(region.x), 0, W);
    const y0 = U.clamp(Math.floor(region.y), 0, H);
    const x1 = U.clamp(Math.ceil(region.x + region.w), 0, W);
    const y1 = U.clamp(Math.ceil(region.y + region.h), 0, H);
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const i = y * W + x;
        if (data[i * 4 + 3] > threshold) mask[i] = 1;
      }
    return mask;
  }

  // Reading order: top→bottom, left→right, banded by rows.
  IC.sortReadingOrder = function (icons) {
    if (icons.length <= 1) return icons.slice();
    const rowGap = Math.max(U.median(icons.map((i) => i.h)) * 0.6, 4);
    const byY = icons.slice().sort((a, b) => (a.y + a.h / 2) - (b.y + b.h / 2));
    const rows = [];
    let cur = [byY[0]], sum = byY[0].y + byY[0].h / 2;
    for (let i = 1; i < byY.length; i++) {
      const cy = byY[i].y + byY[i].h / 2;
      if (cy - sum / cur.length > rowGap) { rows.push(cur); cur = []; sum = 0; }
      cur.push(byY[i]); sum += cy;
    }
    rows.push(cur);
    const out = [];
    for (const row of rows) { row.sort((a, b) => (a.x + a.w / 2) - (b.x + b.w / 2)); out.push(...row); }
    return out;
  };

  // ---------------------------------------------------------------------------
  IC.detect = function (imageData, params) {
    const { data, width: W, height: H } = imageData;
    const N = W * H;

    const coreThr =
      params.coreThreshold > 0
        ? params.coreThreshold
        : Math.max(otsuAlpha(data, N), params.alphaThreshold + 1);

    const coreMask = buildMask(data, W, H, coreThr);
    let fullMask = buildMask(data, W, H, params.alphaThreshold);
    fullMask = denoiseMask(fullMask, W, H, params.noiseArea);

    let cores = connectedComponents(coreMask, W, H).filter(
      (c) => c.area >= params.noiseArea && Math.max(c.w, c.h) >= params.minSize
    );
    // fallback: if the core threshold isolated nothing, seed from the full mask
    if (!cores.length) {
      cores = connectedComponents(fullMask, W, H).filter(
        (c) => c.area >= params.noiseArea && Math.max(c.w, c.h) >= params.minSize
      );
    }
    if (!cores.length) return [];

    const coreBlobs = mergeByProximity(cores, params.mergeGap);

    let icons;
    if (params.mode === "grid") {
      const grid =
        params.gridAuto === "manual"
          ? inferGridManual(coreBlobs, params.gridRows, params.gridCols)
          : inferGridAuto(coreBlobs);
      icons = gridDetect(fullMask, W, H, coreBlobs, grid);
    } else {
      icons = proximityDetect(fullMask, W, H, coreBlobs);
    }

    if (params.ignoreLabel)
      icons = icons.map((b) => stripBottomLabel(data, W, H, b, params.alphaThreshold, params.noiseArea));
    if (params.snapSquare) icons = icons.map(snapToSquare);

    return IC.sortReadingOrder(icons).map((i) => ({ x: i.x, y: i.y, w: i.w, h: i.h }));
  };

  // Tight content bbox within a region (for manually drawn boxes).
  IC.tightBox = function (imageData, rect, alphaThreshold) {
    const { data, width: W, height: H } = imageData;
    const x0 = U.clamp(Math.floor(rect.x), 0, W), y0 = U.clamp(Math.floor(rect.y), 0, H);
    const x1 = U.clamp(Math.ceil(rect.x + rect.w), 0, W), y1 = U.clamp(Math.ceil(rect.y + rect.h), 0, H);
    let minX = W, minY = H, maxX = -1, maxY = -1;
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++)
        if (data[(y * W + x) * 4 + 3] > alphaThreshold) {
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
    if (maxX < 0) return null;
    return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  };

  // Re-detect inside a region (used by Split).
  IC.splitRegion = function (imageData, rect, params) {
    const { data, width: W, height: H } = imageData;
    const coreThr =
      params.coreThreshold > 0 ? params.coreThreshold
        : Math.max(otsuAlpha(data, W * H), params.alphaThreshold + 1);
    const sub = buildMaskRegion(data, W, H, coreThr, rect);
    let comps = connectedComponents(sub, W, H).filter(
      (c) => c.area >= Math.max(1, params.noiseArea) && Math.max(c.w, c.h) >= params.minSize
    );
    if (comps.length <= 1) {
      if (rect.w >= rect.h) {
        const hw = rect.w / 2;
        return [
          { x: rect.x, y: rect.y, w: hw, h: rect.h },
          { x: rect.x + hw, y: rect.y, w: rect.w - hw, h: rect.h },
        ];
      }
      const hh = rect.h / 2;
      return [
        { x: rect.x, y: rect.y, w: rect.w, h: hh },
        { x: rect.x, y: rect.y + hh, w: rect.w, h: rect.h - hh },
      ];
    }
    const blobs = mergeByProximity(comps, Math.max(1, params.mergeGap));
    return IC.sortReadingOrder(blobs).map((b) => ({ x: b.x, y: b.y, w: b.w, h: b.h }));
  };
})(window.IC);
