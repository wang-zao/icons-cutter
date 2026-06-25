/* global window, document */
window.IC = window.IC || {};

(function (IC) {
  "use strict";
  const U = IC.utils;

  function newCanvas(w, h) {
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  }

  // Draw src[sx,sy,sw,sh] -> dst[dx,dy,dw,dh], clipping the source rect to the
  // image bounds so anything outside stays transparent (no edge smearing).
  function drawClipped(ctx, src, sx, sy, sw, sh, dx, dy, dw, dh) {
    const srcW = src.width, srcH = src.height;
    const scaleX = dw / sw, scaleY = dh / sh;
    const nsx = Math.max(sx, 0);
    const nsy = Math.max(sy, 0);
    const nsx2 = Math.min(sx + sw, srcW);
    const nsy2 = Math.min(sy + sh, srcH);
    if (nsx2 <= nsx || nsy2 <= nsy) return;
    const ndx = dx + (nsx - sx) * scaleX;
    const ndy = dy + (nsy - sy) * scaleY;
    const ndw = (nsx2 - nsx) * scaleX;
    const ndh = (nsy2 - nsy) * scaleY;
    ctx.drawImage(src, nsx, nsy, nsx2 - nsx, nsy2 - nsy, ndx, ndy, ndw, ndh);
  }

  function paddingPx(box, cfg) {
    return cfg.paddingUnit === "pct"
      ? (cfg.paddingValue / 100) * Math.max(box.w, box.h)
      : cfg.paddingValue;
  }

  // Render one icon to its own canvas according to the export config.
  // cfg: { outputMode, shape, targetSize, paddingValue, paddingUnit,
  //        scaleMode, transparentBg, bgColor, globalMaxDim }
  IC.renderIcon = function (src, box, cfg) {
    const pad = paddingPx(box, cfg);
    let canvas, ctx;

    if (cfg.outputMode === "uniform") {
      const T = cfg.targetSize || Math.round(cfg.globalMaxDim) || 512;
      canvas = newCanvas(T, T);
      ctx = canvas.getContext("2d");
      prep(ctx, canvas, cfg);
      const padOut = cfg.paddingUnit === "pct" ? (cfg.paddingValue / 100) * T : cfg.paddingValue;
      const avail = Math.max(1, T - 2 * padOut);
      const denom = cfg.scaleMode === "relative" ? cfg.globalMaxDim : Math.max(box.w, box.h);
      const scale = avail / denom;
      const dw = box.w * scale, dh = box.h * scale;
      const dx = (T - dw) / 2, dy = (T - dh) / 2;
      drawClipped(ctx, src, box.x, box.y, box.w, box.h, dx, dy, dw, dh);
      return canvas;
    }

    // native mode
    if (cfg.shape === "square") {
      const side = Math.max(box.w, box.h) + 2 * pad;
      const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
      const sx = cx - side / 2, sy = cy - side / 2;
      const out = cfg.targetSize || Math.round(side);
      canvas = newCanvas(out, out);
      ctx = canvas.getContext("2d");
      prep(ctx, canvas, cfg);
      drawClipped(ctx, src, sx, sy, side, side, 0, 0, out, out);
      return canvas;
    }

    // native, original ratio
    const r = U.expandRect(box, pad);
    let outW = r.w, outH = r.h;
    if (cfg.targetSize) {
      const s = cfg.targetSize / Math.max(r.w, r.h);
      outW = r.w * s; outH = r.h * s;
    }
    canvas = newCanvas(outW, outH);
    ctx = canvas.getContext("2d");
    prep(ctx, canvas, cfg);
    drawClipped(ctx, src, r.x, r.y, r.w, r.h, 0, 0, canvas.width, canvas.height);
    return canvas;
  };

  function prep(ctx, canvas, cfg) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    if (!cfg.transparentBg) {
      ctx.fillStyle = cfg.bgColor || "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
  }

  // Small preview thumbnail for the batch cards (always transparent, fit).
  IC.renderThumb = function (src, box, maxSize) {
    const s = Math.min(maxSize / box.w, maxSize / box.h, 4);
    const w = Math.max(1, Math.round(box.w * s));
    const h = Math.max(1, Math.round(box.h * s));
    const c = newCanvas(w, h);
    const ctx = c.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    drawClipped(ctx, src, box.x, box.y, box.w, box.h, 0, 0, w, h);
    return c;
  };

  // Median-cut color reduction to shrink PNG size (RGB only, alpha preserved).
  IC.quantize = function (canvas, numColors) {
    const ctx = canvas.getContext("2d");
    const id = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const d = id.data;
    const px = [];
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0) px.push(i);
    if (px.length <= numColors) return;

    let buckets = [px];
    while (buckets.length < numColors) {
      let best = -1, bestRange = -1, bestCh = 0;
      for (let b = 0; b < buckets.length; b++) {
        const bk = buckets[b];
        if (bk.length < 2) continue;
        let rmin = 255, rmax = 0, gmin = 255, gmax = 0, bmin = 255, bmax = 0;
        for (const i of bk) {
          const r = d[i], g = d[i + 1], bl = d[i + 2];
          if (r < rmin) rmin = r; if (r > rmax) rmax = r;
          if (g < gmin) gmin = g; if (g > gmax) gmax = g;
          if (bl < bmin) bmin = bl; if (bl > bmax) bmax = bl;
        }
        const rr = rmax - rmin, gr = gmax - gmin, br = bmax - bmin;
        const mx = Math.max(rr, gr, br);
        if (mx > bestRange) {
          bestRange = mx; best = b;
          bestCh = rr >= gr && rr >= br ? 0 : gr >= br ? 1 : 2;
        }
      }
      if (best < 0) break;
      const bk = buckets[best];
      bk.sort((a, b) => d[a + bestCh] - d[b + bestCh]);
      const mid = bk.length >> 1;
      buckets.splice(best, 1, bk.slice(0, mid), bk.slice(mid));
    }

    for (const bk of buckets) {
      if (!bk.length) continue;
      let r = 0, g = 0, bl = 0;
      for (const i of bk) { r += d[i]; g += d[i + 1]; bl += d[i + 2]; }
      const n = bk.length;
      r = Math.round(r / n); g = Math.round(g / n); bl = Math.round(bl / n);
      for (const i of bk) { d[i] = r; d[i + 1] = g; d[i + 2] = bl; }
    }
    ctx.putImageData(id, 0, 0);
  };

  IC.encodeIcon = async function (src, box, cfg) {
    const canvas = IC.renderIcon(src, box, cfg);
    if (cfg.quantize) IC.quantize(canvas, cfg.quantizeColors || 64);
    const blob = await U.canvasToBlob(canvas, "image/png");
    return { blob, width: canvas.width, height: canvas.height };
  };

  // Ensure unique, sanitized filenames across the set.
  IC.resolveNames = function (icons, fallbackPrefix) {
    const used = new Map();
    return icons.map((ic, i) => {
      let base = U.sanitizeName(ic.name, `${fallbackPrefix || "icon"}_${i + 1}`);
      let name = base, n = used.get(base) || 0;
      if (n > 0) name = `${base}_${n}`;
      used.set(base, n + 1);
      // guard if the deduped name itself collides
      while (used.has(name) && name !== base) name = `${base}_${++n}`;
      used.set(name, (used.get(name) || 0) + 1);
      return name + ".png";
    });
  };

  IC.exportZip = async function (src, icons, cfg, fallbackPrefix) {
    const names = IC.resolveNames(icons, fallbackPrefix);
    const files = [];
    for (let i = 0; i < icons.length; i++) {
      const { blob } = await IC.encodeIcon(src, icons[i], cfg);
      files.push({ name: names[i], data: await U.blobToU8(blob) });
    }
    const zip = U.buildZip(files);
    U.downloadBlob(zip, "icons.zip");
    return files.length;
  };

  IC.exportEach = async function (src, icons, cfg, fallbackPrefix) {
    const names = IC.resolveNames(icons, fallbackPrefix);
    for (let i = 0; i < icons.length; i++) {
      const { blob } = await IC.encodeIcon(src, icons[i], cfg);
      U.downloadBlob(blob, names[i]);
      await new Promise((r) => setTimeout(r, 120)); // avoid browser blocking rapid downloads
    }
    return names.length;
  };
})(window.IC);
