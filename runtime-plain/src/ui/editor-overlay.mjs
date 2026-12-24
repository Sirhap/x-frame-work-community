import { editorFrameLabel, mountEditorWorkspace } from "./editor-workspace.mjs";
import { bindEditorScrollbars } from "./editor-scrollbars.mjs";
import { bindEditorZoom } from "./editor-zoom.mjs";
import { bindEditorPan } from "./editor-pan.mjs";
import { bindKeyboardButton, shortcutFor, showEditorShortcuts } from "./editor-shortcuts.mjs";
import { createCanvasEditor } from "../editor/canvas-editor.mjs";
import { canRedoArchiveEdit, commitArchiveEditorSession, createWorkspaceArchiveEdit, editableArchive, redoArchiveEdit, renderArchiveEditorLayers, undoArchiveEdit, undoArchivedStructure } from "../utils/project-edit.mjs";
import { drawLoupe, mountLoupeMenu, placeLoupe } from "./editor-loupe.mjs";
import { openLightingDialog } from "./editor-lighting-dialog.mjs";
import { openAdjustmentDialog } from "./editor-adjustment-dialog.mjs";
import { ADJUSTMENTS, applyAdjustment, describeAdjustment } from "../editor/adjustments.mjs";
import { createMarqueeMove, selectionSpan } from "../editor/marquee-move.mjs";
import { createSelectionHistory } from "../editor/selection-history.mjs";
import { createSelection } from "../editor/selection.mjs";
import { mountRectangleOptions, rectangleEnd, rectangleHoles } from "./rectangle-options.mjs";
import { createPlacedSelection } from "../editor/placed-selection.mjs";
import { autoSelectionMask } from "../editor/automatic-selection.mjs";
import { snapPolygonVertex } from "./polygon-options.mjs";
import { mountSelectionCards } from "./selection-options.mjs";
import { mountPlacedHandles } from "./transform-handles.mjs";
import { transformPoint } from "./automatic-transform.mjs";
import { createAutomaticOptions } from "./automatic-options.mjs";
import { openSelectionTransformDialog } from "./editor-selection-transform.mjs";
import { openChromaKeyDialog } from "./editor-chroma-key-dialog.mjs";
import { originalLayerHistory } from "../../../runtime/runtime/project-layer-composite.mjs";
import { mountDespillTool } from "./editor-despill.mjs";
import { openBlackEdgeDialog, openEdgeRestoreDialog } from "./editor-restore-dialogs.mjs";
import { insertCutLayers } from "../utils/editor-cut-layers.mjs";
import { openEditorCutDialog } from "./editor-cut-dialog.mjs";
import { stageEditorFrames } from "./editor-frame-output.mjs";
import { mountSampledPreview } from "./editor-sampled-preview.mjs";
import { appendSelectionStep, replaySelectionRecipe } from "../editor/selection-recipe.mjs";
import { applyArchivedLayerChange, archivedLayerName } from "../utils/project-layers.mjs";
import { commitArchiveBatch, hasRetractableArchiveBatch, undoArchiveBatch } from "../utils/project-batch.mjs";
import { countUntrackedEdits, createSmartBatchTracker, describeSmartBatchAnchor, isSampleBasedSmartOperation, isSmartBatchOperation } from "../utils/project-smart-batch.mjs";
import { canvasToBlob, releaseCanvas } from "../../../runtime/runtime/canvas-resize.mjs";
import { defaultLayerRegistry, generateProjectId } from "../../../runtime/runtime/project-manifest.mjs";
import { applyEditorShape } from "../../../runtime/runtime/editor-project-replay.mjs";
import { runBatchWithProgress } from "./editor-batch-progress.mjs";
import { confirmBatchApply, confirmBatchUndo, showSmartBatchReport } from "./editor-batch-dialog.mjs";
import { applyBatchProgression } from "./editor-batch-progression.mjs";

import { loadTemplate } from "./workspace-templates.mjs";

const WIDTH_INSET = 32;
const HEIGHT_INSET = 64;
const FALLBACK_WIDTH = 800;
const FALLBACK_HEIGHT = 500;

/** 浮层内元素的统一取法，方便下面各处复用 */
function refs(overlay) {
  return {
    title: overlay.querySelector(".editor-title span"),
    container: overlay.querySelector(".editor-canvas-container"),
    inner: overlay.querySelector(".canvas-inner"),
    canvas: overlay.querySelector("#editCanvas"),
    overlayCanvas: overlay.querySelector("#selectionOverlayCanvas"),
    zoomInput: overlay.querySelector(".zoom-percent-input input"),
    undo: overlay.querySelectorAll(".editor-actions-bar .btn-secondary")[0],
    redo: overlay.querySelectorAll(".editor-actions-bar .btn-secondary")[1],
    restore: overlay.querySelectorAll(".editor-actions-bar .btn-secondary")[2],
    batch: overlay.querySelector(".editor-actions-bar .apply-frames"),
    save: overlay.querySelector(".editor-actions-bar .btn-save"),
    layerTrigger: overlay.querySelector(".editor-actions-bar .layer-panel-trigger"),
    close: overlay.querySelector(".editor-close-btn"),
    prev: overlay.querySelector(".frame-nav-prev"),
    next: overlay.querySelector(".frame-nav-next"),
    cancel: overlay.querySelector(".editor-bottom-bar .btn-secondary"),
    saveClose: overlay.querySelector(".editor-bottom-bar .btn-primary"),
    brushSize: overlay.querySelector(".np-brush-size-wrap input"),
    brushHardness: overlay.querySelector(".np-brush-hardness-wrap input"),
    colorBox: overlay.querySelector(".color-preview-box"),
    eyedropper: overlay.querySelector(".brush-color-picker-btn"),
    colorHex: overlay.querySelector(".color-hex-input input"),
    alphaInput: overlay.querySelector(".alpha-input input"),
    colorChannel: overlay.querySelector(".color-row .channel-mask-checkbox"),
    alphaChannel: overlay.querySelector(".alpha-slider-row .channel-mask-checkbox"),
    toolbar: overlay.querySelector(".tool-buttons"),
    toolButtons: [...overlay.querySelectorAll(".tool-buttons > .tool-btn, .tool-buttons .tool-btn-split")],
    adjustTrigger: overlay.querySelectorAll(".tool-btn-dropdown")[0],
    toolsTrigger: overlay.querySelectorAll(".tool-btn-dropdown")[1],
  };
}

/** Display-only backing: never paint the editor canvas or record an operation. */
function bindCanvasBackground(overlay, container) {
  const chip = overlay.querySelector(".canvas-bg-toggle-chip");
  const box = chip.querySelector(".canvas-bg-toggle-checkbox");
  const icon = document.createElement("span");
  icon.className = "canvas-bg-toggle-checkbox-icon fp-icon-check";
  icon.setAttribute("data-v-503f2bee", "");
  box.setAttribute("aria-hidden", "true");
  chip.setAttribute("role", "checkbox");
  chip.tabIndex = 0;

  const preference = "x-frame-work.canvas-background";
  let enabled = false;
  try {
    enabled = localStorage.getItem(preference) === "white";
  } catch {
    // Preview remains usable when browser storage is unavailable.
  }
  function render() {
    chip.setAttribute("aria-checked", String(enabled));
    chip.classList.toggle("canvas-bg-toggle-chip-checked", enabled);
    box.classList.toggle("canvas-bg-toggle-checkbox-checked", enabled);
    if (enabled) box.append(icon);
    else icon.remove();
    container.classList.toggle("checkerboard-bg", !enabled);
    container.classList.toggle("canvas-bg-solid", enabled);
  }
  chip.addEventListener("click", () => {
    enabled = !enabled;
    render();
    try {
      localStorage.setItem(preference, enabled ? "white" : "checkerboard");
    } catch {
      // Keep the current editor's selection even if it cannot be persisted.
    }
  });
  chip.addEventListener("keydown", (event) => {
    if (event.isComposing || !["Enter", " "].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) chip.click();
  });
  render();
}


function innerStyle(width, height, zoom) {
  const scaledW = width * zoom;
  const scaledH = height * zoom;
  const cornerSize = Math.max(4, Math.min(14, 0.15 * Math.min(scaledW, scaledH)));
  return `width: ${scaledW}px; height: ${scaledH}px; --fp-editor-corner-rb: 30px; --fp-editor-highlight-rb: 32px; --fp-editor-corner-size: ${cornerSize}px;`;
}


function overlayScaleOf(zoom, width, height) {
  let scale = Math.min(4, Math.max(1, Math.ceil(zoom || 1)));
  while (scale > 1 && width * scale * height * scale > 16000000) scale--;
  return scale;
}

/** 十进制颜色转 #rrggbb，供色值输入框回填 */
function toHex(color) {
  const match = /^#([0-9a-f]{6})$/i.exec(color || "");
  if (match) return color.toLowerCase();
  const probe = document.createElement("canvas").getContext("2d");
  probe.fillStyle = color;
  return probe.fillStyle;
}

/**
 * 打开帧编辑器浮层。
 * @param {{ page: Element, frames: Array, index: number, onFramesChange?: (frames: Array) => void, onClose?: (location: {uid: string, index: number}) => void }} options
 */
