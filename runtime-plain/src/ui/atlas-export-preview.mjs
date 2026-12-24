import {
  alphaBoundingBox,
  maxTrimCellSize,
  detectMaxCanvasSize,
} from "../../../runtime/runtime/atlas-export.mjs";
import { planAtlasPages } from "../../../runtime/runtime/atlas-layout.js";
import { releaseCanvas } from "../../../runtime/runtime/canvas-resize.mjs";
import { atlasExportOptions } from "./atlas-settings.mjs";

/** Build a scaled atlas view without ever allocating a full-size sheet just for preview. */
export function createAtlasPreview(root, frames, settings, geometry, prepare, stopAnimation) {
  const preview = root.querySelector(".export-preview-section");
  const compare = root.querySelector(".compare-panel");
  const container = document.createElement("section");
  container.className = "fp-atlas-export-preview";
  container.innerHTML = `
    <div class="fp-sheet-header"><strong>Sprite Sheet 预览</strong>
      <span class="fp-sheet-size"></span>
      <button type="button" aria-label="刷新图集预览">↻</button>
    </div>
    <div class="fp-sheet-stage"><canvas aria-label="图集预览"></canvas></div>
    <div class="fp-sheet-pages">
      <button type="button" aria-label="上一张图集">◀</button><span></span>
      <button type="button" aria-label="下一张图集">▶</button>
    </div>`;
  const toggle = document.createElement("div");
  toggle.className = "fp-sheet-mode";
  toggle.innerHTML = '<button type="button">图集</button><button type="button">动画</button>';
  const estimate = document.createElement("div");
  estimate.className = "fp-sheet-estimate";
  estimate.setAttribute("role", "status");
  root.querySelector(".zip-settings-panel").append(estimate);
  preview.before(container);
  preview.after(toggle);
  const canvas = container.querySelector("canvas");
  const pages = container.querySelector(".fp-sheet-pages");
  const [prev, next] = pages.querySelectorAll("button");
  const [grid, animation] = toggle.querySelectorAll("button");
  let active = false;
  let showGrid = true;
  let page = 0;
  let pending = 0;
  let trimCache = null;
  let lastPlan = "";

  function raster(index, target, draw) {
    const frame = frames[index];
    const output = prepare(frame, target);
    try {
      return draw(output.canvas);
    } finally {
      if (frame.canvas !== output.canvas) releaseCanvas(output.canvas);
    }
  }

  function paint() {
    pending = 0;
    if (!active || !container.isConnected) return;
    const target = geometry();
    const options = atlasExportOptions(settings);
    const columns = settings.sheetColumnsAuto === false ? settings.sheetColumns : 0;
    const key = JSON.stringify({ target, options, columns, page, showGrid });
    if (lastPlan === key) return;
    let cellW = target?.width || frames[0].canvas.width;
    let cellH = target?.height || frames[0].canvas.height;
    let boxes = null;
    if (options.trim) {
      const id = JSON.stringify(target);
      if (trimCache?.id !== id) {
        trimCache = { id, boxes: frames.map((_, index) => raster(index, target, alphaBoundingBox)) };
      }
      boxes = trimCache.boxes;
      const trimmed = maxTrimCellSize(boxes);
      if (trimmed) ({ cellW, cellH } = trimmed);
    }
    const browserMax = options.maxSize && options.maxSize <= 4096 ? 4096 : detectMaxCanvasSize();
    const plan = planAtlasPages(frames.length, cellW, cellH, { ...options, browserMax, columns });
    const count = plan.pages.length;
    page = Math.min(page, count - 1);
    const first = plan.pages[0];
    const current = plan.pages[page];
    estimate.textContent = `📐 预估：${first.sheetW} × ${first.sheetH} px · ${count} 张 · ${frames.length} 帧`;
    container.querySelector(".fp-sheet-size").textContent = `${current.sheetW} × ${current.sheetH}`;
    pages.hidden = count === 1;
    pages.querySelector("span").textContent = `${page + 1} / ${count}`;
    prev.disabled = page === 0;
    next.disabled = page === count - 1;
    if (showGrid) {
      const scale = Math.min(1, 576 / Math.max(current.sheetW, current.sheetH));
      canvas.width = Math.max(1, Math.round(current.sheetW * scale));
      canvas.height = Math.max(1, Math.round(current.sheetH * scale));
      const ctx = canvas.getContext("2d");
      ctx.scale(canvas.width / current.sheetW, canvas.height / current.sheetH);
      for (const { index, x, y } of current.frames) {
        raster(index, target, (source) => {
          const clip = boxes?.[index];
          if (clip) ctx.drawImage(source, clip.x, clip.y, clip.w, clip.h, x, y, clip.w, clip.h);
          else ctx.drawImage(source, x, y, cellW, cellH);
        });
      }
    }
    lastPlan = key;
  }
  function refresh() {
    if (active && !pending) pending = requestAnimationFrame(paint);
  }
  function setMode(gridView) {
    showGrid = gridView;
    grid.setAttribute("aria-pressed", String(showGrid));
    animation.setAttribute("aria-pressed", String(!showGrid));
    const showingSheet = active && showGrid;
    preview.style.display = showingSheet ? "none" : "";
    compare.style.display = showingSheet ? "none" : "";
    container.hidden = !showingSheet;
    if (showingSheet) stopAnimation();
    refresh();
  }
  grid.onclick = () => setMode(true);
  animation.onclick = () => setMode(false);
  prev.onclick = () => {
    page--;
    refresh();
  };
  next.onclick = () => {
    page++;
    refresh();
  };
  container.querySelector(".fp-sheet-header button").onclick = () => {
    trimCache = null;
    lastPlan = "";
    refresh();
  };
  return {
    refresh,
    setActive(value) {
      active = value;
      toggle.hidden = estimate.hidden = !active;
      if (!active) {
        page = 0;
        trimCache = null;
        lastPlan = "";
      }
      setMode(true);
    },
  };
}
