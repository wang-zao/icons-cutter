/* global window, document, Image, URL */
window.IC = window.IC || {};

(function (IC) {
  "use strict";
  const U = IC.utils;

  IC.state = {
    img: null, srcCanvas: null, srcCtx: null, imageData: null, W: 0, H: 0,
    icons: [], selection: new Set(), mode: "select",
    view: { scale: 1, ox: 0, oy: 0 }, nextId: 1, showLabels: true,
  };

  const $ = (id) => document.getElementById(id);
  const DEFAULTS = { alphaThreshold: 12, noiseArea: 10, minSize: 3, mergeGap: 6 };

  // ---------- params ----------
  IC.getParams = () => ({
    mode: $("detectMode").value,
    gridAuto: $("gridAuto").value,
    gridRows: U.clamp(+$("gridRows").value || 1, 1, 64),
    gridCols: U.clamp(+$("gridCols").value || 1, 1, 64),
    alphaThreshold: +$("alphaThreshold").value,
    coreThreshold: +$("coreThreshold").value,
    noiseArea: +$("noiseArea").value,
    minSize: +$("minSize").value,
    mergeGap: +$("mergeGap").value,
    ignoreLabel: $("ignoreLabel").checked,
    snapSquare: $("snapSquareDetect").checked,
  });

  function getExportCfg() {
    let targetSize = null;
    const t = $("targetSize").value;
    if (t === "custom") targetSize = U.clamp(+$("targetCustom").value || 1, 1, 8192);
    else if (t !== "none") targetSize = +t;

    let globalMaxDim = 1;
    for (const ic of IC.state.icons) globalMaxDim = Math.max(globalMaxDim, ic.w, ic.h);

    return {
      outputMode: $("outputMode").value,
      shape: $("shape").value,
      targetSize,
      paddingValue: +$("padding").value,
      paddingUnit: $("paddingUnit").value,
      scaleMode: $("scaleMode").value,
      transparentBg: $("transparentBg").checked,
      bgColor: "#ffffff",
      quantize: $("quantize").checked,
      quantizeColors: 64,
      globalMaxDim,
    };
  }

  // ---------- file loading ----------
  function loadFile(file) {
    if (!file || !/image\//.test(file.type)) { U.toast("请选择图片文件", "err"); return; }
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const st = IC.state;
      st.img = img; st.W = img.naturalWidth; st.H = img.naturalHeight;
      const c = document.createElement("canvas");
      c.width = st.W; c.height = st.H;
      const cx = c.getContext("2d", { willReadFrequently: true });
      cx.drawImage(img, 0, 0);
      st.srcCanvas = c; st.srcCtx = cx;
      st.imageData = cx.getImageData(0, 0, st.W, st.H);
      st.icons = []; st.selection.clear(); st.nextId = 1;

      IC.ui.hideEmptyHint();
      $("detectBtn").disabled = false;
      $("detectBtn2").disabled = false;
      IC.ui.fit();
      runDetect();
      $("status").textContent = `${file.name} · ${st.W}×${st.H}`;
    };
    img.onerror = () => { URL.revokeObjectURL(url); U.toast("图片加载失败", "err"); };
    img.src = url;
  }

  // ---------- detection ----------
  function runDetect() {
    const st = IC.state;
    if (!st.imageData) return;
    $("status").textContent = "识别中…";
    setTimeout(() => {
      const t0 = performance.now();
      const found = IC.detect(st.imageData, IC.getParams());
      st.icons = found.map((r) => makeIcon(r));
      st.selection.clear();
      relabel();
      IC.ui.refresh();
      const ms = Math.round(performance.now() - t0);
      $("status").textContent = `识别到 ${st.icons.length} 个 icon · ${ms}ms`;
      if (!st.icons.length) U.toast("未识别到内容，试着降低透明度阈值或噪点阈值", "err");
    }, 10);
  }

  function makeIcon(r) {
    return { id: IC.state.nextId++, x: r.x, y: r.y, w: r.w, h: r.h, name: "" };
  }

  // ---------- structural ops ----------
  IC.app = {
    commit() {
      IC.state.icons = IC.sortReadingOrder(IC.state.icons);
      IC.ui.refresh();
    },

    addIcon(rect) {
      const ic = makeIcon(rect);
      IC.state.icons.push(ic);
      IC.state.selection = new Set([ic.id]);
      this.commit();
      U.toast("已添加 1 个 icon");
    },

    deleteIcon(id) {
      IC.state.icons = IC.state.icons.filter((i) => i.id !== id);
      IC.state.selection.delete(id);
      this.commit();
    },

    deleteSelected() {
      const sel = IC.state.selection;
      if (!sel.size) return;
      const n = sel.size;
      IC.state.icons = IC.state.icons.filter((i) => !sel.has(i.id));
      sel.clear();
      this.commit();
      U.toast(`已删除 ${n} 个`);
    },

    mergeSelected() {
      const st = IC.state;
      if (st.selection.size < 2) return;
      const sel = st.icons.filter((i) => st.selection.has(i.id));
      let rect = { x: sel[0].x, y: sel[0].y, w: sel[0].w, h: sel[0].h };
      for (const ic of sel) rect = U.rectUnion(rect, ic);
      st.icons = st.icons.filter((i) => !st.selection.has(i.id));
      const merged = makeIcon(rect);
      merged.name = sel.map((i) => i.name).find((n) => n) || "";
      st.icons.push(merged);
      st.selection = new Set([merged.id]);
      this.commit();
      U.toast(`已合并 ${sel.length} 个`);
    },

    splitSelected() {
      const st = IC.state;
      if (st.selection.size !== 1) return;
      const ic = st.icons.find((i) => st.selection.has(i.id));
      const pieces = IC.splitRegion(st.imageData, ic, IC.getParams());
      if (pieces.length < 2) { U.toast("无法继续拆分", "err"); return; }
      st.icons = st.icons.filter((i) => i.id !== ic.id);
      const newIcons = pieces.map((p) => makeIcon(p));
      st.icons.push(...newIcons);
      st.selection = new Set(newIcons.map((i) => i.id));
      this.commit();
      U.toast(`已拆分为 ${pieces.length} 个`);
    },
  };

  function relabel() {
    IC.state.icons = IC.sortReadingOrder(IC.state.icons);
  }

  // ---------- naming ----------
  function applyNames() {
    const lines = $("namesText").value.split(/\r?\n/);
    IC.state.icons.forEach((ic, i) => {
      if (i < lines.length) ic.name = lines[i].trim();
    });
    IC.ui.renderCards();
    U.toast("已应用名称");
  }

  function autoName() {
    const prefix = ($("namePrefix").value || "icon").trim();
    const pad = String(IC.state.icons.length).length;
    IC.state.icons.forEach((ic, i) => {
      ic.name = `${prefix}_${String(i + 1).padStart(pad, "0")}`;
    });
    IC.ui.renderCards();
    U.toast("已自动编号");
  }

  // ---------- export ----------
  async function exportZip() {
    const st = IC.state;
    if (!st.icons.length) return;
    const btn = $("exportZipBtn");
    btn.disabled = true; $("status").textContent = "正在导出 ZIP…";
    try {
      const cfg = getExportCfg();
      const n = await IC.exportZip(st.srcCanvas, st.icons, cfg, $("namePrefix").value);
      U.toast(`已导出 ${n} 个 icon 到 icons.zip`, "ok");
      $("status").textContent = `已导出 ${n} 个 icon`;
    } catch (e) {
      console.error(e); U.toast("导出失败：" + e.message, "err");
    } finally { btn.disabled = false; }
  }

  async function exportEach() {
    const st = IC.state;
    if (!st.icons.length) return;
    const btn = $("exportAllBtn");
    btn.disabled = true; $("status").textContent = "正在逐个导出…";
    try {
      const cfg = getExportCfg();
      const n = await IC.exportEach(st.srcCanvas, st.icons, cfg, $("namePrefix").value);
      U.toast(`已下载 ${n} 个文件`, "ok");
      $("status").textContent = `已下载 ${n} 个文件`;
    } catch (e) {
      console.error(e); U.toast("导出失败：" + e.message, "err");
    } finally { btn.disabled = false; }
  }

  // ---------- wiring ----------
  function setMode(mode) {
    IC.state.mode = mode;
    for (const [id, m] of [["modeSelect", "select"], ["modeAdd", "add"], ["modePan", "pan"]]) {
      $(id).classList.toggle("active", m === mode);
    }
    const vp = $("viewport");
    vp.classList.toggle("adding", mode === "add");
    vp.classList.toggle("panning", mode === "pan");
  }

  function bindRange(id, valId, fmt) {
    const r = $(id), v = $(valId);
    const update = () => { v.textContent = fmt ? fmt(r.value) : r.value; };
    r.addEventListener("input", update);
    update();
  }

  function syncExportControls() {
    $("targetCustom").hidden = $("targetSize").value !== "custom";
    $("scaleModeField").hidden = $("outputMode").value !== "uniform";
  }

  function syncDetectControls() {
    const grid = $("detectMode").value === "grid";
    $("gridControls").style.display = grid ? "" : "none";
    $("gridManual").hidden = $("gridAuto").value !== "manual";
  }

  function init() {
    IC.ui.init();

    // file
    $("fileInput").addEventListener("change", (e) => { if (e.target.files[0]) loadFile(e.target.files[0]); });
    const vp = $("viewport");
    ["dragenter", "dragover"].forEach((ev) =>
      vp.addEventListener(ev, (e) => { e.preventDefault(); vp.classList.add("dragover"); }));
    ["dragleave", "drop"].forEach((ev) =>
      vp.addEventListener(ev, (e) => { e.preventDefault(); vp.classList.remove("dragover"); }));
    vp.addEventListener("drop", (e) => { if (e.dataTransfer.files[0]) loadFile(e.dataTransfer.files[0]); });

    // detect
    $("detectBtn").addEventListener("click", runDetect);
    $("detectBtn2").addEventListener("click", runDetect);
    $("clearBtn").addEventListener("click", () => {
      IC.state.icons = []; IC.state.selection.clear(); IC.ui.refresh();
    });
    $("detectMode").addEventListener("change", syncDetectControls);
    $("gridAuto").addEventListener("change", syncDetectControls);
    $("resetParams").addEventListener("click", () => {
      $("alphaThreshold").value = DEFAULTS.alphaThreshold;
      $("noiseArea").value = DEFAULTS.noiseArea;
      $("minSize").value = DEFAULTS.minSize;
      $("mergeGap").value = DEFAULTS.mergeGap;
      ["alphaThreshold", "noiseArea", "minSize", "mergeGap"].forEach((id) =>
        $(id).dispatchEvent(new Event("input")));
    });

    // range labels
    bindRange("alphaThreshold", "alphaVal");
    bindRange("coreThreshold", "coreVal", (v) => (+v === 0 ? "自动" : v));
    bindRange("noiseArea", "noiseVal");
    bindRange("minSize", "minSizeVal");
    bindRange("mergeGap", "mergeVal");
    bindRange("padding", "padVal", (v) => v + ($("paddingUnit").value === "pct" ? "%" : "px"));
    $("paddingUnit").addEventListener("change", () => $("padding").dispatchEvent(new Event("input")));

    // edit tools
    $("modeSelect").addEventListener("click", () => setMode("select"));
    $("modeAdd").addEventListener("click", () => setMode("add"));
    $("modePan").addEventListener("click", () => setMode("pan"));
    $("mergeBtn").addEventListener("click", () => IC.app.mergeSelected());
    $("splitBtn").addEventListener("click", () => IC.app.splitSelected());
    $("deleteBtn").addEventListener("click", () => IC.app.deleteSelected());

    // zoom
    $("zoomIn").addEventListener("click", () => zoomCenter(1.2));
    $("zoomOut").addEventListener("click", () => zoomCenter(1 / 1.2));
    $("zoomFit").addEventListener("click", () => IC.ui.fit());
    $("showLabels").addEventListener("change", (e) => { IC.state.showLabels = e.target.checked; IC.ui.render(); });

    // export
    $("targetSize").addEventListener("change", syncExportControls);
    $("outputMode").addEventListener("change", syncExportControls);
    $("exportZipBtn").addEventListener("click", exportZip);
    $("exportAllBtn").addEventListener("click", exportEach);

    // naming
    $("applyNamesBtn").addEventListener("click", applyNames);
    $("autoNameBtn").addEventListener("click", autoName);

    syncDetectControls();
    syncExportControls();
    setMode("select");
  }

  function zoomCenter(factor) {
    const vp = $("viewport");
    const cx = vp.clientWidth / 2, cy = vp.clientHeight / 2;
    const v = IC.state.view;
    const bx = (cx - v.ox) / v.scale, by = (cy - v.oy) / v.scale;
    v.scale = U.clamp(v.scale * factor, 0.02, 64);
    v.ox = cx - bx * v.scale; v.oy = cy - by * v.scale;
    IC.ui.render();
    $("zoomLabel").textContent = Math.round(v.scale * 100) + "%";
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})(window.IC);
