/* global window, document, ResizeObserver */
window.IC = window.IC || {};

(function (IC) {
  "use strict";
  const U = IC.utils;
  const ui = {};

  let canvas, ctx, viewport, dpr = 1;
  let drag = null;
  let spaceDown = false;
  const HANDLE = 8;          // handle size (screen px)
  const HANDLE_HIT = 7;      // hit tolerance
  const handleNames = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

  const S = () => IC.state;

  // ---------- coordinate transforms ----------
  function i2s(x, y) {
    const v = S().view;
    return { x: v.ox + x * v.scale, y: v.oy + y * v.scale };
  }
  function s2i(x, y) {
    const v = S().view;
    return { x: (x - v.ox) / v.scale, y: (y - v.oy) / v.scale };
  }
  function pointerPos(e) {
    const r = viewport.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  // ---------- init ----------
  ui.init = function () {
    canvas = document.getElementById("canvas");
    ctx = canvas.getContext("2d");
    viewport = document.getElementById("viewport");

    new ResizeObserver(() => { resizeCanvas(); ui.render(); }).observe(viewport);
    resizeCanvas();

    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onUp);
    viewport.addEventListener("wheel", onWheel, { passive: false });

    window.addEventListener("keydown", (e) => {
      if (e.code === "Space" && !isTyping(e)) { spaceDown = true; viewport.classList.add("panning"); e.preventDefault(); }
      if ((e.key === "Delete" || e.key === "Backspace") && !isTyping(e) && S().selection.size) {
        IC.app.deleteSelected(); e.preventDefault();
      }
      if (e.key === "Escape") { S().selection.clear(); ui.refresh(); }
    });
    window.addEventListener("keyup", (e) => {
      if (e.code === "Space") { spaceDown = false; viewport.classList.remove("panning"); }
    });
  };

  function isTyping(e) {
    const t = e.target;
    return t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
  }

  function resizeCanvas() {
    dpr = window.devicePixelRatio || 1;
    const w = viewport.clientWidth, h = viewport.clientHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = w + "px";
    canvas.style.height = h + "px";
  }

  // ---------- view helpers ----------
  ui.fit = function () {
    const st = S();
    if (!st.img) return;
    const vw = viewport.clientWidth, vh = viewport.clientHeight;
    const scale = Math.min(vw / st.W, vh / st.H) * 0.92;
    st.view.scale = scale;
    st.view.ox = (vw - st.W * scale) / 2;
    st.view.oy = (vh - st.H * scale) / 2;
    ui.render();
    updateZoomLabel();
  };

  function zoomAt(factor, sx, sy) {
    const v = S().view;
    const before = s2i(sx, sy);
    v.scale = U.clamp(v.scale * factor, 0.02, 64);
    v.ox = sx - before.x * v.scale;
    v.oy = sy - before.y * v.scale;
    ui.render();
    updateZoomLabel();
  }

  function updateZoomLabel() {
    const el = document.getElementById("zoomLabel");
    if (el) el.textContent = Math.round(S().view.scale * 100) + "%";
  }

  function onWheel(e) {
    if (!S().img) return;
    e.preventDefault();
    const p = pointerPos(e);
    const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
    zoomAt(factor, p.x, p.y);
  }

  // ---------- hit testing ----------
  function iconAt(ip) {
    const icons = S().icons;
    for (let i = icons.length - 1; i >= 0; i--) {
      if (U.pointInRect(ip.x, ip.y, icons[i])) return icons[i];
    }
    return null;
  }

  function handlePoints(ic) {
    const a = i2s(ic.x, ic.y);
    const b = i2s(ic.x + ic.w, ic.y + ic.h);
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    return {
      nw: { x: a.x, y: a.y }, n: { x: mx, y: a.y }, ne: { x: b.x, y: a.y },
      e: { x: b.x, y: my }, se: { x: b.x, y: b.y }, s: { x: mx, y: b.y },
      sw: { x: a.x, y: b.y }, w: { x: a.x, y: my },
    };
  }

  function hitHandle(sp, ic) {
    const pts = handlePoints(ic);
    for (const name of handleNames) {
      const p = pts[name];
      if (Math.abs(sp.x - p.x) <= HANDLE_HIT && Math.abs(sp.y - p.y) <= HANDLE_HIT) return name;
    }
    return null;
  }

  // ---------- pointer handlers ----------
  function onDown(e) {
    if (!S().img || e.button === 2) return;
    canvas.setPointerCapture(e.pointerId);
    const sp = pointerPos(e);
    const ip = s2i(sp.x, sp.y);
    const st = S();
    const panning = st.mode === "pan" || spaceDown || e.button === 1;

    if (panning) {
      drag = { type: "pan", sx: sp.x, sy: sp.y, ox0: st.view.ox, oy0: st.view.oy };
      viewport.classList.add("panning");
      return;
    }

    if (st.mode === "add") {
      drag = { type: "add", start: ip, cur: ip };
      return;
    }

    // select mode — resize handle (single selection)
    if (st.selection.size === 1) {
      const ic = getIcon([...st.selection][0]);
      if (ic) {
        const h = hitHandle(sp, ic);
        if (h) {
          drag = { type: "resize", id: ic.id, handle: h, orig: { x: ic.x, y: ic.y, w: ic.w, h: ic.h } };
          return;
        }
      }
    }

    const hit = iconAt(ip);
    if (hit) {
      if (e.shiftKey) {
        if (st.selection.has(hit.id)) st.selection.delete(hit.id);
        else st.selection.add(hit.id);
        ui.refresh();
        drag = null;
        return;
      }
      if (!st.selection.has(hit.id)) st.selection = new Set([hit.id]);
      const orig = st.icons
        .filter((i) => st.selection.has(i.id))
        .map((i) => ({ id: i.id, x: i.x, y: i.y }));
      drag = { type: "move", orig, start: ip, moved: false };
      ui.refresh();
    } else {
      if (!e.shiftKey) st.selection.clear();
      drag = { type: "marquee", start: ip, cur: ip, additive: e.shiftKey };
      ui.refresh();
    }
  }

  function onMove(e) {
    const st = S();
    if (!st.img) return;
    const sp = pointerPos(e);
    const ip = s2i(sp.x, sp.y);

    if (!drag) {
      updateHoverCursor(sp, ip);
      return;
    }

    if (drag.type === "pan") {
      st.view.ox = drag.ox0 + (sp.x - drag.sx);
      st.view.oy = drag.oy0 + (sp.y - drag.sy);
      ui.render();
      return;
    }
    if (drag.type === "move") {
      const dx = ip.x - drag.start.x, dy = ip.y - drag.start.y;
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) drag.moved = true;
      for (const o of drag.orig) {
        const ic = getIcon(o.id);
        if (ic) { ic.x = o.x + dx; ic.y = o.y + dy; }
      }
      ui.render();
      return;
    }
    if (drag.type === "resize") {
      const ic = getIcon(drag.id);
      applyResize(ic, drag.handle, drag.orig, ip);
      ui.render();
      drawDimTag(ic);
      return;
    }
    if (drag.type === "add" || drag.type === "marquee") {
      drag.cur = ip;
      ui.render();
      return;
    }
  }

  function onUp() {
    const st = S();
    if (!drag) return;
    if (drag.type === "move") {
      if (drag.moved) IC.app.commit();
    } else if (drag.type === "resize") {
      const ic = getIcon(drag.id);
      normalizeRect(ic);
      IC.app.commit();
    } else if (drag.type === "add") {
      const r = U.rectFromPoints(drag.start.x, drag.start.y, drag.cur.x, drag.cur.y);
      if (r.w > 2 && r.h > 2) {
        const snapped = IC.tightBox(st.imageData, r, IC.getParams().alphaThreshold) || r;
        IC.app.addIcon(snapped);
      } else ui.render();
    } else if (drag.type === "marquee") {
      const r = U.rectFromPoints(drag.start.x, drag.start.y, drag.cur.x, drag.cur.y);
      if (!drag.additive) st.selection.clear();
      if (r.w > 1 && r.h > 1) {
        for (const ic of st.icons) if (rectsIntersect(ic, r)) st.selection.add(ic.id);
      }
      ui.refresh();
    }
    viewport.classList.remove("panning");
    drag = null;
  }

  function updateHoverCursor(sp, ip) {
    const st = S();
    if (st.mode === "pan" || spaceDown) { canvas.style.cursor = "grab"; return; }
    if (st.mode === "add") { canvas.style.cursor = "crosshair"; return; }
    if (st.selection.size === 1) {
      const ic = getIcon([...st.selection][0]);
      const h = ic && hitHandle(sp, ic);
      if (h) {
        const cursors = { n: "ns", s: "ns", e: "ew", w: "ew", nw: "nwse", se: "nwse", ne: "nesw", sw: "nesw" };
        canvas.style.cursor = cursors[h] + "-resize";
        return;
      }
    }
    canvas.style.cursor = iconAt(ip) ? "move" : "default";
  }

  function applyResize(ic, handle, orig, ip) {
    let left = orig.x, top = orig.y, right = orig.x + orig.w, bottom = orig.y + orig.h;
    if (handle.includes("w")) left = ip.x;
    if (handle.includes("e")) right = ip.x;
    if (handle.includes("n")) top = ip.y;
    if (handle.includes("s")) bottom = ip.y;
    ic.x = Math.min(left, right);
    ic.y = Math.min(top, bottom);
    ic.w = Math.abs(right - left);
    ic.h = Math.abs(bottom - top);
  }

  function normalizeRect(ic) {
    if (ic.w < 1) ic.w = 1;
    if (ic.h < 1) ic.h = 1;
  }

  function rectsIntersect(a, b) {
    return !(a.x + a.w < b.x || b.x + b.w < a.x || a.y + a.h < b.y || b.y + b.h < a.y);
  }

  function getIcon(id) { return S().icons.find((i) => i.id === id); }

  // ---------- rendering ----------
  ui.render = function () {
    if (!ctx) return;
    const st = S();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!st.img) return;

    const v = st.view;
    // image
    ctx.imageSmoothingEnabled = v.scale < 1;
    ctx.drawImage(st.srcCanvas, v.ox, v.oy, st.W * v.scale, st.H * v.scale);

    // boxes
    for (let i = 0; i < st.icons.length; i++) {
      const ic = st.icons[i];
      const sel = st.selection.has(ic.id);
      drawBox(ic, i + 1, sel);
    }
    // handles for single selection
    if (st.selection.size === 1) {
      const ic = getIcon([...st.selection][0]);
      if (ic) drawHandles(ic);
    }
    // overlays
    if (drag && drag.type === "add") drawPreview(drag.start, drag.cur);
    if (drag && drag.type === "marquee") drawMarquee(drag.start, drag.cur);
  };

  function drawBox(ic, num, sel) {
    const a = i2s(ic.x, ic.y);
    const w = ic.w * S().view.scale, h = ic.h * S().view.scale;
    ctx.lineWidth = sel ? 2 : 1.2;
    ctx.strokeStyle = sel ? getCss("--sel") : getCss("--box");
    if (sel) { ctx.fillStyle = "rgba(76,141,255,0.12)"; ctx.fillRect(a.x, a.y, w, h); }
    ctx.strokeRect(a.x + 0.5, a.y + 0.5, w, h);

    if (S().showLabels) {
      const label = String(num);
      ctx.font = "11px -apple-system, sans-serif";
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = sel ? getCss("--sel") : getCss("--box");
      ctx.fillRect(a.x, a.y - 15, tw + 10, 15);
      ctx.fillStyle = "#0b0d11";
      ctx.fillText(label, a.x + 5, a.y - 4);
    }
  }

  function drawHandles(ic) {
    const pts = handlePoints(ic);
    ctx.fillStyle = "#fff";
    ctx.strokeStyle = getCss("--sel");
    ctx.lineWidth = 1.5;
    for (const name of handleNames) {
      const p = pts[name];
      ctx.fillRect(p.x - HANDLE / 2, p.y - HANDLE / 2, HANDLE, HANDLE);
      ctx.strokeRect(p.x - HANDLE / 2, p.y - HANDLE / 2, HANDLE, HANDLE);
    }
  }

  function drawDimTag(ic) {
    const a = i2s(ic.x, ic.y);
    const w = ic.w * S().view.scale;
    const txt = `${Math.round(ic.w)}×${Math.round(ic.h)}`;
    ctx.font = "11px -apple-system, sans-serif";
    const tw = ctx.measureText(txt).width;
    ctx.fillStyle = "rgba(0,0,0,0.7)";
    ctx.fillRect(a.x + w - tw - 8, a.y + 2, tw + 6, 15);
    ctx.fillStyle = "#fff";
    ctx.fillText(txt, a.x + w - tw - 5, a.y + 13);
  }

  function drawPreview(s, c) {
    const a = i2s(Math.min(s.x, c.x), Math.min(s.y, c.y));
    const w = Math.abs(c.x - s.x) * S().view.scale;
    const h = Math.abs(c.y - s.y) * S().view.scale;
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = getCss("--ok");
    ctx.lineWidth = 1.5;
    ctx.strokeRect(a.x, a.y, w, h);
    ctx.setLineDash([]);
  }

  function drawMarquee(s, c) {
    const a = i2s(Math.min(s.x, c.x), Math.min(s.y, c.y));
    const w = Math.abs(c.x - s.x) * S().view.scale;
    const h = Math.abs(c.y - s.y) * S().view.scale;
    ctx.fillStyle = "rgba(76,141,255,0.12)";
    ctx.fillRect(a.x, a.y, w, h);
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = getCss("--sel");
    ctx.lineWidth = 1;
    ctx.strokeRect(a.x, a.y, w, h);
    ctx.setLineDash([]);
  }

  const cssCache = {};
  function getCss(name) {
    if (!cssCache[name]) {
      cssCache[name] = getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "#888";
    }
    return cssCache[name];
  }

  // ---------- toolbar / refresh ----------
  ui.refresh = function () {
    ui.render();
    ui.renderCards();
    updateToolbar();
  };

  function updateToolbar() {
    const st = S();
    const n = st.selection.size;
    const has = st.icons.length > 0;
    document.getElementById("mergeBtn").disabled = n < 2;
    document.getElementById("splitBtn").disabled = n !== 1;
    document.getElementById("deleteBtn").disabled = n < 1;
    document.getElementById("exportZipBtn").disabled = !has;
    document.getElementById("exportAllBtn").disabled = !has;
    document.getElementById("iconCount").textContent = st.icons.length;
  }

  // ---------- cards ----------
  ui.renderCards = function () {
    const wrap = document.getElementById("cards");
    const st = S();
    wrap.innerHTML = "";
    st.icons.forEach((ic, i) => {
      const card = document.createElement("div");
      card.className = "card" + (st.selection.has(ic.id) ? " selected" : "");

      const thumb = document.createElement("div");
      thumb.className = "thumb";
      if (st.srcCanvas) thumb.appendChild(IC.renderThumb(st.srcCanvas, ic, 44));
      card.appendChild(thumb);

      const meta = document.createElement("div");
      meta.className = "meta";
      const idx = document.createElement("div");
      idx.className = "idx";
      idx.innerHTML = `#${i + 1} · <span class="dim">${Math.round(ic.w)}×${Math.round(ic.h)}</span>`;
      const input = document.createElement("input");
      input.className = "name-input";
      input.type = "text";
      input.value = ic.name || "";
      input.placeholder = `icon_${i + 1}`;
      input.addEventListener("input", () => { ic.name = input.value; });
      meta.appendChild(idx);
      meta.appendChild(input);
      card.appendChild(meta);

      const del = document.createElement("button");
      del.className = "del";
      del.textContent = "✕";
      del.title = "删除";
      del.addEventListener("click", (e) => { e.stopPropagation(); IC.app.deleteIcon(ic.id); });
      card.appendChild(del);

      card.addEventListener("click", () => {
        st.selection = new Set([ic.id]);
        centerOn(ic);
        ui.refresh();
      });
      wrap.appendChild(card);
    });
  };

  function centerOn(ic) {
    const v = S().view;
    const vw = viewport.clientWidth, vh = viewport.clientHeight;
    v.ox = vw / 2 - (ic.x + ic.w / 2) * v.scale;
    v.oy = vh / 2 - (ic.y + ic.h / 2) * v.scale;
  }

  ui.hideEmptyHint = function () {
    const el = document.getElementById("emptyHint");
    if (el) el.style.display = "none";
  };

  IC.ui = ui;
})(window.IC);