export async function mountFrameEditor({ page, frames, index, onFramesChange, onClose, retainedFrames }) {
  page.insertAdjacentHTML("beforeend", await loadTemplate("editor-overlay.template.html"));

  const overlay = page.querySelector(".editor-overlay");
  const el = refs(overlay);
  const canvas = el.canvas;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const batchUndo = document.createElement("button");
  batchUndo.type = "button";
  batchUndo.className = "btn-secondary btn-mini";
  batchUndo.textContent = "↩ 撤回批量应用";
  // Keep the original action bar structure until a batch is available to undo.
  const smartAnchors = new WeakMap();

  let frameIndex = Math.max(0, Math.min(frames.length - 1, index));
  let zoom = 1;
  let tool = "selection";
  let brushColor = "#00c800";
  let brushSize = 10;
  let brushOpacity = 1;
  let brushHardness = 100;
  let activePanel = null;
  let selectionRect = null;
  let marquee = null;
  let marqueeStart = null;

  const frame = () => frames[frameIndex];
  const size = () => ({ width: frame().canvas.width, height: frame().canvas.height });

  // Keep the ring in the DOM, separate from the artwork and the selection mask.
  const brushCursor = el.inner.querySelector(".brush-cursor-preview");
  brushCursor.setAttribute("aria-hidden", "true");
  let hoverPoint = null;
  let panMode = null;
  function hideBrushCursor() {
    hoverPoint = null;
    brushCursor.style.display = "none";
  }
  function syncBrushCursor() {
    const drawingTool = (tool === "brush" || tool === "eraser") && canEditLayer();
    canvas.style.cursor = panMode ?? (drawingTool ? "none" : marquee ? "move" : "crosshair");
    if (panMode || !hoverPoint || !drawingTool) {
      brushCursor.style.display = "none";
      return;
    }
    const { x, y } = hoverPoint;
    const rect = canvas.getBoundingClientRect();
    // A captured stroke may keep delivering pointermove outside the canvas.
    if (x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom) {
      hideBrushCursor();
      return;
    }
    const inner = el.inner.getBoundingClientRect();
    const diameter = brushSize * rect.width / canvas.width;
    brushCursor.style.left = (x - inner.left) + "px";
    brushCursor.style.top = (y - inner.top) + "px";
    brushCursor.style.width = brushCursor.style.height = diameter + "px";
    brushCursor.style.display = "block";
  }
  function followBrush(event) {
    if (event.pointerType === "touch") return hideBrushCursor();
    hoverPoint = { x: event.clientX, y: event.clientY };
    syncBrushCursor();
  }
  for (const type of ["pointerenter", "pointermove", "pointerdown"]) canvas.addEventListener(type, followBrush);
  for (const type of ["pointerleave", "pointercancel"]) canvas.addEventListener(type, hideBrushCursor);
  el.container.addEventListener("scroll", syncBrushCursor);
  window.addEventListener("blur", hideBrushCursor);
  window.addEventListener("resize", syncBrushCursor);

  const linePreview = document.createElement("div");
  linePreview.className = "stroke-line-preview";
  linePreview.hidden = true;
  linePreview.setAttribute("aria-hidden", "true");
  linePreview.style.cssText = "position:absolute;z-index:4;pointer-events:none;border-top:1px dashed var(--fp-brand);transform-origin:left center";
  el.inner.appendChild(linePreview);

  const editor = createCanvasEditor({
    canvas,
    renderReplayableStrokes: true,
    getBrushBlendMode: () => fillBlendMode,
    getStrokeMask: selectedPixels,
    getEraserSource: () => ({ target: restoreTarget.value, snapshot: originalLayer }),
    onLinePreview(start, end) {
      linePreview.hidden = !start;
      if (!start) return;
      const dx = end.x - start.x;
      const dy = end.y - start.y;
      linePreview.style.left = `${canvas.offsetLeft + start.x * zoom}px`;
      linePreview.style.top = `${canvas.offsetTop + start.y * zoom}px`;
      linePreview.style.width = `${Math.hypot(dx, dy) * zoom}px`;
      linePreview.style.transform = `rotate(${Math.atan2(dy, dx)}rad)`;
    },
    onChange: (_canvas, { label }) => {
      if (label === "载入帧") selectionHistory.clear();
      syncHistoryButtons();
      if (label !== "载入帧") markDirty();
    },
  });

  const placements = createPlacedSelection();
  const placedHandles = mountPlacedHandles(el, selectionPointerDown, button => openSelectionTransform("transform", null, button));
  let selection = createSelection(frame().canvas.width, frame().canvas.height);
  let selectionModifier = "replace";
  let selectionRecipe = [];
  let splitFillMode = "current";
  const selectionRecipes = new WeakMap();
  const selectionSnapshot = () => ({ bits: selection.pack(), recipe: selectionRecipe });
  const selectionHistory = createSelectionHistory(editor.getRevision, selectionSnapshot);

  function rememberSelection(before) {
    selectionHistory.remember(before);
    syncHistoryButtons();
  }

  function selectedPixels() {
    const mask = selection.getReplayMask();
    if (!mask) return null;
    if (selectionRecipe.some(({ anchor }) => anchor)) selectionRecipes.set(mask, selectionRecipe);
    return mask;
  }

  function applySelectedAdjustment(id, label, params) {
    if (!canEditLayer()) return;
    const mask = selectedPixels();
    const operation = describeAdjustment(id, params);
    if (mask) operation.mask = mask;
    editor.applyOperation(label, () => applyAdjustment(canvas, id, params, mask), operation);
  }

  /** 画布内容有改动（保存按钮解除禁用） */
  let dirty = false;
  let archiveBusy = false;
  let activeArchiveLayerId = null;
  let archiveLayers = [];

  function activeArchiveLayer() {
    return editableArchive(frame())?.context.registry.find((layer) => layer?.id === activeArchiveLayerId);
  }

  function canEditLayer() {
    const layer = activeArchiveLayer();
    return !layer || (layer.visible !== false && !layer.locked);
  }

  // Decode the original raster only when requested. Never sample the visible composite
  // as the base of an individual layer: it can include content from above or below it.
  let originalLayer = null;
  async function refreshEraserSource() {
    originalLayer = null;
    const archive = editableArchive(frame());
    if (restoreTarget.value !== "original" || !archive) return;
    const history = originalLayerHistory(archive.operations, activeArchiveLayerId, archive.context.resources);
    originalLayer = await readBatchLayer(frame(), archive, activeArchiveLayerId, history);
  }

  async function loadEditorLayer(layerId) {
    const current = frame();
    let archive = editableArchive(current);
    if (!current.archiveEdit && !archive && frames.some(editableArchive)) {
      archive = await createWorkspaceArchiveEdit(current, frames);
      if (!overlay.isConnected || frame() !== current || current.canvas !== archive.canvas) return;
      current.archiveEdit = archive;
    }
    for (const surface of archiveLayers) surface.remove();
    archiveLayers = [];
    activeArchiveLayerId = archive
      ? (layerId ?? archive.context.activeLayerId)
      : null;
    await placements.load(archive, activeArchiveLayerId ?? "L0", current.canvas.width, current.canvas.height);
    if (!archive) editor.loadFrame(current.canvas);
    else {
      const [under, active, above] = await renderArchiveEditorLayers(current, archive, activeArchiveLayerId);
      if (!overlay.isConnected || current !== frame()) return;
      if (under) {
        canvas.before(under);
        archiveLayers.push(under);
      }
      if (above) {
        canvas.after(above);
        archiveLayers.push(above);
      }
      editor.loadFrame(active);
    }
    await refreshEraserSource();
    editor.setEnabled(canEditLayer() && (tool === "brush" || tool === "eraser"));
    syncLayerSummary();
    syncSavedState();
    applyZoom(zoom);
  }
  function markDirty() {
    dirty = true;
    el.save.classList.remove("btn-save-disabled");
    el.save.querySelector(".btn-save-text")?.classList.remove("btn-save-text-disabled");
  }

  function syncHistoryButtons() {
    const archive = editableArchive(frame());
    const hasSavedUndo = Boolean(archive?.undoSeqs.length || archive?.context.batchStack?.length);
    const hasSavedRedo = canRedoArchiveEdit(archive, frames) && !editor.getPendingOperations().length;
    const undoMask = selectionHistory.canStep("undo");
    const redoMask = selectionHistory.canStep("redo");
    el.undo.querySelector("span").textContent = undoMask ? "↩ 撤销选择" : "↩ 撤销";
    el.redo.querySelector("span").textContent = redoMask ? "↪ 重做选择" : "↪ 重做";
    el.undo.classList.toggle("btn-disabled-secondary", !(undoMask || editor.canUndo() || hasSavedUndo));
    el.redo.classList.toggle("btn-disabled-secondary", !(redoMask || editor.canRedo() || hasSavedRedo));
    syncBatchButtons(archive);
  }

  function batchTargets(source) {
    return frames.filter((target) =>
      target !== source && target.selected && target.width === source.width && target.height === source.height,
    );
  }

  function syncBatchButtons(archive) {
    const operations = editor.getPendingOperations();
    const canApply = operations.length > 0 && operations.every(Boolean) && batchTargets(frame()).length > 0;
    el.batch?.classList.toggle("btn-disabled-secondary", !canApply);
    el.batch?.setAttribute("aria-disabled", String(!canApply));
    if (el.batch) el.batch.tabIndex = canApply ? 0 : -1;
    if (hasRetractableArchiveBatch(archive)) {
      if (!batchUndo.isConnected) el.batch?.after(batchUndo);
    } else batchUndo.remove();
  }

  // ---------- 缩放 ----------

  const releaseScrollbars = bindEditorScrollbars(overlay, el);
  const zoomControls = bindEditorZoom(overlay, el, {
    read: () => zoom,
    render: applyZoom,
    adjustBrush(action) {
      if (tool !== "brush" && tool !== "eraser") return false;
      activateShortcut(action);
      return true;
    },
  });

  function applyZoom(nextValue, restoreAnchor) {
    const { width, height } = size();
    zoom = nextValue;
    linePreview.hidden = true;
    el.inner.setAttribute("style", innerStyle(width, height, zoom));
    // A live transform hides the source beneath its isolated preview. Zoom
    // changes geometry only; never reveal the uncommitted source layer.
    Object.assign(canvas.style, {
      width: width + "px", height: height + "px",
      transform: "scale(" + zoom + ")", transformOrigin: "left top",
      visibility: "visible", position: archiveLayers.length ? "relative" : "",
    });
    const overlayScale = overlayScaleOf(zoom, width, height);
    el.overlayCanvas.width = width * overlayScale;
    el.overlayCanvas.height = height * overlayScale;
    el.overlayCanvas.setAttribute(
      "style",
      `position: absolute; left: 32px; top: 32px; width: ${width}px; height: ${height}px; transform: scale(${zoom}); transform-origin: top left; pointer-events: none; z-index: 3;`,
    );
    if (archiveLayers.length) {
      for (const surface of archiveLayers) {
        surface.style.cssText = `position:absolute;left:32px;top:32px;width:${width}px;height:${height}px;transform:scale(${zoom});transform-origin:top left;pointer-events:none;`;
      }
    }
    zoomControls.sync();
    restoreAnchor?.();
    syncBrushCursor();
    drawSelectionOutline();
  }


  function fitZoom() {
    const { width, height } = size();
    const containerWidth = el.container.clientWidth;
    const containerHeight = el.container.clientHeight;
    const availableWidth = containerWidth > 0 ? containerWidth - WIDTH_INSET - HEIGHT_INSET : FALLBACK_WIDTH;
    const availableHeight = containerHeight > 0 ? containerHeight - WIDTH_INSET - HEIGHT_INSET : FALLBACK_HEIGHT;
    return Math.min(Math.max(1, availableWidth) / width, Math.max(1, availableHeight) / height);
  }

  // ---------- 选区轮廓 ----------

  /** 把画布坐标的一条闭合路径描到选区叠加层上 */
  function strokeSelectionPath(ctx, path, scale, closed = true) {
    if (!path?.length) return;
    ctx.beginPath();
    ctx.moveTo(path[0].x * scale, path[0].y * scale);
    for (let index = 1; index < path.length; index++) {
      ctx.lineTo(path[index].x * scale, path[index].y * scale);
    }
    if (closed) ctx.closePath();
    ctx.stroke();
  }

  /**
   * 重绘选区叠加层：优先画真实选区轮廓（矩形/套索/魔棒都走这里），
   * 拖拽中还没有掩码时退化为矩形框或套索路径预览。
   */
  function drawSelectionOutline(previewPath) {
    placedHandles.sync(!previewPath && canEditLayer() ? placements.bounds() : null);
    const polygon = selectionTool === "polygon";
    if (polygon) {
      selectionCards.vertices.sync(lassoPoints?.length || 0);
      previewPath ??= lassoPoints;
    }
    const outline = !previewPath?.length && !selection.isEmpty() ? selection.getOutline() : [];
    if (!previewPath?.length) syncSelectionActions(outline);
    const ctx = el.overlayCanvas.getContext("2d");
    ctx.clearRect(0, 0, el.overlayCanvas.width, el.overlayCanvas.height);
    const scale = el.overlayCanvas.width / Math.max(1, size().width);
    ctx.strokeStyle = "#2b7fff";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);

    if (previewPath?.length) {
      ctx.strokeStyle = "#007aff";
      ctx.lineWidth = Math.max(1, Math.round(2 / zoom)) * scale;
      ctx.setLineDash([4 * ctx.lineWidth, 3 * ctx.lineWidth]);
      strokeSelectionPath(ctx, previewPath, scale, false);
      if (polygon) {
        ctx.fillStyle = "#007aff";
        const radius = Math.max(1, Math.round(3 / zoom)) * scale / 2;
        if (previewPath.length > lassoPoints.length && previewPath.at(-1) === lassoPoints[0]) {
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.arc(lassoPoints[0].x * scale, lassoPoints[0].y * scale, 10 * scale / zoom, 0, 2 * Math.PI);
          ctx.stroke();
        }
        for (const vertex of lassoPoints) {
          ctx.fillRect(vertex.x * scale - radius, vertex.y * scale - radius, 2 * radius, 2 * radius);
        }
      }
      return;
    }
    if (outline.length) {
      // Even-odd fill leaves selected islands clear, including disjoint objects and holes.
      const shade = new Path2D();
      shade.rect(0, 0, el.overlayCanvas.width, el.overlayCanvas.height);
      for (const path of outline) {
        shade.moveTo(path[0].x * scale, path[0].y * scale);
        for (const point of path) shade.lineTo(point.x * scale, point.y * scale);
        shade.closePath();
      }
      ctx.fillStyle = "rgba(0,0,0,.35)";
      ctx.fill(shade, "evenodd");
      ctx.save();
      ctx.setLineDash([]);
      ctx.strokeStyle = "#007aff";
      ctx.lineWidth = 2;
      for (const path of outline) strokeSelectionPath(ctx, path, scale, true);
      ctx.restore();
    }
    if (!selectionRect) return;
    ctx.strokeRect(
      selectionRect.x * scale,
      selectionRect.y * scale,
      selectionRect.width * scale,
      selectionRect.height * scale,
    );
  }

  // ---------- 帧切换 ----------

  function syncFrameTitle() {
    el.title.textContent = "编辑帧 #" + editorFrameLabel(frames, frameIndex);
  }

  let leavePending = false;
  let rememberedAction = null;

  function confirmUnsavedEdits() {
    const dialog = document.createElement("dialog");
    dialog.setAttribute("aria-labelledby", "frame-unsaved-title");
    dialog.innerHTML = `
      <form method="dialog">
        <p id="frame-unsaved-title">有未保存的更改，离开前是否保存？</p>
        <label><input type="checkbox" name="remember">记住选项，本次会话内不再询问</label>
        <div style="display:flex;justify-content:end;gap:8px;margin-top:16px">
          <button value="save" autofocus>保存</button>
          <button value="discard">不保存</button>
          <button value="cancel">取消</button>
        </div>
      </form>`;
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close("cancel");
    });
    overlay.append(dialog);
    return new Promise((resolve) => {
      dialog.addEventListener("close", () => {
        const action = dialog.returnValue;
        const remember = dialog.querySelector('[name="remember"]').checked;
        dialog.remove();
        resolve({ action, remember });
      }, { once: true });
      dialog.showModal();
    });
  }

  /** Keep uncommitted pixels and their history alive until the user finishes the pending action. */
  async function requestLeave(nextIndex = null) {
    if (archiveBusy || leavePending || editor.isDrawing()) return;
    if (nextIndex !== null && (nextIndex < 0 || nextIndex >= frames.length || nextIndex === frameIndex)) return;
    leavePending = true;
    try {
      if (dirty && editor.getPendingOperations().length) {
        const { action, remember } = rememberedAction
          ? { action: rememberedAction }
          : await confirmUnsavedEdits();
        if (!overlay.isConnected || (action !== "save" && action !== "discard")) return;
        if (action === "save" && !await commit()) return;
        if (remember) rememberedAction = action;
      }
      if (nextIndex === null) close();
      else await loadFrame(nextIndex);
    } finally {
      leavePending = false;
    }
  }

  async function loadFrame(nextIndex) {
    const previousIndex = frameIndex;
    frameIndex = nextIndex;
    const { width, height } = size();
    if (!await withArchiveChange(() => loadEditorLayer())) {
      frameIndex = previousIndex;
      return;
    }
    syncFrameTitle();
    el.prev.classList.toggle("frame-nav-hidden", frameIndex === 0);
    el.next.classList.toggle("frame-nav-hidden", frameIndex === frames.length - 1);
    finishMarquee(false);
    selection = createSelection(width, height);
    selectionModifier = "replace";
    pointerStart = null;
    lassoPoints = null;
    selectionRecipe = [];
    selectionRect = null;
    renderLayerPanel();
    syncHistoryButtons();
    zoomControls.setFrameFit(fitZoom(), { keepZoom: true });
  }

  // ---------- 图层 ----------

  function syncLayerSummary() {
    const archive = editableArchive(frame());
    const count = archive ? archive.context.registry.filter(Boolean).length : 1;
    const text = overlay.querySelector(".editor-actions-bar .layer-panel-trigger .fp-dropdown-trigger-text span");
    if (text) text.textContent = `图层：${archivedLayerName(activeArchiveLayer())}（${count}）`;
  }

  // ---------- 面板 ----------

  function closePanel() {
    if (!activePanel) return;
    clearTimeout(activePanel.dismiss);
    activePanel.panel.remove();
    if (activePanel.anchor?.hasAttribute("aria-expanded")) {
      activePanel.anchor.setAttribute("aria-expanded", "false");
    }
    activePanel = null;
  }

  function createPanel(kind, anchor) {
    closePanel();
    const panel = document.createElement("uni-view");
    panel.className = "np-params-panel";
    panel.setAttribute("data-v-503f2bee", "");
    const docked = kind === "selection" || kind === "layers";
    const rect = !docked && anchor?.getBoundingClientRect();
    if (rect) {
      panel.style.position = "fixed";
      panel.style.left = `${Math.round(rect.left)}px`;
      panel.style.top = `${Math.round(rect.bottom + 6)}px`;
      panel.style.zIndex = "60";
    }
    if (docked) {
      workspace.resetOptions();
      panel.classList.add(kind === "layers" ? "editor-layer-options" : "editor-selection-popup");
      selectionBar.after(panel);
    } else overlay.appendChild(panel);
    activePanel = { kind, panel, anchor };
    if (kind === "tools" || kind === "adjust") {
      panel.classList.add("editor-tool-menu");
      panel.setAttribute("aria-label", kind === "adjust" ? "调整" : "工具");
      anchor.setAttribute("aria-expanded", "true");
      panel.addEventListener("pointerenter", () => clearTimeout(activePanel?.dismiss));
      panel.addEventListener("pointerleave", (event) => scheduleMenuDismiss(event, anchor));
    }
    return panel;
  }

  /** 面板通用骨架：标题 + 内容行 */
  function panelShell(panel, title, rows) {
    panel.innerHTML = "";
    const header = document.createElement("uni-view");
    header.className = "np-header";
    const heading = document.createElement("uni-text");
    heading.className = "np-title";
    heading.innerHTML = `<span>${title}</span>`;
    header.appendChild(heading);
    const body = document.createElement("uni-view");
    body.className = "np-body";
    for (const row of rows) body.appendChild(row);
    panel.append(header, body);
    if (panel.classList.contains("editor-tool-menu")) {
      // On a narrow screen the toolbar scrolls horizontally; the menu must not scroll with it.
      const rect = activePanel.anchor.getBoundingClientRect();
      panel.style.left = Math.max(8, Math.min(rect.left, innerWidth - panel.offsetWidth - 8)) + "px";
      panel.style.maxHeight = Math.max(64, innerHeight - rect.bottom - 14) + "px";
    }
  }

  function row(labelText, control) {
    const line = document.createElement("uni-view");
    line.className = "ppp-row";
    const label = document.createElement("uni-text");
    label.className = "ppp-label";
    label.innerHTML = `<span>${labelText}</span>`;
    const group = document.createElement("uni-view");
    group.className = "ppp-control-group";
    group.appendChild(control);
    line.append(label, group);
    return line;
  }

  function makeInput({ type = "number", min, max, step = 1, value, onInput, event = "input" }) {
    const input = document.createElement("input");
    input.type = type;
    input.className = "ppp-input";
    if (min !== undefined) input.min = String(min);
    if (max !== undefined) input.max = String(max);
    input.step = String(step);
    input.value = String(value);
    input.style.width = type === "range" ? "120px" : "56px";
    input.addEventListener(event, () => onInput(Number(input.value)));
    return input;
  }

  /** 参数调整单独预览，确认后才把当前图层的操作写入撤销历史。 */
  function previewAdjustment(definition, anchor) {
    if (!canEditLayer()) return;
    closePanel();
    const source = context.getImageData(0, 0, canvas.width, canvas.height);
    const mask = definition.wholeLayer ? null : selectedPixels();
    const dialog = openAdjustmentDialog(overlay, definition, source, mask, (operation, pixels) => {
      if (canEditLayer()) editor.applyOperation(definition.label, (ctx) => ctx.putImageData(pixels, 0, 0), operation);
    });
    dialog.addEventListener("close", () => anchor.focus(), { once: true });
  }

  function openAdjustPanel(anchor) {
    const panel = createPanel("adjust", anchor);
    panel.classList.add("editor-adjust-menu");
    const entries = [
      ["invert", "🌗", "Ctrl+I"],
      ["brightnessContrast", "☀️", "Ctrl+Shift+Y"],
      ["hueSaturation", "🌈", "Ctrl+U"],
      ["levels", "📊", "Ctrl+L"],
      ["curves", "📈", "Ctrl+M"],
      ["sharpen", "🔪", ""],
      ["transform", "📐", "Ctrl/⌘+Alt+T"],
    ];
    // Soften keeps its dedicated button in the toolbar.
    const rows = entries.map(([id, icon, shortcut]) => {
      const definition = ADJUSTMENTS.find((item) => item.id === id);
      const label = id === "transform" ? "变换" : definition.label;
      const line = document.createElement("div");
      line.className = "ppp-row";
      const button = layerButton(icon + (id === "curves" ? "色调曲线" : label),
        id === "invert" ? "应用反相" : label, () => {
          if (!canEditLayer()) return;
          closePanel();
          if (id === "transform") openSelectionTransform(id, null, anchor);
          else if (id === "invert") applySelectedAdjustment(id, label);
          else previewAdjustment(definition, anchor);
        }, !canEditLayer());
      if (shortcut) {
        const hint = document.createElement("kbd");
        hint.textContent = shortcut;
        button.append(hint);
      }
      line.append(button);
      return line;
    });
    panelShell(panel, "🎛️ 调整", rows);
  }

  // Keep locally available cleanup and sampling tools below the primary image tools.
  function openToolsPanel(anchor) {
    function restoreToolFocus(dialog) {
      dialog.addEventListener("close", () => anchor.focus(), { once: true });
    }

    const panel = createPanel("tools", anchor);
    const chromaKey = document.createElement("button");
    chromaKey.type = "button";
    chromaKey.className = "ppp-dropdown-btn";
    chromaKey.textContent = "色键清理";
    chromaKey.disabled = !canEditLayer();
    chromaKey.onclick = () => {
      if (!canEditLayer()) return;
      closePanel();
      const source = context.getImageData(0, 0, canvas.width, canvas.height);
      const dialog = openChromaKeyDialog(overlay, source, selectedPixels(), (operation, cleaned) => {
        editor.applyOperation("色键清理", (ctx) => ctx.putImageData(cleaned, 0, 0), operation);
      });
      restoreToolFocus(dialog);
    };
    const lighting = document.createElement("button");
    lighting.type = "button";
    lighting.className = "ppp-dropdown-btn";
    lighting.textContent = "💡光照/阴影";
    lighting.setAttribute("aria-label", "光照与阴影");
    lighting.classList.add("editor-menu-divider");
    lighting.disabled = !canEditLayer();
    lighting.onclick = () => {
      if (!canEditLayer()) return;
      closePanel();
      const source = context.getImageData(0, 0, canvas.width, canvas.height);
      const dialog = openLightingDialog(overlay, source, selectedPixels(), (operations, pixels) => {
        if (canEditLayer()) editor.applyOperation("光照与阴影", (ctx) => ctx.putImageData(pixels, 0, 0), operations);
      });
      restoreToolFocus(dialog);
    };
    const restore = document.createDocumentFragment();
    for (const [label, open] of [
      ["颜色恢复", openBlackEdgeDialog],
      ["边缘修复", openEdgeRestoreDialog],
    ]) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "ppp-dropdown-btn";
      button.textContent = label;
      button.disabled = !canEditLayer();
      button.onclick = () => {
        if (!canEditLayer()) return;
        closePanel();
        const source = context.getImageData(0, 0, canvas.width, canvas.height);
        const dialog = open(overlay, source, selectedPixels(), (operation, pixels) => {
          if (canEditLayer()) editor.applyOperation(label, (ctx) => ctx.putImageData(pixels, 0, 0), operation);
        });
        restoreToolFocus(dialog);
      };
      restore.appendChild(button);
    }
    const despill = layerButton("🎨 去色溢", null, () => {
      closePanel();
      setActiveTool("despill");
      el.toolsTrigger.focus({ preventScroll: true });
    }, !canEditLayer());
    const place = layerButton("📥置入图片", "置入图片", () => pickAndPlaceImage(), !canEditLayer());
    const paste = layerButton("粘贴图片", null, () => void placeImageFromClipboard(), !canEditLayer());
    const extras = document.createElement("div");
    extras.className = "editor-menu-extras editor-menu-divider";
    extras.append(paste, despill, chromaKey, ...restore.children);
    const rows = [
      place,
      lighting,
      extras,
      row("填充容差:", makeInput({
        min: 0, max: 100, value: tolerance, onInput: (value) => (tolerance = value),
      })),
    ];
    panelShell(panel, "🛠️ 工具", rows);
    panel.querySelector(".np-body").firstElementChild.after(
      layerButton("🖼️ 图层转新帧", "图层转新帧", () => {
        closePanel();
        void insertEditorFrames([canvas], "layer", "已提取为新帧");
      }, activeArchiveLayer()?.visible === false),
      layerButton("✂️ 切割…", "切割当前帧", async () => {
        closePanel();
        if (archiveBusy || leavePending || editor.isDrawing() || !await saveLayerBeforeChange()) return;
        const current = frame();
        const dialog = openEditorCutDialog(
          overlay,
          current.canvas,
          (images) => insertEditorFrames(images, "split", `已创建 ${images.length} 张新帧`),
          (tiles) => withArchiveChange(async () => {
            const isCurrent = () => overlay.isConnected && frame() === current;
            if (!await insertCutLayers(current, frames, tiles, activeArchiveLayerId, isCurrent)) {
              throw new Error("工程已更改，请重新切割");
            }
            await loadEditorLayer();
          }),
        );
        restoreToolFocus(dialog);
      }),
    );
  }

  /** Only the active layer is sampled. Keep the current editor, its pending edits and workset intact. */
  async function insertEditorFrames(images, suffix, message) {
    if (archiveBusy || leavePending || editor.isDrawing()) return;
    const current = frame();
    return withArchiveChange(async () => {
      const staged = await stageEditorFrames(frames, current, images, suffix);
      if (!overlay.isConnected || frame() !== current) {
        for (const item of staged) releaseCanvas(item.canvas);
        return;
      }
      const next = [...frames.slice(0, frameIndex + 1), ...staged, ...frames.slice(frameIndex + 1)];
      onFramesChange?.(next);
      frames = next;
      workspace.sync(frames, frameIndex);
      el.next.classList.remove("frame-nav-hidden");
      syncHistoryButtons();
      const notice = document.createElement("div");
      notice.setAttribute("role", "status");
      notice.textContent = message;
      notice.style.cssText = "position:absolute;z-index:80;bottom:15%;padding:10px 18px;border-radius:8px;background:#17202ccc;color:white;pointer-events:none";
      overlay.append(notice);
      setTimeout(() => notice.remove(), 1800);
    });
  }

  // ---------- 置入图片 / 粘贴图片 ----------

  const placementResources = new WeakMap();

  /** 等比缩到画布内并居中画到当前图层，可撤销 */
  async function placeImageFile(file) {
    if (!file || !canEditLayer()) return;
    await withArchiveChange(async () => {
      const bitmap = await createImageBitmap(file);
      const resourceCanvas = document.createElement("canvas");
      try {
        resourceCanvas.width = bitmap.width;
        resourceCanvas.height = bitmap.height;
        resourceCanvas.getContext("2d").drawImage(bitmap, 0, 0);
        const resource = await canvasToBlob(resourceCanvas);
        if (!resource) throw new Error("无法编码置入图片");
        if (!overlay.isConnected) return;

        const { width, height } = size();
        const scale = Math.min(1, width / bitmap.width, height / bitmap.height);
        const drawWidth = Math.max(1, Math.round(bitmap.width * scale));
        const drawHeight = Math.max(1, Math.round(bitmap.height * scale));
        const x = Math.round((width - drawWidth) / 2);
        const y = Math.round((height - drawHeight) / 2);
        const operation = {
          type: "placeImage",
          ref: `place-${generateProjectId()}`,
          nx: x / width,
          ny: y / height,
          nw: drawWidth / width,
          nh: drawHeight / height,
        };
        placementResources.set(operation, resource);
        placements.register(operation, resourceCanvas);
        editor.applyOperation("置入图片", (ctx) => {
          ctx.drawImage(resourceCanvas, x, y, drawWidth, drawHeight);
        }, operation);
        placements.sync(editor.getPendingOperations());
      } finally {
        bitmap.close();
        releaseCanvas(resourceCanvas);
      }
    });
  }

  function pickAndPlaceImage() {
    const picker = document.createElement("input");
    picker.type = "file";
    picker.accept = "image/*";
    picker.style.display = "none";
    picker.addEventListener("change", () => {
      const file = picker.files?.[0];
      picker.remove();
      if (file) void placeImageFile(file);
    });
    overlay.appendChild(picker);
    picker.click();
  }

  /** 剪贴板读取失败（无权限等）时只提示，不影响其它操作 */
  async function placeImageFromClipboard() {
    try {
      const items = (await navigator.clipboard?.read?.()) ?? [];
      for (const item of items) {
        const type = item.types.find((value) => value.startsWith("image/"));
        if (!type) continue;
        const blob = await item.getType(type);
        await placeImageFile(new File([blob], "clipboard.png", { type }));
        return;
      }
    } catch (error) {
      console.warn("[editor] 读取剪贴板失败:", error?.message ?? error);
    }
  }

  /** 系统粘贴：把剪贴板里的位图置入当前图层 */
  function onPaste(event) {
    const file = [...(event.clipboardData?.items ?? [])]
      .find((item) => item.type.startsWith("image/"))
      ?.getAsFile();
    if (!file) return;
    event.preventDefault();
    sampledPreview.confirmBefore(() => void placeImageFile(file));
  }
  window.addEventListener("paste", onPaste);

  function openSelectionTransform(type, drag = null, focusTarget = activePanel?.anchor) {
    finishMarquee();
    if (!canEditLayer()) return;
    const placed = type === "transform" && placements.size > 0;
    const mask = placed ? placements.mask() : selectedPixels();
    if (type === "selectionMove" && !mask) return;
    closePanel();
    const current = frame();
    // A menu/shortcut transform opens the same on-canvas preview immediately.
    // The automatic tool instead positions it during the initial pointer drag.
    const live = type === "transform" ? (drag ?? { ...el, lock: axisLock }) : null;
    const preview = openSelectionTransformDialog(overlay, {
      type, mask, drag: live, focusTarget, frame: current, layerId: activeArchiveLayerId ?? "L0",
      placementBounds: placed ? placements.bounds() : null,
      source: context.getImageData(0, 0, canvas.width, canvas.height),
      fillColor: currentBrushColor(), journal: editor.getPendingOperations(), placementResources,
    }, (label, operation, result, movedMask) => {
      if (!overlay.isConnected || current !== frame() || !canEditLayer()) return;
      if (placed) operation.placementRefs = placements.refs;
      editor.applyOperation(label, (ctx) => ctx.putImageData(result, 0, 0), operation);
      placements.sync(editor.getPendingOperations());
      if (live) {
        if (!placed && mask && movedMask) {
          selection.combine(movedMask, "replace");
          selectionRecipe = [];
        }
        drawSelectionOutline();
      } else setActiveTool("brush");
    });
    if (live && !drag) preview.confirm();
    return preview;
  }

  const automatic = createAutomaticOptions();
  const axisLock = automatic.panel.querySelector("[data-axis] input");
  el.container.after(automatic.panel);
  const selectionModes = [
    ["auto", "自动"],
    ["rect", "矩形"],
    ["lasso", "套索"],
    ["polygon", "多边形"],
    ["wand", "魔棒"],
  ];
  const selectionBar = document.createElement("div");
  selectionBar.className = "editor-selection-modes";
  selectionBar.setAttribute("role", "group");
  selectionBar.setAttribute("aria-label", "选择方式");
  selectionBar.append("选择方式:");
  const modeButtons = document.createElement("div");
  const tabHint = document.createElement("kbd");
  tabHint.textContent = "Tab";
  tabHint.title = "切换选择方式，Shift + Tab 反向切换";
  selectionBar.append(modeButtons, tabHint);
  for (const [mode, label] of selectionModes) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.dataset.mode = mode;
    button.onclick = () => switchSelectionMode(mode);
    modeButtons.append(button);
  }
  const compactSelectionTools = matchMedia("(max-width: 640px)");
  const selectionSettings = document.createElement("button");
  selectionSettings.type = "button";
  selectionSettings.className = "editor-selection-settings";
  selectionSettings.textContent = "选区设置";
  selectionSettings.setAttribute("aria-expanded", "false");
  selectionSettings.addEventListener("click", () => {
    if (activePanel?.kind === "selection") closePanel();
    else {
      openSelectionPanel(selectionSettings);
      selectionSettings.setAttribute("aria-expanded", "true");
    }
  });
  selectionBar.append(selectionSettings);
  el.toolbar.after(selectionBar);

  const rectangle = mountRectangleOptions(el.container);
  const selectionCards = mountSelectionCards(el.container, automatic, rectangle, {
    undo: undoVertex, cancel: cancelPolygon, finish: closePolygon, redraw: previewPolygon,
  });

  // Keep actions in reach when drawing dismisses the parameter popover.
  const selectionActions = document.createElement("details");
  selectionActions.className = "editor-selection-actions";
  selectionActions.setAttribute("aria-label", "已选中的内容");
  selectionActions.open = matchMedia("(min-width: 1001px)").matches;
  const title = document.createElement("summary");
  title.textContent = "已选中的内容";
  const status = document.createElement("span");
  const actions = document.createElement("div");
  const selectAll = layerButton("全选", null, () => changeSelection("selectAll"));
  const invert = layerButton("反选", null, () => changeSelection("invertSelection"));
  const clear = layerButton("清除选择", null, () => changeSelection("deselect"));
  const move = layerButton("移动选择框", null, toggleMarquee);
  move.title = "移动选择框 (Alt+M)";
  const hint = document.createElement("small");
  hint.textContent = "拖动选择框到目标位置，按 Esc 或切换工具即生效";
  const transformHint = document.createElement("small");
  transformHint.className = "editor-selection-transform-hint";
  const transform = layerButton("调整 → 变换", null, () => openSelectionTransform("transform", null, transform));
  transformHint.append("移动选中内容请使用", transform, "功能");
  const split = layerButton("拆分为新图层", null, () => splitToLayer(splitFillMode === "brush"));
  actions.append(selectAll, invert, clear, move, split);
  selectionActions.append(title, status, actions, hint, transformHint);
  el.container.after(selectionActions);

  function finishMarquee(remember = true) {
    if (!marquee) return;
    if (remember && marqueeStart?.shifted && marqueeStart.revision === editor.getRevision()) {
      rememberSelection(marqueeStart.before);
    }
    marqueeStart = null;
    marquee = null;
    overlay.classList.remove("editor-moving-marquee");
    syncBrushCursor();
    drawSelectionOutline();
  }

  function toggleMarquee() {
    if (marquee) return finishMarquee();
    if (selection.isEmpty() || archiveBusy || pointerStart || editor.isDrawing()) return;
    closePanel();
    setActiveTool("selection");
    const recipe = selectionRecipe;
    marqueeStart = { before: selectionSnapshot(), revision: editor.getRevision(), shifted: false };
    marquee = createMarqueeMove(selection, canvas.width, canvas.height, (shifted) => {
      // Tracking an old seed after translating the mask would silently re-select the old pixels.
      marqueeStart.shifted = shifted;
      selectionRecipe = shifted ? [] : recipe;
      drawSelectionOutline();
    });
    overlay.classList.add("editor-moving-marquee");
    syncBrushCursor();
    drawSelectionOutline();
  }

  function syncSelectionActions(outline) {
    const placed = placements.size > 0;
    const empty = selection.isEmpty() && !placed;
    selectionActions.toggleAttribute("data-has-objects", placed);
    selectionActions.toggleAttribute("data-has-mask", !empty);
    axisLock.parentElement.hidden = empty;
    const label = placed ? `已选中 ${placements.size} 个对象`
      : empty ? "无选中内容" : `已选 ${selection.getCount()} 像素（跨度 ${selectionSpan(outline)}）`;
    if (status.textContent !== label) status.textContent = label;
    title.textContent = marquee ? "🔄 选择框移动中" : "已选中的内容";
    hint.hidden = !marquee;
    transformHint.hidden = placed || empty || Boolean(marquee);
    transform.disabled = !canEditLayer();
    clear.disabled = empty;
    invert.disabled = empty || placed;
    move.disabled = placed || (empty && !marquee);
    move.setAttribute("aria-pressed", String(Boolean(marquee)));
    split.disabled = placed || empty || !canEditLayer();
  }

  function switchSelectionMode(mode) {
    pointerStart?.transform?.cancel();
    selectionTool = mode;
    if (mode !== "auto") placements.clear();
    pointerStart = null;
    lassoPoints = null;
    selectionRect = null;
    rectangle.panel.hidden = mode !== "rect";
    selectionCards.show(mode);
    polygonHover = null;
    automatic.panel.hidden = mode !== "auto";
    for (const button of modeButtons.querySelectorAll("[data-mode]")) {
      button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
    }
    drawSelectionOutline();
  }

  function openSelectionPanel(anchor) {
    const panel = createPanel("selection", anchor);
    const select = document.createElement("select");
    select.className = "ppp-input";
    for (const [value, label] of selectionModes) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      select.appendChild(option);
    }
    select.value = selectionTool;
    select.addEventListener("change", () => switchSelectionMode(select.value));
    const modifier = document.createElement("select");
    modifier.className = "ppp-input";
    modifier.setAttribute("aria-label", "选区组合");
    for (const [value, label] of [
      ["replace", "替换"],
      ["add", "添加"],
      ["subtract", "减去"],
      ["intersect", "相交"],
    ]) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      modifier.appendChild(option);
    }
    modifier.value = selectionModifier;
    modifier.addEventListener("change", () => { selectionModifier = modifier.value; });
    const contiguous = document.createElement("input");
    contiguous.type = "checkbox";
    contiguous.checked = selectionCards.contiguous.checked;
    contiguous.setAttribute("aria-label", "魔棒连续选区");
    contiguous.addEventListener("change", () => { selectionCards.contiguous.checked = contiguous.checked; });
    const splitControls = document.createElement("uni-view");
    splitControls.className = "ppp-control-group";
    const fill = document.createElement("select");
    fill.className = "ppp-input";
    fill.setAttribute("aria-label", "拆分填充方式");
    fill.append(new Option("复制", "current"), new Option("笔刷色", "brush"));
    fill.value = splitFillMode;
    fill.onchange = () => { splitFillMode = fill.value; };
    splitControls.append(fill, layerButton("拆分为新图层", null,
      () => splitToLayer(splitFillMode === "brush"), !canEditLayer()));
    const transforms = document.createElement("uni-view");
    transforms.className = "ppp-control-group";
    for (const [type, label] of [["selectionMove", "移动选区"], ["transform", "变换"]]) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "ppp-dropdown-btn";
      button.textContent = label;
      button.disabled = !canEditLayer() || (type === "selectionMove" && selection.isEmpty());
      button.onclick = () => openSelectionTransform(type);
      transforms.append(button);
    }
    const rows = [
      row("选区组合:", modifier),
      row("选区工具:", select),
      row("内容操作:", transforms),
      row("填充方式:", splitControls),
      row("魔棒连续选区:", contiguous),
      row(
        "魔棒容差:",
        makeInput({ min: 0, max: 100, value: automatic.tolerance, onInput: selectionCards.setTolerance }),
      ),
      row(
        "选区操作:",
        (() => {
          const group = document.createElement("uni-view");
          group.className = "ppp-control-group";
          for (const [label, action] of [["反选", "invertSelection"], ["清除", "deselect"]]) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "ppp-dropdown-btn";
            button.textContent = label;
            button.addEventListener("click", () => changeSelection(action));
            group.appendChild(button);
          }
          return group;
        })(),
      ),
    ];
    panelShell(panel, "⛶ 选区", rows);
  }

  /** 图层面板使用工作集共用的工程图层结构。 */
  function openLayerPanel(anchor) {
    if (activePanel?.kind === "layers") {
      closePanel();
      return;
    }
    createPanel("layers", anchor);
    renderLayerPanel();
  }

  async function saveLayerBeforeChange() {
    if (!dirty || !editor.getPendingOperations().length) return true;
    return globalThis.confirm("保存当前图层的编辑后继续？") && await commit();
  }

  function splitToLayer(cut) {
    if (archiveBusy || !canEditLayer() || editor.isDrawing()) return;
    closePanel();
    void changeArchivedLayer({ type: "split", mask: selectedPixels(), cut, fillColor: currentBrushColor() });
  }

  async function changeArchivedLayer(action) {
    if (archiveBusy || !await saveLayerBeforeChange()) return;
    const current = frame();
    await withArchiveChange(async () => {
      const isCurrent = () => overlay.isConnected && frame() === current;
      const existing = editableArchive(current);
      if (!existing) {
        const archive = await createWorkspaceArchiveEdit(current, frames);
        if (!isCurrent() || current.canvas !== archive.canvas) return;
        current.archiveEdit = archive;
      }
      let changed;
      try {
        changed = await applyArchivedLayerChange(
          current,
          frames,
          activeArchiveLayerId ?? "L0",
          action,
          isCurrent,
        );
      } finally {
        if (!changed && !existing) delete current.archiveEdit;
      }
      if (changed) await loadEditorLayer();
      renderLayerPanel();
    });
  }

  function layerButton(text, label, run, disabled = false) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ppp-dropdown-btn";
    button.textContent = text;
    if (label) button.setAttribute("aria-label", label);
    button.disabled = disabled;
    button.addEventListener("click", run);
    return button;
  }

  function archiveLayerRows(registry) {
    const rows = [];
    const active = activeArchiveLayerId ?? "L0";
    for (const [index, layer] of registry.entries()) {
      const controls = document.createElement("uni-view");
      controls.className = "editor-layer-row";
      const { id, visible, locked } = layer;
      const label = archivedLayerName(layer);
      const name = document.createElement("input");
      name.type = "text";
      name.className = "ppp-input";
      name.defaultValue = label;
      name.readOnly = id === "L0";
      name.maxLength = 24;
      name.setAttribute("aria-label", `图层 ${id} 名称`);
      name.addEventListener("keydown", (event) => {
        if (event.key === "Enter") name.blur();
      });
      name.addEventListener("change", () => {
        if (name.value === label) return;
        void changeArchivedLayer({ type: "rename", id, name: name.value });
      });

      const selected = active === id;
      controls.setAttribute("aria-current", String(selected));
      const visibilityAction = visible === false ? "显示" : "隐藏";
      const lockAction = locked ? "解锁" : "锁定";
      controls.append(
        name,
        layerButton(visible === false ? "隐藏" : "显示", `${visibilityAction} ${label}`, () =>
          changeArchivedLayer({ type: "visibility", id })),
        layerButton(locked ? "已锁定" : "未锁定", `${lockAction} ${label}`, () =>
          changeArchivedLayer({ type: "lock", id })),
        layerButton("上移", `上移 ${label}`, () =>
          changeArchivedLayer({ type: "move", id, delta: 1 }), index === registry.length - 1),
        layerButton("下移", `下移 ${label}`, () =>
          changeArchivedLayer({ type: "move", id, delta: -1 }), index === 0),
        layerButton("复制", `复制 ${label}`, () => changeArchivedLayer({ type: "duplicate", id })),
        layerButton("删除", `删除 ${label}`, () => {
          if (globalThis.confirm(`删除图层「${label}」？`)) void changeArchivedLayer({ type: "delete", id });
        }, id === "L0" || registry.length === 1),
        layerButton(selected ? "当前" : "选中", null, async () => {
          if (!await saveLayerBeforeChange()) return;
          if (await withArchiveChange(() => loadEditorLayer(id))) renderLayerPanel();
        }, selected),
      );
      rows.unshift(controls);
    }
    const actions = document.createElement("uni-view");
    actions.className = "editor-layer-actions";
    const heading = document.createElement("uni-text");
    heading.className = "ppp-label";
    heading.textContent = "图层操作";
    actions.append(heading);
    const visibleLayers = registry.filter((layer) => layer.visible !== false);
    const hiddenCount = registry.length - visibleLayers.length;
    const flattenWarning = hiddenCount
      ? `有 ${hiddenCount} 个隐藏图层，其内容不会进入拼合结果。确定拼合？`
      : "拼合图层？";
    for (const [type, label, disabled] of [
      ["add", "新建图层", false],
      ["mergeDown", "向下合并", registry.findIndex(({ id }) => id === active) <= 0],
      ["mergeVisible", "合并可见图层", visibleLayers.length < 2 || !visibleLayers.some(({ id }) => id === active)],
      ["flatten", "拼合图层", visibleLayers.length < 2],
    ]) {
      actions.append(layerButton(label, null, () => {
        const message = type === "flatten" ? flattenWarning : `${label}？`;
        if (type === "add" || globalThis.confirm(message)) void changeArchivedLayer({ type });
      }, disabled));
    }
    rows.push(actions);
    return rows;
  }

  function renderLayerPanel() {
    if (!activePanel || activePanel.kind !== "layers") return;
    const archive = editableArchive(frame());
    const registry = (archive?.context.registry ?? defaultLayerRegistry()).filter(Boolean);
    const { panel } = activePanel;
    panelShell(panel, "图层", archiveLayerRows(registry));
  }

  // ---------- 保存 / 关闭 ----------

  /** 把编辑画布写回帧画布（导出与整理页都读这份画布） */
  function syncSavedState() {
    workspace.sync(frames, frameIndex);
    dirty = false;
    el.save.classList.add("btn-save-disabled");
    el.save.querySelector(".btn-save-text")?.classList.add("btn-save-text-disabled");
    syncHistoryButtons();
  }

  async function withArchiveChange(action) {
    if (archiveBusy) return false;
    archiveBusy = true;
    overlay.inert = true;
    try {
      await action();
      return true;
    } catch (error) {
      if (overlay.isConnected) globalThis.alert?.(error.message);
      return false;
    } finally {
      archiveBusy = false;
      overlay.inert = false;
    }
  }

  async function commit() {
    if (archiveBusy) return false;
    if (!dirty) return true;
    const current = frame();
    const journal = editor.getPendingOperations();
    if (!journal.length) return true;
    const blobs = Object.fromEntries(journal.flatMap((operation) =>
      placementResources.has(operation) ? [[operation.ref, placementResources.get(operation)]] : [],
    ));

    return withArchiveChange(async () => {
      const isCurrent = () => overlay.isConnected && frame() === current;
      const existing = editableArchive(current);
      const archive = existing ?? await createWorkspaceArchiveEdit(current, frames);
      if (!isCurrent()) throw new Error("工程在处理期间已更改");
      current.archiveEdit = archive;
      try {
        await commitArchiveEditorSession(
          current, archive, journal, isCurrent, activeArchiveLayerId ?? archive.context.activeLayerId, blobs,
        );
      } catch (error) {
        if (!existing && current.archiveEdit === archive) delete current.archiveEdit;
        throw error;
      }
      await loadEditorLayer(activeArchiveLayerId ?? undefined);
    });
  }

  async function readBatchLayer(target, archive, layerId, operations) {
    const surfaces = await renderArchiveEditorLayers(target, archive, layerId, operations);
    try {
      const active = surfaces[1];
      return active.getContext("2d").getImageData(0, 0, active.width, active.height);
    } finally {
      for (const surface of surfaces) if (surface && surface !== target.canvas) releaseCanvas(surface);
    }
  }

  function smartJournalResolver(layerId, anchors, distances, skipped, applyBlindUnsmart) {
    const track = createSmartBatchTracker({ applyBlindUnsmart });
    return async (target, operations, archive) => {
      const resolved = [];
      const distance = distances.get(target);
      const position = { direction: Math.sign(distance), frameIndex: distance };
      const masks = new Map();
      let initialSnapshot;
      for (const [index, operation] of operations.entries()) {
        const { sample, wand } = anchors[index];
        let matched;
        if (!sample && !wand) {
          matched = track(operation, position);
        } else if (wand && masks.has(wand)) {
          // Reusing a selection must not advance its motion history twice on one frame.
          const mask = masks.get(wand);
          if (mask) matched = { ...operation, mask };
        } else {
          if (!initialSnapshot && (wand || !resolved.length)) {
            initialSnapshot = await readBatchLayer(target, archive, layerId, archive.operations);
          }
          const imageData = resolved.length
            ? await readBatchLayer(target, archive, layerId, [...archive.operations, ...resolved])
            : initialSnapshot;
          if (wand) {
            const mask = replaySelectionRecipe(wand, { ...position, imageData, initialSnapshot }, track);
            masks.set(wand, mask);
            if (mask) matched = { ...operation, mask };
          } else {
            // Fill samples only the pixels immediately preceding their own edit.
            const seed = track({ ...sample, ...operation }, { ...position, imageData });
            if (seed) {
              // 取样类操作按重新取到的参考色整体重放，其余操作只回写跟踪到的锚点。
              matched = isSampleBasedSmartOperation(operation)
                ? seed
                  : { ...operation, nx: seed.nx, ny: seed.ny, tolerance: seed.tolerance };
            }
          }
        }
        if (matched) resolved.push(matched);
        else if (sample || wand) skipped.set(target.uid, (skipped.get(target.uid) ?? 0) + 1);
      }
      return resolved;
    };
  }

  async function applyBatch() {
    if (archiveBusy || el.batch.getAttribute("aria-disabled") === "true") return;
    const source = frame();
    const targets = batchTargets(source);
    const journal = editor.getPendingOperations();
    closePanel();
    const workset = frames.filter((candidate) => candidate === source || candidate.selected);
    const anchor = workset.indexOf(source);
    const distances = new Map(workset.map((candidate, index) => [candidate, index - anchor]));
    const anchors = journal.map((operation) => ({
      sample: smartAnchors.get(operation) ?? (isSmartBatchOperation(operation) ? operation : null),
      wand: selectionRecipes.get(operation.mask),
    }));
    const untrackedCount = countUntrackedEdits(journal, anchors);
    const settings = await confirmBatchApply(overlay, {
      untrackedCount,
      operations: journal,
      canvasSize: size(),
      frameCount: targets.length + 1,
      forwardCount: targets.filter((target) => distances.get(target) > 0).length,
      supportsSmart: anchors.some(({ sample, wand }) => sample || wand),
    });
    if (!settings || !overlay.isConnected || !await commit()) return;
    const operations = journal;
    const skipped = new Map();
    const orderedTargets = settings.smart
      ? [...targets].sort((a, b) => Math.abs(distances.get(a)) - Math.abs(distances.get(b)))
      : targets;
    let completed = false;
    await withArchiveChange(async () => {
      const archive = editableArchive(source);
      const isCurrent = () => overlay.isConnected && frame() === source;
      const layerId = activeArchiveLayerId ?? archive.context.activeLayerId;
      const progress = settings.rules.length
        ? (target, recorded) => applyBatchProgression(recorded, settings.rules, distances.get(target))
        : (_target, recorded) => recorded;
      completed = await runBatchWithProgress(orderedTargets.length, async (task) => {
        // A cancelled attempt must not carry matching history into its retry.
        skipped.clear();
        const smart = settings.smart ? smartJournalResolver(layerId, anchors, distances, skipped, settings.applyBlindUnsmart) : null;
        const resolveJournal = async (target, recorded, targetArchive) => {
          const resolved = progress(target, recorded);
          return smart ? smart(target, resolved, targetArchive) : resolved;
        };
        if (await commitArchiveBatch(source, orderedTargets, operations, isCurrent, layerId, resolveJournal, { ...task, bake: settings.smart })) {
          workspace.sync(frames, frameIndex);
          syncHistoryButtons();
        }
      });
    });
    const omitted = settings.smart && !settings.applyBlindUnsmart ? untrackedCount : 0;
    if (completed && (skipped.size || omitted) && overlay.isConnected) {
      await showSmartBatchReport(overlay, skipped, omitted);
    }
  }

  async function retractBatch() {
    if (archiveBusy) return;
    const source = frame();
    closePanel();
    if (!await confirmBatchUndo(overlay) || !overlay.isConnected || !await commit()) return;
    await withArchiveChange(async () => {
      const isCurrent = () => overlay.isConnected && frame() === source;
      if (!await undoArchiveBatch(source, frames, isCurrent, retainedFrames)) return;
      await loadEditorLayer();
      renderLayerPanel();
    });
  }

  function close() {
    if (archiveBusy) return;
    closePanel();
    placedHandles.dispose();
    editor.detach();
    releaseScrollbars();
    releasePan();
    hideLoupe();
    resize.disconnect();
    workspace.dispose();
    window.removeEventListener("blur", hideBrushCursor);
    window.removeEventListener("resize", syncBrushCursor);
    document.removeEventListener("pointerdown", closeOutsidePanel);
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("keyup", onKeyUp);
    window.removeEventListener("paste", onPaste);
    overlay.remove();
    onClose?.({ uid: frame()?.uid, index: frameIndex });
  }

  // ---------- 工具切换 ----------

  let toolBeforePicking = "brush";
  const syncDespillTool = mountDespillTool({
    overlay, toolbar: el.toolbar, canvas, editor, clientToCanvas,
    canApply: () => !archiveBusy && canEditLayer() && !editor.isDrawing(),
  });

  function setActiveTool(next) {
    finishMarquee();
    if (next === "eyedropper" && tool !== next) toolBeforePicking = tool;
    const picking = next === "eyedropper";
    el.eyedropper.setAttribute("aria-pressed", String(picking));
    el.eyedropper.classList.toggle("brush-color-picker-btn-active", picking);
    el.colorBox?.classList.toggle("color-preview-box-sampling", picking);
    if (tool === "selection" || next === "selection") switchSelectionMode(selectionTool);
    if (tool !== next) workspace.resetOptions();
    tool = next;
    overlay.dataset.activeTool = next;
    brushPanelTitle.textContent = next === "eraser" ? "🧹 橡皮擦" : "🖌️ 画笔";
    overlay.classList.toggle("editor-selecting", next === "selection");
    sampledPreview.syncTool(next);
    syncDespillTool(next === "despill");
    editor.setEraser(next === "eraser");
    // 只有画笔与橡皮擦直接在画布上落笔，其余工具由各自的指针逻辑处理
    editor.setEnabled(canEditLayer() && (next === "brush" || next === "eraser"));
    const keyword = {
      selection: "选区",
      brush: "画笔",
      eraser: "橡皮擦",
      fill: "填充",
      rect: "矩形",
      ellipse: "椭圆",
    }[next];
    for (const button of el.toolButtons) {
      const active = Boolean(keyword) && button.textContent.includes(keyword);
      button.classList.toggle("tool-active", active);
      const text = button.querySelector(".tool-btn-text");
      const transparent = button.querySelector(".tool-btn-split-sub-active");
      text?.classList.toggle("tool-btn-text-active", active && !transparent);
      button.querySelector(".tool-btn-split-main")?.classList.toggle("tool-active", active && !transparent);
      button.querySelector(".tool-btn-split-sub")?.classList.toggle("tool-active", active && !!transparent);
    }
    syncBrushCursor();
  }

  // ---------- 画布指针操作（填充 / 矩形选区） ----------

  let tolerance = 15;
  let fillBlendMode = "replace";
  let pointerStart = null;

  // 填充模式：覆盖 / 叠加 / 加色 / 减色
  const blendButtons = [...overlay.querySelectorAll(".fill-blend-mode-row .eraser-restore-seg-btn")];
  const BLEND_BY_LABEL = { 覆盖: "replace", 叠加: "overlay", 加色: "add", 减色: "subtract" };
  function setFillBlendMode(mode) {
    fillBlendMode = mode;
    sampledPreview.update();
    for (const button of blendButtons) {
      const active = BLEND_BY_LABEL[button.textContent.trim()] === mode;
      button.classList.toggle("eraser-restore-seg-btn-active", active);
      button.querySelector(".eraser-restore-seg-text")?.classList.toggle("eraser-restore-seg-text-active", active);
    }
  }
  for (const button of blendButtons) {
    const mode = BLEND_BY_LABEL[button.textContent.trim()];
    if (mode) button.addEventListener("click", () => setFillBlendMode(mode));
  }

  function clientToCanvas(event) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const { width, height } = size();
    return {
      x: Math.min(width, Math.max(0, ((event.clientX - rect.left) / rect.width) * width)),
      y: Math.min(height, Math.max(0, ((event.clientY - rect.top) / rect.height) * height)),
    };
  }

  // 选区工具：自动 / 矩形 / 套索 / 多边形 / 魔棒
  let selectionTool = "auto";
  let lassoPoints = null;
  let polygonModifier = "replace";
  let polygonHover = null;

  function commitSelectionShape(createMask, anchor = null, modifier = selectionModifier) {
    rememberSelection();
    combineSelectionShape(createMask, anchor, modifier);
  }

  function combineSelectionShape(createMask, anchor, modifier) {
    placements.clear();
    const { width, height } = size();
    let incomingMask;
    if (modifier === "replace" || (modifier === "add" && selection.isEmpty())) {
      createMask(selection);
      if (anchor) incomingMask = selection.getMask();
      selectionRecipe = [];
    } else {
      const incoming = createSelection(width, height);
      createMask(incoming);
      incomingMask = incoming.getMask();
      selection.combine(incomingMask, modifier);
    }
    selectionRecipe = selection.isEmpty() ? [] : incomingMask
      ? appendSelectionStep(selectionRecipe, incomingMask, modifier, anchor, width, height)
      : [];
  }

  // Fill after combining, never on subtraction: an added stroke can close a previous gap.
  function commitManualSelection(createMask, anchor, modifier) {
    commitSelectionShape(createMask, anchor, modifier);
    if (!rectangle.fill.checked || !["replace", "add"].includes(modifier) || selection.isEmpty()) return;
    const holes = rectangleHoles(selection.getMask(), canvas.width, canvas.height);
    if (holes) combineSelectionShape((target) => target.combine(holes, "replace"), null, "add");
  }

  function cancelPolygon() {
    polygonHover = lassoPoints = null;
    drawSelectionOutline();
  }

  function commitLasso(path, modifier) {
    if (path.length < 3) return;
    const options = { includeEdges: modifier !== "intersect" };
    commitManualSelection((target) => target.setLasso(path, options), null, modifier);
  }

  function closePolygon() {
    if (!lassoPoints || lassoPoints.length < 3) return;
    commitLasso(lassoPoints, polygonModifier);
    cancelPolygon();
  }

  function undoVertex() {
    lassoPoints?.pop();
    polygonHover = null;
    drawSelectionOutline();
  }

  // Closing uses a screen-space radius and takes precedence over angle snapping.
  function polygonVertex(point) {
    if (!lassoPoints?.length) return point;
    const first = lassoPoints[0];
    if (lassoPoints.length >= 3 && Math.hypot(point.x - first.x, point.y - first.y) * zoom <= 10) return first;
    return snapPolygonVertex(lassoPoints.at(-1), point, selectionCards.vertices.degrees);
  }

  function previewPolygon() {
    if (!lassoPoints?.length) return;
    drawSelectionOutline(polygonHover ? [...lassoPoints, polygonVertex(polygonHover)] : lassoPoints);
  }

  function dropVertex(point, modifier, time) {
    if (!lassoPoints?.length) polygonModifier = modifier;
    lassoPoints ??= [];
    polygonHover = null;
    const vertex = polygonVertex(point);
    const last = lassoPoints.at(-1);
    const doubleClick = last && time - last.time <= 400 && Math.hypot(point.x - last.x, point.y - last.y) * zoom <= 8;
    if (vertex === lassoPoints[0] || (doubleClick && lassoPoints.length >= 3)) {
      closePolygon();
      return;
    }
    if (!last || Math.hypot(vertex.x - last.x, vertex.y - last.y) >= 1) lassoPoints.push({ ...vertex, time });
    drawSelectionOutline();
  }

  function selectionPointerDown(event, grip = null) {
    if (tool !== "selection" || !event.isPrimary || event.button !== 0) return;
    const point = clientToCanvas(event);
    if (!point) return;
    event.preventDefault();
    if (document.activeElement?.closest(".editor-selection-card, .editor-selection-modes")) document.activeElement.blur();
    if (marquee) {
      canvas.setPointerCapture(event.pointerId);
      marquee.begin(point, event.pointerId);
      return;
    }
    const modifier = event.altKey ? "subtract" : event.shiftKey ? "add" : selectionModifier;
    if (selectionTool === "polygon") {
      pointerStart = { id: event.pointerId, modifier };
      canvas.setPointerCapture(event.pointerId);
      return;
    }
    if (selectionTool === "auto") {
      // 画布按下已阻止默认聚焦，仅在实际点回画布时从参数输入框交还快捷键。
      if (automatic.panel.contains(document.activeElement)) document.activeElement.blur();
      const inside = placements.inside(point) || selection.contains(point.x, point.y);
      const moving = canEditLayer() && (grip || (modifier === "replace" && inside));
      pointerStart = {
        ...point, id: event.pointerId, clientX: event.clientX, clientY: event.clientY,
        modifier, grip, centered: event.altKey,
        moveOrigin: moving ? transformPoint(canvas, event) : null,
      };
      canvas.setPointerCapture(event.pointerId);
      return;
    }
    if (selectionTool === "wand") {
      const tolerance = automatic.tolerance;
      const x = Math.round(point.x);
      const y = Math.round(point.y);
      if (x >= canvas.width || y >= canvas.height) return;
      const image = context.getImageData(0, 0, canvas.width, canvas.height);
      const offset = (y * image.width + x) * 4;
      const anchor = {
        type: "floodFill",
        nx: point.x / image.width,
        ny: point.y / image.height,
        tolerance,
        contiguous: selectionCards.contiguous.checked,
        seedColor: [...image.data.subarray(offset, offset + 4)],
      };
      commitManualSelection((target) => target.magicWandPixels(image, x, y, tolerance, selectionCards.contiguous.checked), anchor, modifier);
      selectionRect = null;
      drawSelectionOutline();
      return;
    }
    if (selectionTool === "lasso") {
      pointerStart = { ...point, id: event.pointerId, modifier };
      lassoPoints = [point];
      canvas.setPointerCapture(event.pointerId);
    }
    if (selectionTool === "rect") {
      // Canvas pointerdown suppresses native focus changes. Restore editor shortcuts after a checkbox click.
      if (rectangle.panel.contains(document.activeElement)) document.activeElement.blur();
      pointerStart = { ...point, id: event.pointerId,
        modifier };
      canvas.setPointerCapture(event.pointerId);
    }
  }

  function selectionPointerMove(event) {
    if (marquee) return marquee.update(clientToCanvas(event), event.pointerId);
    if (tool === "selection" && selectionTool === "polygon" && lassoPoints?.length) {
      polygonHover = clientToCanvas(event);
      previewPolygon();
      return;
    }
    if (tool !== "selection" || pointerStart?.id !== event.pointerId) return;
    const point = clientToCanvas(event);
    if (!point) return;
    if (selectionTool === "auto") {
      if (!lassoPoints) {
        if (Math.hypot(event.clientX - pointerStart.clientX, event.clientY - pointerStart.clientY) < 4) return;
        if (pointerStart.moveOrigin) {
          pointerStart.transform ??= openSelectionTransform("transform", {
            ...el, lock: axisLock, origin: pointerStart.moveOrigin, pointerType: event.pointerType,
            grip: pointerStart.grip, centered: pointerStart.centered,
          });
          pointerStart.transform?.update(transformPoint(canvas, event));
          return;
        }
        lassoPoints = [pointerStart];
      }
    }
    if (selectionTool === "lasso" || selectionTool === "auto") {
      const last = lassoPoints[lassoPoints.length - 1];
      if (Math.hypot(point.x - last.x, point.y - last.y) < 1) return;
      lassoPoints.push(point);
      drawSelectionOutline(lassoPoints);
      return;
    }
    const end = rectangleEnd(pointerStart, point, rectangle.square.checked);
    selectionRect = {
      x: Math.min(pointerStart.x, end.x),
      y: Math.min(pointerStart.y, end.y),
      width: Math.abs(end.x - pointerStart.x),
      height: Math.abs(end.y - pointerStart.y),
    };
    drawSelectionOutline();
  }

  function selectionPointerUp(event) {
    if (marquee) return marquee.update(clientToCanvas(event), event.pointerId, true);
    if (tool !== "selection" || pointerStart?.id !== event.pointerId) return;
    if (selectionTool === "polygon") {
      const point = clientToCanvas(event);
      const { modifier } = pointerStart;
      pointerStart = null;
      if (point) dropVertex(point, modifier, event.timeStamp);
      return;
    }
    if (selectionTool === "auto") {
      const start = pointerStart;
      const path = lassoPoints;
      pointerStart = lassoPoints = null;
      if (start.transform) {
        const point = transformPoint(canvas, event);
        if (event.type === "pointerup") start.transform.confirm(point);
        else start.transform.cancel();
        return;
      }
      if (start.grip) return;
      if (event.type === "pointerup") {
        if (path) {
          if (path.length >= 3) commitSelectionShape((target) => target.setLasso(path), null, start.modifier);
        } else {
          // 仅读取当前层，不能用吸管的合成图，也不能穿过空白选中底层。
          const image = context.getImageData(0, 0, canvas.width, canvas.height);
          if (placements.pick(image, start, start.modifier)) {
            selection.clear();
            selectionRecipe = [];
          } else {
            const mask = autoSelectionMask(image, start, automatic.tolerance, automatic.fillHoles);
            if (mask) commitSelectionShape((target) => target.combine(mask, "replace"), null, start.modifier);
          }
        }
      }
      drawSelectionOutline();
      return;
    }
    const { modifier } = pointerStart;
    pointerStart = null;
    if (selectionTool === "lasso") {
      const path = lassoPoints || [];
      lassoPoints = null;
      selectionRect = null;
      commitLasso(path, modifier);
      drawSelectionOutline();
      return;
    }
    if (!selectionRect || selectionRect.width < 1 || selectionRect.height < 1) {
      selectionRect = null;
      if (modifier === "replace") commitSelectionShape((target) => target.clear(), null, modifier);
      drawSelectionOutline();
      return;
    }
    const { x, y, width, height } = selectionRect;
    const fill = modifier === "add" && rectangle.fill.checked && !selection.isEmpty();
    commitSelectionShape((target) => target.setRect(x, y, width, height), null, modifier);
    if (fill) {
      const holes = rectangleHoles(selection.getMask(), canvas.width, canvas.height);
      if (holes) combineSelectionShape((target) => target.combine(holes, "replace"), null, "add");
    }
    selectionRect = null;
    drawSelectionOutline();
  }

  function currentBrushColor() {
    const hex = brushColor.replace("#", "");
    const rgb = [0, 2, 4].map((offset) => parseInt(hex.slice(offset, offset + 2), 16));
    return `rgba(${rgb.join(",")},${brushOpacity})`;
  }

  // Transparent fill is a tool option, not a change to the brush.
  function sampledFillColor() {
    return transparentFill ? "transparent" : currentBrushColor();
  }

  function sampledEdit(type, point) {
    const { width, height } = size();
    const operation = {
      type,
      nx: Math.min(width - 1, Math.floor(point.x)) / width,
      ny: Math.min(height - 1, Math.floor(point.y)) / height,
      fillColor: sampledFillColor(),
      tolerance,
    };
    const mask = selectedPixels();
    if (mask) operation.mask = mask;
    return operation;
  }

  function rememberSmartAnchor(operation) {
    if (operation.mask) return;
    const anchor = describeSmartBatchAnchor(operation, context.getImageData(0, 0, canvas.width, canvas.height));
    if (isSmartBatchOperation(anchor)) smartAnchors.set(operation, anchor);
  }

  const sampledPreview = mountSampledPreview({
    overlay, el,
    getSettings() {
      const fillColor = sampledFillColor();
      const blendMode = transparentFill ? "replace" : fillBlendMode;
      if (blendMode === "overlay" || (channelRgb && channelAlpha)) return { fillColor, blendMode };
      return {
        fillColor,
        blendMode: channelRgb || channelAlpha ? blendMode : null,
        channelMask: { rgb: channelRgb, alpha: channelAlpha },
      };
    },
    commit(operation, surface) {
      rememberSmartAnchor(operation);
      const label = "填充";
      editor.applyOperation(label, (ctx) => {
        ctx.clearRect(0, 0, surface.width, surface.height);
        ctx.drawImage(surface, 0, 0);
      }, operation);
    },
  });

  function sampledPointerDown(event) {
    if (tool !== "fill" || !canEditLayer() || archiveBusy ||
        !event.isPrimary || event.button !== 0 || event.defaultPrevented) return;
    const point = clientToCanvas(event);
    if (!point) return;
    event.preventDefault();
    sampledPreview.begin(sampledEdit("floodFill", point));
  }

  // ---------- 形状（矩形 / 椭圆） ----------

  let shapeDrag = null;

  /** Rectangles start at a corner. Ellipses start at their center. */
  function drawShape(point, square) {
    const { start, baseline, kind, settings, strokeBuffer } = shapeDrag;
    const { width, height } = baseline;
    context.putImageData(baseline, 0, 0);
    const dx = point.x - start.x;
    const dy = point.y - start.y;
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    const w = square ? side : Math.abs(dx);
    const h = square ? side : Math.abs(dy);
    if (w < 2 || h < 2) return null;
    const geometry = kind === "rect"
      ? {
          type: "rectFill",
          nx: (dx < 0 ? start.x - w : start.x) / width,
          ny: (dy < 0 ? start.y - h : start.y) / height,
          nw: w / width,
          nh: h / height,
        }
      : {
          type: "ellipseFill",
          ncx: start.x / width,
          ncy: start.y / height,
          nrx: w / width,
          nry: h / height,
        };
    const operation = { ...geometry, ...settings };
    applyEditorShape(context, operation, strokeBuffer);
    return operation;
  }

  function shapePointerDown(event) {
    if (shapeDrag || event.button !== 0 || !event.isPrimary || !canEditLayer()) return;
    if (tool !== "rect" && tool !== "ellipse") return;
    const start = clientToCanvas(event);
    if (!start || (fillBlendMode !== "overlay" && !channelRgb && !channelAlpha)) return;
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    const mask = selectedPixels();
    const strokeBuffer = { canvas: null, set: (surface) => { strokeBuffer.canvas = surface; } };
    shapeDrag = {
      start,
      pointerId: event.pointerId,
      kind: tool,
      baseline: context.getImageData(0, 0, canvas.width, canvas.height),
      strokeBuffer,
      settings: {
        fillColor: currentBrushColor(),
        blendMode: fillBlendMode,
        ...(mask && { mask }),
        ...(fillBlendMode !== "overlay" && { channelMask: { rgb: channelRgb, alpha: channelAlpha } }),
      },
    };
  }

  function shapePointerMove(event) {
    if (shapeDrag?.pointerId !== event.pointerId) return;
    const point = clientToCanvas(event);
    if (point) drawShape(point, event.shiftKey);
  }

  function shapePointerUp(event) {
    if (shapeDrag?.pointerId !== event.pointerId) return;
    const { baseline, kind, strokeBuffer } = shapeDrag;
    const point = event.type === "pointerup" && clientToCanvas(event);
    try {
      if (!point) {
        context.putImageData(baseline, 0, 0);
        return;
      }
      const operation = drawShape(point, event.shiftKey);
      if (operation) editor.recordHistory(kind === "rect" ? "矩形" : "椭圆", baseline, operation);
    } finally {
      shapeDrag = null;
      if (strokeBuffer.canvas) releaseCanvas(strokeBuffer.canvas);
    }
  }

  let transparentFill = false;

  canvas.addEventListener("pointerdown", selectionPointerDown);
  canvas.addEventListener("pointermove", selectionPointerMove);
  canvas.addEventListener("pointerup", selectionPointerUp);
  canvas.addEventListener("pointerleave", () => {
    if (selectionTool !== "polygon" || !polygonHover) return;
    polygonHover = null;
    previewPolygon();
  });
  function cancelSelection(event) {
    if (marquee) return marquee.cancel(event.pointerId);
    if (pointerStart?.id !== event.pointerId) return;
    pointerStart.transform?.cancel();
    pointerStart = selectionRect = polygonHover = null;
    if (selectionTool !== "polygon") lassoPoints = null;
    drawSelectionOutline();
  }
  canvas.addEventListener("pointercancel", cancelSelection);
  canvas.addEventListener("lostpointercapture", cancelSelection);
  canvas.addEventListener("pointerdown", sampledPointerDown);
  canvas.addEventListener("pointerdown", shapePointerDown);
  canvas.addEventListener("pointermove", shapePointerMove);
  canvas.addEventListener("pointerup", shapePointerUp);
  canvas.addEventListener("pointercancel", shapePointerUp);
  canvas.addEventListener("lostpointercapture", shapePointerUp);

  // 填充的"透明"子按钮：把当前操作改成擦成透明
  overlay.querySelectorAll(".tool-btn-split-sub").forEach((sub) => {
    sub.addEventListener("click", (event) => {
      event.stopPropagation();
      transparentFill = true;
      for (const entry of overlay.querySelectorAll(".tool-btn-split-sub")) {
        entry.classList.toggle("tool-btn-split-sub-active", entry === sub);
      }
        setActiveTool("fill");
    });
  });


  // ---------- 通道遮罩（颜色 / 透明度） ----------

  let channelRgb = el.colorChannel ? el.colorChannel.classList.contains("channel-mask-checkbox-checked") : true;
  let channelAlpha = el.alphaChannel ? el.alphaChannel.classList.contains("channel-mask-checkbox-checked") : true;


  function syncChannelMask() {
    editor.setChannelMask({ rgb: channelRgb, alpha: channelAlpha });
    sampledPreview.update();
    for (const [element, checked] of [
      [el.colorChannel, channelRgb],
      [el.alphaChannel, channelAlpha],
    ]) {
      if (!element) continue;
      element.classList.toggle("channel-mask-checkbox-checked", checked);
      if (checked && !element.querySelector(".channel-mask-checkbox-icon")) {
        element.innerHTML = '<uni-view class="channel-mask-checkbox-icon fp-icon-check"></uni-view>';
      } else if (!checked) {
        element.innerHTML = "";
      }
    }
  }
  el.colorChannel?.addEventListener("click", () => {
    channelRgb = !channelRgb;
    syncChannelMask();
  });
  el.alphaChannel?.addEventListener("click", () => {
    channelAlpha = !channelAlpha;
    syncChannelMask();
  });
  syncChannelMask();

  // ---------- 放大镜 ----------

  const loupe = overlay.querySelector(".loupe-magnifier");
  const loupeCanvas = overlay.querySelector(".loupe-canvas");
  const loupeSwatch = overlay.querySelector(".loupe-color-swatch");
  const loupeChannels = [...overlay.querySelectorAll(".loupe-ch span")];
  let loupeFrame = null;
  let loupePointer = null;
  const loupeMenu = mountLoupeMenu(overlay, hideLoupe);
  bindKeyboardButton(overlay.querySelector(".editor-loupe-btn"));
  bindKeyboardButton(overlay.querySelector(".editor-loupe-dropdown-arrow"));

  function hideLoupe() {
    if (loupeFrame !== null) cancelAnimationFrame(loupeFrame);
    loupeFrame = null;
    loupePointer = null;
    if (loupe) loupe.style.display = "none";
  }

  /** 鼠标在画布上移动时，把光标附近像素放大到浮窗并读数 RGBA */
  function updateLoupe(event) {
    const settings = loupeMenu.state;
    if (panMode) return hideLoupe();
    if (!settings.enabled || !loupe || !loupeCanvas) return;
    const point = clientToCanvas(event);
    if (!point) {
      hideLoupe();
      return;
    }
    const surface = sampledPreview.surface ?? canvas;
    const layers = archiveLayers.length
      ? Array.from(canvas.parentElement.children)
        .filter((layer) => layer === canvas || archiveLayers.includes(layer))
        .map((layer) => layer === canvas ? surface : layer)
      : [surface];
    const brush = tool === "brush" || tool === "eraser" ? { size: brushSize, eraser: tool === "eraser" } : null;
    const [r, g, b, a] = drawLoupe(loupeCanvas, layers, point, settings.zoom * zoom, brush, settings.grid);
    loupe.style.display = "block";
    placeLoupe(loupe, event, brush ? brushSize * zoom / 2 : 0, settings.offset);
    if (loupeChannels[0]) loupeChannels[0].textContent = `R:${r}`;
    if (loupeChannels[1]) loupeChannels[1].textContent = `G:${g}`;
    if (loupeChannels[2]) loupeChannels[2].textContent = `B:${b}`;
    if (loupeChannels[3]) loupeChannels[3].textContent = `A:${a}`;
    if (loupeSwatch) loupeSwatch.style.backgroundColor = `rgba(${r},${g},${b},${(a / 255).toFixed(2)})`;
  }

  function queueLoupe(event) {
    if (panMode || !loupeMenu.state.enabled) return;
    loupePointer = { clientX: event.clientX, clientY: event.clientY };
    if (loupeFrame !== null) return;
    loupeFrame = requestAnimationFrame(() => {
      loupeFrame = null;
      const pointer = loupePointer;
      loupePointer = null;
      if (pointer && overlay.isConnected) updateLoupe(pointer);
    });
  }
  canvas.addEventListener("pointermove", queueLoupe);
  canvas.addEventListener("pointerleave", hideLoupe);
  canvas.addEventListener("pointercancel", hideLoupe);
  // ---------- 缩放 / 平移 ----------

  const releasePan = bindEditorPan(el.container, {
    canStartSpace: () => !archiveBusy && !editor.isDrawing() && !pointerStart && !marqueeStart && !shapeDrag,
    onMode(mode) {
      panMode = mode;
      el.container.classList.toggle("fp-pan-cursor", !!mode);
      if (mode) {
        hideBrushCursor();
        hideLoupe();
      }
      syncBrushCursor();
    },
  });

  bindCanvasBackground(overlay, el.container);

  // ---------- 工具栏按钮 ----------

  const TOOL_BY_KEYWORD = [
    ["选区", "selection"],
    ["画笔", "brush"],
    ["橡皮擦", "eraser"],
    ["填充", "fill"],
    ["矩形", "rect"],
    ["椭圆", "ellipse"],
  ];
  for (const button of el.toolButtons) {
    const text = button.textContent.trim();
    if (text.includes("柔化")) {
      const definition = ADJUSTMENTS.find(({ id }) => id === "soften");
      button.setAttribute("role", "button");
      button.tabIndex = 0;
      button.addEventListener("click", () => previewAdjustment(definition, button));
      button.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        if (!event.repeat) previewAdjustment(definition, button);
      });
      continue;
    }
    const entry = TOOL_BY_KEYWORD.find(([keyword]) => text.includes(keyword));
    if (!entry) continue;
    bindKeyboardButton(button);
    button.addEventListener("click", () => {
      if (entry[1] === "fill") {
        transparentFill = false;
        overlay.querySelectorAll(".tool-btn-split-sub").forEach((sub) => sub.classList.remove("tool-btn-split-sub-active"));
      }
      setActiveTool(entry[1]);
      // A compact overlay would cover the initial selection area; open it only via its own button.
      if (entry[1] === "selection" && !compactSelectionTools.matches) openSelectionPanel(button);
    });
  }

  // Allow a short transit across the gap between the trigger and the floating menu.
  function scheduleMenuDismiss(event, anchor) {
    const menu = activePanel;
    if (event.pointerType !== "mouse" || !menu?.hovered || menu.anchor !== anchor) return;
    clearTimeout(menu.dismiss);
    menu.dismiss = setTimeout(() => {
      if (activePanel === menu && !menu.panel.contains(document.activeElement)) closePanel();
    }, 180);
  }

  for (const [anchor, open] of [[el.adjustTrigger, openAdjustPanel], [el.toolsTrigger, openToolsPanel]]) {
    anchor.setAttribute("role", "button");
    anchor.setAttribute("aria-expanded", "false");
    anchor.tabIndex = 0;
    anchor.addEventListener("pointerenter", (event) => {
      if (event.pointerType !== "mouse" || event.buttons || overlay.querySelector("dialog[open]") ||
          overlay.classList.contains("editor-sample-preview")) return;
      if (activePanel?.anchor === anchor) {
        clearTimeout(activePanel.dismiss);
        return;
      }
      open(anchor);
      activePanel.hovered = true;
    });
    anchor.addEventListener("pointerleave", (event) => scheduleMenuDismiss(event, anchor));
    anchor.addEventListener("click", () => {
      if (activePanel?.anchor === anchor && !activePanel.hovered) return closePanel();
      if (activePanel?.anchor !== anchor) open(anchor);
      activePanel.hovered = false;
      clearTimeout(activePanel.dismiss);
    });
    anchor.addEventListener("keydown", (event) => {
      if (!["Enter", " ", "ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      if (event.repeat) return;
      open(anchor);
      activePanel.panel.querySelector("button:enabled, input:enabled, select:enabled")?.focus();
    });
  }
  bindKeyboardButton(el.layerTrigger);
  el.layerTrigger?.addEventListener("click", () => openLayerPanel(el.layerTrigger));

  // 取色只读取可见图层，不包含棋盘格、光标或选区轮廓。
  function sampleBrushPixel(x, y) {
    if (!archiveLayers.length) return context.getImageData(x, y, 1, 1).data;
    const pixel = document.createElement("canvas");
    pixel.width = pixel.height = 1;
    const composite = pixel.getContext("2d");
    for (const layer of canvas.parentElement.children) {
      if (layer === canvas || archiveLayers.includes(layer)) {
        composite.drawImage(layer, x, y, 1, 1, 0, 0, 1, 1);
      }
    }
    return composite.getImageData(0, 0, 1, 1).data;
  }

  function toggleEyedropper() {
    if (editor.isDrawing() || pointerStart || shapeDrag) return;
    setActiveTool(tool === "eyedropper" ? toolBeforePicking : "eyedropper");
  }
  bindKeyboardButton(el.eyedropper);
  el.eyedropper.setAttribute("aria-label", "取色");
  el.eyedropper.setAttribute("aria-keyshortcuts", "I");
  el.eyedropper.addEventListener("click", toggleEyedropper);

  // 在捕获阶段消费取色手势，防止恢复原工具后同一次按下又触发绘制。
  canvas.addEventListener("pointerdown", (event) => {
    if (tool !== "eyedropper" || !event.isPrimary || event.button !== 0) return;
    const point = clientToCanvas(event);
    if (!point) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const x = Math.min(canvas.width - 1, Math.floor(point.x));
    const y = Math.min(canvas.height - 1, Math.floor(point.y));
    const [r, g, b, a] = sampleBrushPixel(x, y);
    brushColor = "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
    brushOpacity = a / 255;
    syncBrushInputs();
    applyBrush();
    setActiveTool(toolBeforePicking);
  }, true);

  // 笔刷参数
  function applyBrush() {
    sampledPreview.update();
    editor.setBrush({ color: brushColor, size: brushSize, opacity: brushOpacity, hardness: brushHardness / 100 });
    syncBrushCursor();
    // 预览和色值输入共用 RGBA，避免透明像素被显示成不透明黑色。
    const alphaHex = Math.round(brushOpacity * 255).toString(16).padStart(2, "0");
    const rgba = toHex(brushColor) + alphaHex;
    if (el.colorBox) el.colorBox.style.backgroundColor = rgba;
    if (el.colorHex) el.colorHex.value = rgba.toUpperCase();
  }

  /** 首次打开时把默认笔刷参数回填到面板，避免输入框留空 */
  function syncBrushInputs() {
    if (el.brushSize) el.brushSize.value = String(brushSize);
    if (el.brushHardness) el.brushHardness.value = String(brushHardness);
    if (el.alphaInput) el.alphaInput.value = String(Math.round(brushOpacity * 255));
  }
  const drawMode = overlay.querySelector('select[aria-label="绘制模式"]');
  const angleSnap = overlay.querySelector('select[aria-label="角度吸附"]');
  const brushPanel = el.brushSize.closest(".np-params-panel");
  const brushPanelTitle = brushPanel.querySelector(".np-title span");
  const brushHeader = brushPanel.querySelector(".np-header");
  bindKeyboardButton(brushHeader);
  brushHeader.setAttribute("aria-expanded", "true");
  brushHeader.addEventListener("click", () => {
    const collapsed = brushPanel.classList.toggle("np-collapsed");
    brushHeader.setAttribute("aria-expanded", String(!collapsed));
    const arrow = brushHeader.querySelector(".np-collapse-icon");
    arrow.classList.toggle("fp-icon-triangle-right", collapsed);
    arrow.classList.toggle("fp-icon-triangle-down", !collapsed);
  });
  const restoreTarget = document.createElement("select");
  restoreTarget.className = "ppp-input";
  restoreTarget.setAttribute("aria-label", "还原目标");
  restoreTarget.append(new Option("本次编辑", "saved"), new Option("原始帧", "original"));
  const restoreRow = row("还原目标:", restoreTarget);
  restoreRow.classList.add("editor-eraser-target");
  drawMode.closest(".ppp-row").before(restoreRow);
  restoreTarget.addEventListener("change", async () => {
    if (!await withArchiveChange(refreshEraserSource)) {
      restoreTarget.value = "saved";
      originalLayer = null;
    }
  });

  function syncStrokeGeometry() {
    angleSnap.disabled = drawMode.value !== "line";
    angleSnap.closest(".ppp-row").classList.toggle("ppp-row-disabled", angleSnap.disabled);
    editor.setStrokeGeometry({ mode: drawMode.value, snapDegrees: Number(angleSnap.value) });
  }
  drawMode.addEventListener("change", syncStrokeGeometry);
  angleSnap.addEventListener("change", syncStrokeGeometry);
  el.brushSize?.addEventListener("input", () => {
    brushSize = Math.max(1, Math.min(100, Number(el.brushSize.value) || brushSize));
    applyBrush();
  });
  el.brushHardness?.addEventListener("input", () => {
    brushHardness = Math.max(0, Math.min(100, Number(el.brushHardness.value) || 0));
    applyBrush();
  });
  el.colorHex?.addEventListener("change", () => {
    const value = el.colorHex.value.trim().replace(/^#/, "");
    // 支持 #RRGGBB 与 #RRGGBBAA 两种写法
    if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value)) {
      applyBrush();
      return;
    }
    brushColor = `#${value.slice(0, 6).toLowerCase()}`;
    if (value.length === 8) brushOpacity = parseInt(value.slice(6), 16) / 255;
    applyBrush();
  });
  el.colorBox?.addEventListener("click", () => el.colorHex?.focus());
  // 色板历史：把当前笔刷色存成色块，点色块即可切回
  overlay.querySelector(".brush-color-his-save-btn")?.addEventListener("click", () => {
    const group = overlay.querySelector(".brush-color-his-group");
    const saveButton = group?.querySelector(".brush-color-his-save-btn");
    if (!group || !saveButton) return;
    const swatch = document.createElement("uni-view");
    swatch.className = "brush-color-his-swatch";
    // Keep the original hex value; CSS serializes backgroundColor as rgb().
    const savedColor = brushColor;
    swatch.setAttribute(
      "style",
      `width:18px;height:18px;border-radius:4px;margin:0 4px;cursor:pointer;border:1px solid rgba(0,0,0,.15);background-color:${savedColor};`,
    );
    swatch.addEventListener("click", () => {
      brushColor = savedColor;
      applyBrush();
    });
    group.insertBefore(swatch, saveButton);
  });
  el.alphaInput?.addEventListener("input", () => {
    brushOpacity = Math.max(0, Math.min(255, Number(el.alphaInput.value) || 0)) / 255;
    applyBrush();
  });
  // 「设为完全透明」按钮：透明度归零，配合画笔/填充擦成透明
  overlay.querySelector(".btn-alpha-toggle")?.addEventListener("click", () => {
    brushOpacity = 0;
    if (el.alphaInput) el.alphaInput.value = "0";
    applyBrush();
  });
  applyBrush();

  const helpButton = overlay.querySelector(".editor-help-btn");
  bindKeyboardButton(helpButton);
  helpButton.setAttribute("aria-label", "快捷键");
  helpButton.addEventListener("click", () => {
    closePanel();
    showEditorShortcuts(overlay, helpButton);
  });

  // 撤销 / 重做 / 还原 / 保存
  function changeHistory(direction) {
    if (archiveBusy || editor.isDrawing() || pointerStart || shapeDrag) return;
    finishMarquee();
    const previous = selectionHistory.step(direction);
    if (previous) {
      placements.clear();
      selection.unpack(previous.bits);
      selectionRecipe = previous.recipe;
      selectionRect = lassoPoints = polygonHover = null;
      drawSelectionOutline();
      syncHistoryButtons();
      return;
    }
    if (editor[direction]()) {
      placements.sync(editor.getPendingOperations());
      drawSelectionOutline();
      return;
    }
    if (editor.getPendingOperations().length) return;
    const current = frame();
    const archive = editableArchive(current);
    if (!archive) return;
    void withArchiveChange(async () => {
      const isCurrent = () => overlay.isConnected && current === frame();
      const changed = direction === "redo"
        ? await redoArchiveEdit(current, archive, isCurrent, frames)
        : await undoArchiveEdit(current, archive, isCurrent) ||
          await undoArchiveBatch(current, frames, isCurrent, retainedFrames) ||
          await undoArchivedStructure(current, frames, isCurrent);
      if (!changed) return;
      await loadEditorLayer();
      renderLayerPanel();
    });
  }
  el.undo.addEventListener("click", () => changeHistory("undo"));
  el.redo.addEventListener("click", () => changeHistory("redo"));
  el.restore.addEventListener("click", async () => {
    if (!await withArchiveChange(() => loadEditorLayer(activeArchiveLayerId ?? undefined))) return;
    selection.setRect(0, 0, 0, 0);
    selectionRecipe = [];
    selectionRect = null;
    drawSelectionOutline();
  });
  el.save.addEventListener("click", () => commit());
  el.batch?.setAttribute("role", "button");
  el.batch?.setAttribute("aria-label", "批量应用");
  el.batch?.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    if (!event.repeat && event.currentTarget.getAttribute("aria-disabled") !== "true") {
      event.currentTarget.click();
    }
  });
  el.batch?.addEventListener("click", () => void applyBatch());
  batchUndo.addEventListener("click", () => void retractBatch());

  // 帧切换与关闭
  el.prev.addEventListener("click", () => requestLeave(frameIndex - 1));
  el.next.addEventListener("click", () => requestLeave(frameIndex + 1));
  el.close.addEventListener("click", () => requestLeave());
  el.cancel.addEventListener("click", () => requestLeave());
  el.saveClose.addEventListener("click", async () => {
    if (await commit()) close();
  });

  // 关闭面板：点面板外区域
  function closeOutsidePanel(event) {
    if (!activePanel) return;
    if (activePanel.panel.contains(event.target) || activePanel.anchor?.contains(event.target) ||
        event.target.closest(".tool-btn-dropdown, .layer-panel-trigger")) return;
    closePanel();
  }
  document.addEventListener("pointerdown", closeOutsidePanel);

  function changeSelection(action) {
    finishMarquee();
    if (action !== "deselect" || !selection.isEmpty()) rememberSelection();
    placements.clear();
    if (action === "invertSelection") {
      selection.invert();
      if (selectionRecipe.length) selectionRecipe = [...selectionRecipe, { invert: true }];
    } else {
      selectionRecipe = [];
      if (action === "selectAll") selection.setRect(0, 0, canvas.width, canvas.height);
      else selection.clear();
    }
    selectionRect = null;
    lassoPoints = null;
    drawSelectionOutline();
  }

  function cycleToolMode(direction) {
    function adjacent(options, value) {
      return options[(options.indexOf(value) + direction + options.length) % options.length];
    }
    if (tool === "selection") {
      switchSelectionMode(adjacent(selectionModes.map(([id]) => id), selectionTool));
    } else if (tool === "eraser") {
      restoreTarget.value = adjacent(["saved", "original"], restoreTarget.value);
      restoreTarget.dispatchEvent(new Event("change"));
    } else {
      setFillBlendMode(adjacent(Object.values(BLEND_BY_LABEL), fillBlendMode));
    }
  }

  function activateShortcut(action) {
    const selectionTools = { rectSelection: "rect", wand: "wand", lasso: "lasso", polygon: "polygon" };
    if (selectionTools[action]) {
      selectionTool = selectionTools[action];
      setActiveTool("selection");
      return;
    }
    const adjustment = ADJUSTMENTS.find(({ id }) => id === action);
    if (adjustment) {
      if (action === "invert") applySelectedAdjustment(action, adjustment.label);
      else previewAdjustment(adjustment, el.adjustTrigger);
      return;
    }
    switch (action) {
      case "cycleForward": case "cycleBackward": cycleToolMode(action === "cycleForward" ? 1 : -1); break;
      case "brush": case "eraser": setActiveTool(action); break;
      case "eyedropper": toggleEyedropper(); break;
      case "fill": case "clearFill": {
        transparentFill = action === "clearFill";
        for (const sub of overlay.querySelectorAll(".tool-btn-split-sub")) {
          sub.classList.toggle("tool-btn-split-sub-active", transparentFill);
        }
        setActiveTool("fill");
        break;
      }
      case "selectAll": case "deselect": case "invertSelection": changeSelection(action); break;
      case "moveMarquee": toggleMarquee(); break;
      case "toggleOutline": el.overlayCanvas.hidden = !el.overlayCanvas.hidden; break;
      case "transform": openSelectionTransform("transform"); break;
      case "copyLayer": case "cutLayer": splitToLayer(action === "cutLayer"); break;
      case "newLayer": void changeArchivedLayer({ type: "add" }); break;
      case "help": helpButton.click(); break;
      case "save": void commit(); break;
      case "undo": case "redo": changeHistory(action); break;
      case "previous": case "next": void requestLeave(frameIndex + (action === "previous" ? -1 : 1)); break;
      case "fit": case "actual": case "zoomIn": case "zoomOut": zoomControls.shortcut(action); break;
      case "smaller": case "larger": case "softer": case "harder":
        if (tool !== "brush" && tool !== "eraser") return;
        if (action === "smaller" || action === "larger") {
          brushSize = Math.max(1, Math.min(100, brushSize + (action === "larger" ? 2 : -2)));
        } else {
          brushHardness = Math.max(0, Math.min(100, brushHardness + (action === "harder" ? 10 : -10)));
        }
        syncBrushInputs();
        applyBrush();
        break;
    }
  }

  let shiftPending = false;
  function toggleDrawingMode() {
    drawMode.value = drawMode.value === "line" ? "free" : "line";
    syncStrokeGeometry();
  }

  // A bare Shift toggles the brush. A chord such as Shift+G must not also change drawing mode.
  function onKeyUp(event) {
    if (event.key !== "Shift" || !shiftPending) return;
    shiftPending = false;
    if (!archiveBusy && !event.target.closest?.("dialog[open]") && !document.querySelector("dialog:modal")) {
      toggleDrawingMode();
    }
  }

  function onKeyDown(event) {
    if (event.key !== "Shift") shiftPending = false;
    if (archiveBusy) return;
    // Native dialogs can temporarily leave keyboard focus on body, e.g. after a control is removed.
    if (event.target.closest?.("dialog[open]") || document.querySelector("dialog:modal")) {
      if (event.target.closest?.("dialog.editor-object-preview")) {
        const action = shortcutFor(event);
        if (["zoomIn", "zoomOut", "fit", "actual"].includes(action)) {
          event.preventDefault();
          zoomControls.shortcut(action);
        }
      }
      return;
    }
    if (loupeMenu.handleKey(event) || sampledPreview.handleKey(event)) return;
    if (pointerStart?.transform) {
      if (event.key === "Escape") {
        event.preventDefault();
        cancelSelection({ pointerId: pointerStart.id });
      }
      return;
    }
    if (marquee && !event.target.closest?.("input, textarea, select, [contenteditable=true]")) {
      if (event.key === "Escape" || marquee.nudge(event)) {
        event.preventDefault();
        if (event.key === "Escape") finishMarquee();
        return;
      }
    }
    if ((tool === "brush" || tool === "eraser") && (event.key === "Shift" || event.code === "Backquote")) {
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      if (!editor.isDrawing() && event.target.closest?.("input, textarea, select, [contenteditable=true]")) return;
      if (event.key === "Shift") {
        if (editor.isDrawing()) toggleDrawingMode();
        else shiftPending = true;
        return;
      } else {
        angleSnap.selectedIndex = (angleSnap.selectedIndex + 1) % angleSnap.options.length;
      }
      event.preventDefault();
      syncStrokeGeometry();
      return;
    }
    if (tool === "selection" && selectionTool === "polygon" &&
        !event.target.closest?.("input, textarea, select, [contenteditable=true]")) {
      if (event.key === "Escape" && selectionCards.vertices.closeChooser()) {
        event.preventDefault();
        return;
      }
      if (event.code === "Backquote" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        if (!event.repeat) selectionCards.vertices.cycle();
        return;
      }
      if (lassoPoints?.length && !pointerStart && ["Escape", "Enter", "Backspace"].includes(event.key)) {
        if (event.key === "Enter" && event.target.closest?.("button, summary")) return;
        event.preventDefault();
        if (event.key === "Enter") closePolygon();
        else if (event.key === "Escape") cancelPolygon();
        else undoVertex();
        return;
      }
    }
    if (event.key === "Escape") {
      event.preventDefault();
      if (event.repeat) return;
      if (tool === "eyedropper") {
        setActiveTool(toolBeforePicking);
      } else if (activePanel) {
        const { anchor } = activePanel;
        closePanel();
        anchor?.focus();
      } else if (!event.target.closest?.("input, textarea, select, [contenteditable=true]")) {
        if (!selection.isEmpty() || placements.size) changeSelection("deselect");
        else void requestLeave();
      }
      return;
    }
    // Keep native keyboard traversal inside fields, buttons and menus.
    if (event.key === "Tab" && (activePanel ||
        event.target.closest?.("button, [role=button], summary, a[href]") ||
        !["selection", "brush", "eraser", "rect", "ellipse"].includes(tool))) return;
    const action = shortcutFor(event);
    if (!action) return;
    event.preventDefault();
    if (editor.isDrawing() || pointerStart || shapeDrag) return;
    if (event.repeat && !["smaller", "larger", "softer", "harder", "zoomIn", "zoomOut"].includes(action)) return;
    closePanel();
    if (["zoomIn", "zoomOut", "fit", "actual", "eyedropper", "toggleOutline"].includes(action)) activateShortcut(action);
    else sampledPreview.confirmBefore(() => activateShortcut(action));
  }
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);

  const workspace = mountEditorWorkspace(overlay, el, requestLeave);
  // Recalculate fit after resizing the inspector, without disturbing manual zoom or pans.
  const resize = new ResizeObserver(() => zoomControls.updateFit(fitZoom()));
  await withArchiveChange(() => loadEditorLayer());
  setActiveTool(tool);
  syncBrushInputs();
  syncLayerSummary();
  syncHistoryButtons();
  syncFrameTitle();
  el.prev.classList.toggle("frame-nav-hidden", frameIndex === 0);
  el.next.classList.toggle("frame-nav-hidden", frameIndex >= frames.length - 1);
  el.save.classList.add("btn-save-disabled");
  el.save.querySelector(".btn-save-text")?.classList.add("btn-save-text-disabled");
  requestAnimationFrame(() => {
    if (!overlay.isConnected) return;
    zoomControls.setFrameFit(fitZoom());
    resize.observe(el.container);
    editor.attach();
  });

  return { close, commit };
}
