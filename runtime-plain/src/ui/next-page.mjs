import { syncWorkbenchNav, workbenchCards, workbenchHeading } from "./workbench-layout.mjs";
import { bindStepDisclosure } from "./completed-steps.mjs";
import { formatFileSize, runExport } from "../core/exporters.mjs";
import { buildExportOptions, COMPRESSION_LEVELS, RESOLUTIONS, parseResolutionLabel, resolutionChanged, scaleFrames } from "../core/export-options.mjs";
import { openProjectFile, saveProjectFile } from "../core/project.mjs";
import { selectProjectDestination } from "../core/project-destination.mjs";
import { rememberRecentProject } from "../core/recent-projects.mjs";
import { mountRecentProjectsMenu } from "./recent-projects-menu.mjs";
import { buildSvgControls } from "./svg-vector-settings.mjs";
import { createCompareSession, mountExportCompare } from "./export-compare.mjs";
import { createAtlasPreview } from "./atlas-export-preview.mjs";
import { recommendAtlasPageSize } from "../../../runtime/runtime/atlas-layout.js";
import { atlasExportOptions, buildAtlasSettings } from "./atlas-settings.mjs";
import { createGifPreview } from "./gif-preview.mjs";
import { exportPreviewTiming, previewSlider, renderExportPreview, timestampedExportName } from "./export-preview.mjs";
import { attachCustomExportDimensions, customExportGeometry, resizeCustomExportFrames, mp4BackgroundControl, mp4Geometry, mp4Resolutions } from "./export-geometry.mjs";
import { generateProjectId } from "../../../runtime/runtime/project-manifest.mjs";
import { chooseVideoOptions } from "./video-range-dialog.mjs";
import { mountFrameEditor } from "./editor-overlay.mjs";
import { centerOffset, classifyMediaFiles, FILE_PICKER_ACCEPT, isVideoFile, isZipFile, ROUTE_IMAGE, ROUTE_PROJECT, ROUTE_VIDEO, ROUTE_ZIP } from "../../../runtime/runtime/media-intake.mjs";
import { refitFrameCanvases } from "../../../runtime/runtime/canvas-refit.mjs";
import { detectCanvasCornerFill } from "../../../runtime/runtime/canvas-corner-fill.mjs";
import { canvasToBlob, drawResizedImage, releaseCanvas } from "../../../runtime/runtime/canvas-resize.mjs";
import { replayProjectFrame } from "../../../runtime/runtime/editor-project-replay.mjs";
import { createFrame } from "../utils/state.mjs";
import { archiveOptions, editableArchive, restoreArchiveEdit } from "../utils/project-edit.mjs";
import { changeFrameLayerHistory, convertFramesToLayers, frameLayerHistory } from "../utils/frames-to-layers.mjs";
import {
  compositeGlobalLayers,
  hasGlobalLayerContent,
} from "../utils/global-layer-composite.mjs";
import { confirmOrganizerDeletion } from "./organizer-delete.mjs";
import { organizerThumbnails } from "./organizer-thumbnails.mjs";
import { openLoopFinder, organizerDuration } from "./organizer-loop.mjs";
import { findDuplicateFrames, findJumpFrames } from "../../../runtime/runtime/organizer-frame-analysis.mjs";
import {
  activateFrameHighlight, clearHighlightedFrames, filterSelectedFrames, orderWorksetFrames,
  pickFramesToRemove, resolveWorksetToggleAction,
} from "../../../runtime/runtime/organizer-workset.mjs";
import { attachAtlasPreview } from "./atlas-preview.mjs";
import { sliceAtlasGrid } from "../../../runtime/runtime/atlas-grid-intake.mjs";
import { animationSettings, buildAnimationControls } from "./animation-settings.mjs";
import { scrubExportNumber } from "./export-number.mjs";
import { bindOrganizerDrag } from "./organizer-drag.mjs";
import { bindNumberScrub } from "./number-scrub.mjs";
import { loadWorkspaceMedia } from "../../../runtime/runtime/workspace-media-intake.mjs";
import { renderFrameFileNameTemplate } from "../../../runtime/assets/local-frame-name-template.js";

import { loadTemplate } from "./workspace-templates.mjs";



/** 保存新增帧的底图，再按现有工程图层生成用于预览和导出的画面。 */
async function prepareArchiveRaster(canvas, context) {
  const originalBlob = await canvasToBlob(canvas);
  if (!originalBlob) throw new Error("无法保存导入帧的原始画面");
  const archive = restoreArchiveEdit({ operations: [], sessionBoundarySeqs: [] }, canvas, context);
  await replayProjectFrame(canvas, archive.operations, archiveOptions(archive));
  return { ...archive, originalBlob };
}

function escapeHtml(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

/** 两帧像素差异比例（抽样，0 表示完全一致），供导出页对比预览使用 */
function frameDiffRatio(a, b) {
  if (!a || !b || a.width !== b.width || a.height !== b.height) return 1;
  const dataA = a.getContext("2d").getImageData(0, 0, a.width, a.height).data;
  const dataB = b.getContext("2d").getImageData(0, 0, b.width, b.height).data;
  const total = a.width * a.height;
  const stride = Math.max(1, Math.floor(total / 40000));
  let different = 0;
  let sampled = 0;
  for (let pixel = 0; pixel < total; pixel += stride) {
    const offset = pixel * 4;
    sampled += 1;
    if (
      Math.abs(dataA[offset] - dataB[offset]) > 2 ||
      Math.abs(dataA[offset + 1] - dataB[offset + 1]) > 2 ||
      Math.abs(dataA[offset + 2] - dataB[offset + 2]) > 2 ||
      Math.abs(dataA[offset + 3] - dataB[offset + 3]) > 2
    ) {
      different += 1;
    }
  }
  return sampled ? different / sampled : 0;
}

const workspaceHeading = workbenchHeading();
const workspaceCompactHeading = workbenchHeading(true);

function fill(template, values) {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => {
    if (key === "workspaceHeading") return workspaceHeading;
    if (key === "workspaceCompactHeading") return workspaceCompactHeading;
    return key in values ? String(values[key]) : "";
  });
}

/** 同一个占位符出现多次时，按数组依次填入（缩略图这类按帧重复的位置） */
function fillList(template, key, list) {
  let index = 0;
  return template.replace(new RegExp(`\\{\\{${key}\\}\\}`, "g"), () =>
    String(list[index++ % list.length] ?? ""),
  );
}

/** 相似度阈值：100 表示只把完全相同的帧视为重复 */
let similarityThreshold = 100;

/** Source labels are independent of the current grid position or workset order. */
function organizerLabel(frame) {
  if (frame.organizerBlank || frame.organizerUnnumbered) return "";
  const index = frame.originalIndex >= 0 ? frame.originalIndex : frame.workspaceOrder;
  const source = String(index + 1).padStart(3, "0");
  return frame.copyIndex ? `#${source}-${frame.copyIndex}` : `#${source}`;
}

/** 复制一帧为新的画布对象 */
function cloneFrame(frame, suffix) {
  const canvas = document.createElement("canvas");
  canvas.width = frame.canvas.width;
  canvas.height = frame.canvas.height;
  canvas.getContext("2d").drawImage(frame.canvas, 0, 0);
  const name = `${frame.fileName.replace(/\.(png|webp|jpe?g)$/i, "")}${suffix}.png`;
  const copy = {
    ...createFrame({ ...frame, canvas, name, width: canvas.width, height: canvas.height }),
    fileName: name,
    highlighted: true,
    tagColor: frame.tagColor ?? null,
  };
  const archive = editableArchive(frame);
  if (archive) {
    // Copy the edit state while sharing the original resource and the workspace's layer registry.
    copy.archiveEdit = {
      ...archive,
      canvas,
      sourceFrameUid: archive.sourceFrameUid ?? frame.uid,
      undoSeqs: archive.undoSeqs.slice(),
      redoEntries: [],
    };
  }
  return copy;
}

function mountOrganizerShelf(root, worksetButton, frameButtons, signal, onFilter) {
  const split = root.querySelector(".organize-split");
  const section = split.querySelector(".thumbnail-section");
  const header = section.querySelector(".thumbnail-header");
  const filters = document.createElement("div");
  filters.className = "organizer-shelf-filters";
  filters.setAttribute("role", "group");
  filters.setAttribute("aria-label", "帧序列筛选");
  const choices = [["all", "全部"], ["included", "工作集"], ["excluded", "未入集"]];
  for (const [id, label] of choices) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.shelfFilter = id;
    button.textContent = label;
    button.addEventListener("click", () => onFilter(id), { signal });
    filters.append(button);
  }
  const right = header.querySelector(".thumbnail-header-right");
  const tag = right.querySelector(".frame-tag-wrapper");
  right.append(filters);

  const tools = split.querySelector(".organizer-tools-fold");
  const toolsBody = tools.querySelector(".toolbar-row-actions");
  const moreSummary = tools.querySelector("summary");
  moreSummary.textContent = "更多";
  const sorting = document.createElement("details");
  sorting.className = "organizer-fold organizer-sort-fold";
  const sortSummary = document.createElement("summary");
  sortSummary.className = "section-label";
  sortSummary.setAttribute("role", "button");
  sortSummary.textContent = "排序";
  sorting.append(sortSummary, toolsBody.querySelector(".toolbar-order"));

  const shelf = document.createElement("div");
  shelf.className = "organizer-action-shelf";
  const count = document.createElement("span");
  count.className = "organizer-highlight-count";
  count.setAttribute("aria-live", "polite");
  const actions = document.createElement("div");
  actions.className = "organizer-shelf-actions";
  const [copy, remove, undo] = frameButtons;
  undo.dataset.shelfUndo = "";
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "organizer-frame-actions-trigger";
  trigger.textContent = "帧操作";
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-controls", "organizer-frame-actions-panel");
  trigger.hidden = true;
  const panel = document.createElement("div");
  panel.id = "organizer-frame-actions-panel";
  panel.className = "organizer-frame-actions-panel";
  panel.setAttribute("role", "group");
  panel.setAttribute("aria-label", "帧操作菜单");
  panel.setAttribute("popover", "manual");
  panel.hidden = true;
  const title = document.createElement("strong");
  panel.append(title, copy, remove);
  root.append(panel);
  actions.append(worksetButton, trigger, undo, tag, sorting, tools);
  shelf.append(count, actions);
  header.after(shelf);

  const smartFold = split.querySelector(".organizer-search-fold");
  const smart = document.createElement("section");
  smart.className = "organizer-search-panel";
  const heading = document.createElement("h3");
  heading.className = "section-label";
  heading.append(...smartFold.querySelector("summary").childNodes);
  smart.append(heading, smartFold.querySelector(".toolbar-row-generators"));
  smartFold.replaceWith(smart);

  const menus = [sorting, tools];
  for (const menu of menus) {
    menu.querySelector("summary").addEventListener("click", () => {
      for (const other of menus) if (other !== menu) other.open = false;
    }, { signal });
    menu.addEventListener("click", (event) => {
      const button = event.target.closest("button");
      if (button && !button.disabled && button.getAttribute("aria-disabled") !== "true") menu.open = false;
    }, { signal });
  }
  let returnFocus = null;
  let anchorPosition = null;
  function closePanel(restoreFocus = false) {
    if (panel.hidden) return false;
    if (typeof panel.hidePopover === "function" && panel.matches(":popover-open")) panel.hidePopover();
    panel.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    if (restoreFocus && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    returnFocus = null;
    anchorPosition = null;
    return true;
  }
  function openPanel(x, y, opener) {
    if (trigger.hidden) return;
    for (const menu of menus) menu.open = false;
    if (!panel.hidden) closePanel();
    returnFocus = opener;
    panel.hidden = false;
    if (typeof panel.showPopover === "function") panel.showPopover();
    const { width, height } = panel.getBoundingClientRect();
    panel.style.left = `${Math.max(6, Math.min(x, window.innerWidth - width - 6))}px`;
    panel.style.top = `${Math.max(6, Math.min(y, window.innerHeight - height - 6))}px`;
    trigger.setAttribute("aria-expanded", "true");
    panel.querySelector('button:not(:disabled):not([aria-disabled="true"])')?.focus({ preventScroll: true });
    anchorPosition = opener.getBoundingClientRect();
  }
  trigger.addEventListener("click", () => {
    if (closePanel(true)) return;
    const box = trigger.getBoundingClientRect();
    openPanel(box.left, box.bottom + 4, trigger);
  }, { signal });
  panel.addEventListener("click", (event) => {
    if (event.target.closest('button:not(:disabled):not([aria-disabled="true"])')) closePanel();
  }, { signal });
  panel.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closePanel(true);
    }
  }, { signal });
  document.addEventListener("pointerdown", (event) => {
    for (const menu of menus) if (menu.open && !menu.contains(event.target)) menu.open = false;
    if (!panel.contains(event.target) && !trigger.contains(event.target)) closePanel();
  }, { signal });
  window.addEventListener("resize", () => closePanel(), { signal });
  window.addEventListener("scroll", () => {
    if (panel.hidden) return;
    const current = returnFocus?.getBoundingClientRect();
    // Focusing an offscreen tile scrolls it into view synchronously, but the
    // scroll event can arrive after the keyboard shortcut has opened this menu.
    if (current && returnFocus.isConnected && anchorPosition &&
        current.left === anchorPosition.left && current.top === anchorPosition.top) return;
    closePanel();
  }, { signal, capture: true });

  return {
    openPanel,
    closeMenu() {
      if (closePanel(true)) return true;
      const menu = menus.find((item) => item.open);
      if (!menu) return false;
      menu.open = false;
      menu.querySelector("summary").focus();
      return true;
    },
    sync(filter, all, enrolled, selected) {
      split.dataset.shelfFilter = filter;
      const text = `已选 ${selected} 帧`;
      if (count.textContent !== text) count.textContent = text;
      trigger.hidden = selected === 0;
      title.textContent = text;
      if (!selected) closePanel();
      const totals = { all, included: enrolled, excluded: all - enrolled };
      for (const [id, label] of choices) {
        const button = filters.querySelector(`[data-shelf-filter="${id}"]`);
        button.textContent = `${label} ${totals[id]}`;
        button.setAttribute("aria-pressed", String(filter === id));
      }
      const hint = header.querySelector(".organizer-frames-hint");
      hint.textContent = filter === "all" ? "点选或拖动缩略图，调整帧顺序" : "拖动排序请切回「全部」";
    },
  };
}

export async function mountIntakePage(root, { onNext } = {}) {
  const [pageTemplate, emptyFragment, importedFragment] = await Promise.all([
    loadTemplate("page.template.html"),
    loadTemplate("step1-empty.html"),
    loadTemplate("step1-imported.html"),
  ]);

  root.innerHTML = fill(pageTemplate, { step1Content: emptyFragment, canvasSizeSpaced: "—" });
  // 每次渲染都从模板重建整页，避免 remove 过的节点在状态切换后回不来
  let stepContent = null;
  let intakeExpanded = false;
  let exportStage = null;
  let workflowStage = "intake";
  let workflowBusy = false;
  const gridScroll = { edit: 0, editLeft: 0, organize: 0 };
  let currentEditFrame = 0;

  function rememberGridScroll() {
    const edit = root.querySelector(".edit-grid-scroll");
    const organize = root.querySelector(".step3-grid-scroll");
    // An inactive, display:none card reports zero instead of its previous scroll.
    if (edit && !edit.closest("[inert]")) {
      gridScroll.edit = edit.scrollTop;
      gridScroll.editLeft = edit.scrollLeft;
    }
    if (organize && !organize.closest("[inert]")) gridScroll.organize = organize.scrollTop;
  }
  function renderShell() {
    gridScroll.edit = gridScroll.editLeft = gridScroll.organize = 0;
    currentEditFrame = 0;
    organizerFilter = "all";
    exportStage = null;
    intakeExpanded = false;
    workflowStage = "intake";
    clearInterval(organizerPlayTimer);
    organizerPlayTimer = null;
    const size = frames.length
      ? { canvasSize: `${frames[0].canvas.width}×${frames[0].canvas.height}`, canvasSizeSpaced: `${frames[0].canvas.width} × ${frames[0].canvas.height}` }
      : { canvasSize: "—", canvasSizeSpaced: "—" };
    root.innerHTML = fill(pageTemplate, { step1Content: "", ...size });
    stepContent = root.querySelector("uni-view.step-content");
    bindHeader();
  }

  let frames = [];
  let projectInfo = null;
  let savingProject = false;
  let dismissProjectMenu = null;
  let refreshRecentProjects = null;
  let highlightAnchor = null;
  let deletionUndo = null;
  let workspaceOrder = 0;
  let intakeTask = null;
  // 整理页动画预览的播放定时器（重渲染前必须清掉，避免旧闭包继续跑）
  let organizerPlayTimer = null;
  let organizerBindings = null;
  let editThumbnails = null;
  let tabThumbnails = null;
  // Only explicit non-mutating tab transitions may reuse the edited thumbnails.
  // Returning from the frame editor or switching original/edited must refresh.
  function navigationCache() {
    return organizerDisplay === "edited" && !globalPending ? tabThumbnails : null;
  }
  let organizerFilter = "all";
  let organizerPlaybackSpeed = 390; // Three quarters along the 50–500 slider, snapped to its 10-unit step.
  // 整理页缩略图展示模式：edited=编辑画面，original=进入编辑器前的原始画面
  let organizerDisplay = "edited";

  // ---------- 全局图层 ----------
  // 全局图层是所有帧共用的叠加层：整理页缩略图、动画预览与导出时会合成进去，
  // 编辑器里编辑的仍是帧本身（这样不会把全局层烤进单帧像素）。
  let globalLayers = [];
  let globalActiveId = null;
  let globalLayerSeq = 0;
  let globalNameSeq = 0;
  let globalPending = false;
  let globalDraft = null;
  let globalSelectMode = false;
  let globalSelected = new Set();

  function newGlobalLayerCanvas() {
    const canvas = document.createElement("canvas");
    canvas.width = frames[0]?.canvas.width ?? 0;
    canvas.height = frames[0]?.canvas.height ?? 0;
    return canvas;
  }

  function addGlobalLayer(name, { pending = false } = {}) {
    if (pending) markGlobalPending();
    const layer = {
      id: `L${globalLayerSeq++}`,
      name: name || `图层 ${++globalNameSeq}`,
      visible: true,
      locked: false,
      painted: false,
      canvas: newGlobalLayerCanvas(),
    };
    // 列表按上层在前展示，数组末尾最后画，所以新图层压到末尾
    globalLayers.push(layer);
    globalActiveId = layer.id;
    return layer;
  }


  function ensureGlobalLayers() {
    if (!globalLayers.length && frames.length) addGlobalLayer("默认");
  }

  function restoreGlobalLayers(saved) {
    globalLayers = saved?.layers ?? [];
    globalActiveId = saved?.activeId ?? null;
    globalLayerSeq = saved?.layerSeq ?? 0;
    globalNameSeq = saved?.nameSeq ?? 0;
    globalPending = false;
    globalDraft = null;
    globalSelectMode = false;
    globalSelected.clear();
  }

  function globalLayersForSave() {
    const base = globalLayers[0];
    if (globalLayers.length === 0 ||
      (globalLayers.length === 1 && base.id === "L0" && base.name === "默认" &&
        base.visible && !base.locked && !base.painted)) return null;
    return {
      activeId: globalActiveId,
      layerSeq: globalLayerSeq,
      nameSeq: globalNameSeq,
      layers: globalLayers.map((layer) => ({ ...layer })),
    };
  }

  function activeGlobalLayer() {
    return globalLayers.find((layer) => layer.id === globalActiveId) ?? null;
  }

  function withGlobalLayers(source) {
    return compositeGlobalLayers(source, globalLayers);
  }


  function syncGlobalLayerTrigger() {
    const label = root.querySelector(".step2-bottom-actions .layer-panel-trigger .fp-dropdown-trigger-text span");
    if (!label) return;
    label.textContent = `全局图层：${activeGlobalLayer()?.name ?? "无"}（${globalLayers.length}）`;
  }


  function paintGlobalLayer(layer, draw) {
    const width = frames[0]?.canvas.width ?? 0;
    const height = frames[0]?.canvas.height ?? 0;
    if (!width || !height || !layer || layer.locked) return;
    // 首次改动前留存快照，供「放弃」回退
    markGlobalPending();
    if (layer.canvas.width !== width || layer.canvas.height !== height) {
      layer.canvas.width = width;
      layer.canvas.height = height;
    }
    const context = layer.canvas.getContext("2d");
    context.clearRect(0, 0, width, height);
    draw(context, width, height);
    layer.painted = true;
  }

  /** 记录改动前的图层结构，供「放弃」回退 */
  function snapshotGlobalState() {
    return {
      activeId: globalActiveId,
      nameSeq: globalNameSeq,
      selected: [...globalSelected],
      layers: globalLayers.map((layer) => {
        const canvas = document.createElement("canvas");
        canvas.width = layer.canvas.width;
        canvas.height = layer.canvas.height;
        if (canvas.width && canvas.height) canvas.getContext("2d").drawImage(layer.canvas, 0, 0);
        return { ...layer, canvas };
      }),
    };
  }

  /** 首次出现待应用的改动时留存快照；重复改动不覆盖最初的快照 */
  function markGlobalPending() {
    if (!globalDraft) globalDraft = snapshotGlobalState();
    globalPending = true;
    syncGlobalDraftBar();
  }

  /** 确认图层草稿。预览和导出共用此图层结构，保存时逐层写入工程。 */
  function applyGlobalDraft() {
    globalDraft = null;
    globalPending = false;
    syncGlobalDraftBar();
    syncGlobalLayerTrigger();
    renderGlobalLayerList();
    refreshFrameViews();
  }

  /** 放弃：回到进入草稿前的图层结构与画面 */
  function discardGlobalDraft() {
    if (globalDraft) {
      globalLayers = globalDraft.layers;
      globalActiveId = globalDraft.activeId;
      globalNameSeq = globalDraft.nameSeq;
      globalSelected = new Set(globalDraft.selected);
    }
    globalDraft = null;
    globalPending = false;
    syncGlobalDraftBar();
    syncGlobalLayerTrigger();
    refreshFrameViews();
    renderGlobalLayerList();
  }

  /** 草稿栏文案与按钮可见性：无改动时提示粘贴/拖入，有待应用改动时显示放弃/应用 */
  function syncGlobalDraftBar() {
    const bar = root.querySelector(".glp-draft-bar");
    if (!bar) return;
    bar.querySelector(".glp-draft-state:not(.glp-draft-state-pending)")?.classList.toggle("glp-draft-state-hidden", globalPending);
    bar.querySelector(".glp-draft-state-pending")?.classList.toggle("glp-draft-state-hidden", !globalPending);
    bar.querySelector(".glp-draft-actions")?.classList.toggle("glp-draft-actions-hidden", !globalPending);
    const pendingLabel = bar.querySelector(".glp-draft-state-pending .glp-draft-label span");
    if (pendingLabel) pendingLabel.textContent = `待应用，将作用于全部 ${frames.length} 帧`;
    const glpAnchor = root.querySelector(".glp-anchor");
    if (glpAnchor) {
      const scrim = glpAnchor.querySelector(".glp-scrim");
      if (globalPending && !scrim) {
        const element = document.createElement("uni-view");
        element.className = "glp-scrim";
        element.setAttribute("data-v-6841f96f", "");
        glpAnchor.insertBefore(element, glpAnchor.firstChild);
      } else if (!globalPending && scrim) {
        scrim.remove();
      }
    }
  }

  // 当前打开的图层面板；页面重渲染后由 closeGlobalLayerPanel 清理
  let globalPanelEl = null;
  let globalListEl = null;
  let globalPasteHandler = null;

  function closeGlobalLayerPanel() {
    globalPanelEl?.remove();
    globalPanelEl = null;
    globalListEl = null;
    root.querySelector(".layer-panel-trigger")?.classList.remove("fp-dropdown-trigger-open");
    if (globalPasteHandler) {
      document.removeEventListener("paste", globalPasteHandler);
      globalPasteHandler = null;
    }
  }

  /** 图层缩略图：取首帧叠加该层后的画面，空层直接显示首帧 */
  function globalLayerThumbUrl(layer) {
    const base = frames[0]?.canvas;
    if (!base) return "";
    const canvas = document.createElement("canvas");
    canvas.width = base.width;
    canvas.height = base.height;
    const context = canvas.getContext("2d");
    context.drawImage(base, 0, 0);
    if (hasGlobalLayerContent(layer)) context.drawImage(layer.canvas, 0, 0);
    return canvas.toDataURL("image/png");
  }

  /** 交换活动图层在合成顺序里的位置：+1 往上层，-1 往底层 */
  function moveActiveGlobalLayer(delta) {
    const layer = activeGlobalLayer();
    if (!layer) return;
    const index = globalLayers.indexOf(layer);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= globalLayers.length) return;
    markGlobalPending();
    [globalLayers[index], globalLayers[target]] = [globalLayers[target], globalLayers[index]];
    syncGlobalLayerTrigger();
    renderGlobalLayerList();
    refreshFrameViews();
  }

  /** 复制活动图层（含画面内容），副本放在最上层并成为活动层 */
  function duplicateGlobalLayer() {
    const source = activeGlobalLayer();
    if (!source) return;
    const layer = addGlobalLayer("", { pending: true });
    layer.visible = source.visible;
    if (source.painted) {
      paintGlobalLayer(layer, (context) => context.drawImage(source.canvas, 0, 0));
    }
    syncGlobalLayerTrigger();
    renderGlobalLayerList();
    refreshFrameViews();
  }

  /** 删除选中图层；没有勾选时删除活动层，至少保留一层 */
  function deleteGlobalLayers() {
    const targets = globalSelected.size ? [...globalSelected] : globalActiveId ? [globalActiveId] : [];
    const remaining = globalLayers.filter((layer) => !targets.includes(layer.id));
    if (!remaining.length) return;
    markGlobalPending();
    globalLayers = remaining;
    globalSelected.clear();
    if (!globalLayers.some((layer) => layer.id === globalActiveId)) {
      globalActiveId = globalLayers[globalLayers.length - 1]?.id ?? null;
    }
    syncGlobalLayerTrigger();
    renderGlobalLayerList();
    refreshFrameViews();
  }


  function startGlobalLayerRename(layer, row) {
    const nameCell = row.querySelector(".layer-name");
    if (!nameCell || layer.locked) return;
    const wrapper = document.createElement("uni-input");
    wrapper.className = "layer-name-input";
    wrapper.setAttribute("data-v-e300be7c", "");
    wrapper.innerHTML = '<div class="uni-input-wrapper"><input class="uni-input-input" /></div>';
    const field = wrapper.querySelector("input");
    field.value = layer.name;
    nameCell.replaceWith(wrapper);
    field.focus();
    field.select();
    let done = false;
    const commit = () => {
      if (done) return;
      done = true;
      const next = field.value.trim();
      if (next && next !== layer.name) {
        markGlobalPending();
        layer.name = next;
      }
      syncGlobalLayerTrigger();
      renderGlobalLayerList();
    };
    field.addEventListener("keydown", (event) => {
      if (event.key === "Enter") commit();
      if (event.key === "Escape") {
        field.value = layer.name;
        commit();
      }
    });
    field.addEventListener("blur", commit);
  }

  /** 选一张图片等比缩到画布内居中，画进指定图层 */
  async function placeImageFileIntoLayer(layer, file) {
    if (!layer) return;
    if (layer.locked) {
      globalThis.alert?.("图层已锁定，请先解锁");
      return;
    }
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = () => reject(new Error("图片解码失败"));
        image.src = url;
      });
      if (!globalLayers.includes(layer)) return;
      paintGlobalLayer(layer, (context, width, height) => {
        const scale = Math.min(1, width / image.width, height / image.height);
        const drawWidth = Math.max(1, Math.round(image.width * scale));
        const drawHeight = Math.max(1, Math.round(image.height * scale));
        context.drawImage(image, Math.round((width - drawWidth) / 2), Math.round((height - drawHeight) / 2), drawWidth, drawHeight);
      });
      syncGlobalLayerTrigger();
      renderGlobalLayerList();
      refreshFrameViews();
    } catch (error) {
      globalThis.alert?.(`置入图片失败：${error.message}`);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  /** 图层列表重绘；选择模式下每行前面出现勾选框 */
  function renderGlobalLayerList() {
    const list = globalListEl;
    if (!list) return;
    list.innerHTML = "";
    // 列表按「上层在前」展示，数组末尾最后画、压在最上面
    for (const layer of [...globalLayers].reverse()) {
      const row = document.createElement("uni-view");
      row.className = `layer-row${layer.id === globalActiveId ? " layer-row-active" : ""}`;
      row.dataset.layerId = layer.id;
      row.setAttribute("data-v-e300be7c", "");
      const thumb = globalLayerThumbUrl(layer);
      row.innerHTML = `
        ${globalSelectMode ? `<uni-view class="layer-row-check${globalSelected.has(layer.id) ? " layer-row-check-on" : ""}" data-v-e300be7c="">${globalSelected.has(layer.id) ? "☑" : "☐"}</uni-view>` : ""}
        <uni-view class="layer-eye${layer.visible ? "" : " layer-eye-off"}" data-v-e300be7c="" title="显示/隐藏图层">👁</uni-view>
        <uni-view class="layer-lock${layer.locked ? " layer-lock-on" : ""}" data-v-e300be7c="" title="锁定/解锁图层">🔒</uni-view>
        <uni-view class="layer-thumb" data-v-e300be7c="">
          <uni-image class="layer-thumb-img" data-v-e300be7c=""><div style="background-image: url(&quot;${thumb}&quot;); background-position: center center; background-size: contain;"></div><span></span><img src="${thumb}" draggable="false"></uni-image>
        </uni-view>
        <uni-text class="layer-name" data-v-e300be7c="" title="${escapeHtml(layer.name)}"><span>${escapeHtml(layer.name)}</span></uni-text>
        ${layer.id === globalActiveId ? '<uni-view class="layer-active-mark fp-icon-check" data-v-e300be7c="" title="当前活动图层"></uni-view>' : ""}`;
      row.addEventListener("click", (event) => {
        if (event.target.closest(".layer-eye, .layer-lock")) return;
        if (globalSelectMode) {
          if (globalSelected.has(layer.id)) globalSelected.delete(layer.id);
          else globalSelected.add(layer.id);
          renderGlobalLayerList();
          return;
        }
        if (globalActiveId === layer.id) return;
        globalActiveId = layer.id;
        syncGlobalLayerTrigger();
        renderGlobalLayerList();
      });
      row.querySelector(".layer-eye")?.addEventListener("click", (event) => {
        event.stopPropagation();
        markGlobalPending();
        layer.visible = !layer.visible;
        renderGlobalLayerList();
        refreshFrameViews();
      });
      row.querySelector(".layer-lock")?.addEventListener("click", (event) => {
        event.stopPropagation();
        markGlobalPending();
        layer.locked = !layer.locked;
        renderGlobalLayerList();
      });
      row.querySelector(".layer-name")?.addEventListener("dblclick", (event) => {
        event.stopPropagation();
        startGlobalLayerRename(layer, row);
      });
      list.appendChild(row);
    }
  }


  function openGlobalLayerPanel(anchor) {
    if (globalPanelEl) return;
    const panel = document.createElement("uni-view");
    panel.className = "layer-panel layer-panel-pinned";
    panel.setAttribute("data-v-e300be7c", "");
    panel.innerHTML = `
      <uni-view class="layer-panel-head" data-v-e300be7c="">
        <uni-view class="layer-head-left" data-v-e300be7c="">
          <uni-text class="layer-panel-title" data-v-e300be7c=""><span>图层</span></uni-text>
        </uni-view>
        <uni-view class="layer-tools" data-v-e300be7c="">
          <uni-view class="layer-tool-btn" data-v-e300be7c="" title="新建图层">＋</uni-view>
          <uni-view class="layer-tool-btn" data-v-e300be7c="" title="复制图层">⧉</uni-view>
          <uni-view class="layer-tool-btn" data-v-e300be7c="" title="删除图层">🗑</uni-view>
          <uni-view class="layer-tool-btn" data-v-e300be7c="" title="上移">⬆</uni-view>
          <uni-view class="layer-tool-btn" data-v-e300be7c="" title="下移">⬇</uni-view>
          <uni-view class="layer-tool-btn layer-tool-btn-lg" data-v-e300be7c="" title="选择图层">☑</uni-view>
        </uni-view>
      </uni-view>
      <uni-view class="layer-list" data-v-e300be7c=""></uni-view>
      <uni-view class="glp-draft-bar" data-v-9300b1b9="" style="--glp-draft-actions-w: 75px;">
        <uni-view class="glp-draft-text" data-v-9300b1b9="">
          <uni-view class="glp-draft-state" data-v-9300b1b9="">
            <uni-text class="glp-draft-label" data-v-9300b1b9=""><span>当前无图层修改</span></uni-text>
            <uni-text class="hint-link-text glp-draft-hint" data-v-9300b1b9=""><span>支持剪切板粘贴或拖入<uni-text class="hint-link-text-hit"><span>素材</span></uni-text></span></uni-text>
          </uni-view>
          <uni-view class="glp-draft-state glp-draft-state-pending glp-draft-state-hidden" data-v-9300b1b9="">
            <uni-text class="glp-draft-label" data-v-9300b1b9=""><span>待应用，将作用于全部 ${frames.length} 帧</span></uni-text>
          </uni-view>
        </uni-view>
        <uni-view class="glp-draft-actions glp-draft-actions-hidden" data-v-9300b1b9="">
          <uni-view class="glp-draft-btn glp-draft-discard" data-v-9300b1b9="">放弃</uni-view>
          <uni-view class="glp-draft-btn glp-draft-apply" data-v-9300b1b9="">应用</uni-view>
        </uni-view>
      </uni-view>`;
    (root.querySelector(".layer-panel-anchor") ?? anchor?.parentElement)?.appendChild(panel);
    globalPanelEl = panel;
    globalListEl = panel.querySelector(".layer-list");

    const tool = (title) => panel.querySelector(`.layer-tool-btn[title="${title}"]`);
    tool("新建图层")?.addEventListener("click", () => {
      addGlobalLayer("", { pending: true });
      syncGlobalLayerTrigger();
      renderGlobalLayerList();
      refreshFrameViews();
    });
    tool("复制图层")?.addEventListener("click", () => duplicateGlobalLayer());
    tool("删除图层")?.addEventListener("click", () => deleteGlobalLayers());
    tool("上移")?.addEventListener("click", () => moveActiveGlobalLayer(1));
    tool("下移")?.addEventListener("click", () => moveActiveGlobalLayer(-1));
    tool("选择图层")?.addEventListener("click", () => {
      globalSelectMode = !globalSelectMode;
      if (!globalSelectMode) globalSelected.clear();
      renderGlobalLayerList();
    });

    // 粘贴/拖入素材到活动图层
    panel.addEventListener("dragover", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    panel.addEventListener("drop", (event) => {
      const file = [...(event.dataTransfer?.files || [])].find((item) => item.type.startsWith("image/"));
      if (!file) return;
      event.preventDefault();
      event.stopPropagation();
      void placeImageFileIntoLayer(activeGlobalLayer(), file);
    });
    if (!globalPasteHandler) {
      globalPasteHandler = (event) => {
        if (!globalPanelEl) return;
        const file = [...(event.clipboardData?.items || [])]
          .find((item) => item.kind === "file" && item.type.startsWith("image/"))
          ?.getAsFile();
        if (!file) return;
        event.preventDefault();
        void placeImageFileIntoLayer(activeGlobalLayer(), file);
      };
      document.addEventListener("paste", globalPasteHandler);
    }

    panel.querySelector(".glp-draft-discard")?.addEventListener("click", () => {
      discardGlobalDraft();
      renderGlobalLayerList();
    });
    panel.querySelector(".glp-draft-apply")?.addEventListener("click", applyGlobalDraft);

    root.querySelector(".layer-panel-trigger")?.classList.add("fp-dropdown-trigger-open");
    renderGlobalLayerList();
    syncGlobalDraftBar();
  }

  /** 图层变化后原地刷新第二步缩略图，避免整页重渲染把面板一起关掉 */
  function refreshFrameViews() {
    exportStage?.redraw?.();
    if (!editThumbnails) return;
    editThumbnails.invalidate();
    for (const picture of root.querySelectorAll(".edit-cell .thumbnail-img")) {
      const url = editThumbnails.urlFor(Number(picture.parentElement.dataset.index));
      picture.querySelector("img").src = url;
      picture.querySelector("div").style.backgroundImage = `url("${url}")`;
    }
  }

  // The page templates use uni-view for these controls.
  function bindButton(element, activate, label) {
    if (!element) return;
    element.setAttribute("role", "button");
    element.tabIndex = 0;
    if (label) element.setAttribute("aria-label", label);
    element.addEventListener("click", activate);
    element.addEventListener("keydown", (event) => {
      if (event.target !== element || !["Enter", " "].includes(event.key)) return;
      event.preventDefault();
      if (!event.repeat) element.click();
    });
  }

  function bindCompletedSteps() {
    const [intake, organizer] = root.querySelectorAll(".step-completed");
    function showIntake(open, select = true) {
      if (!frames.length) {
        renderEmpty();
        return false;
      }
      intakeExpanded = open;
      if (select) {
        workflowStage = open ? "intake" : root.querySelector(".organize-split") ? "organize" :
          root.querySelector(".edit-grid-scroll") ? "edit" : exportStage ? "export" : "edit";
        updateWorkbenchNav();
      }
      if (open) {
        const panel = document.createElement("uni-view");
        panel.className = "step-content";
        intake.append(panel);
        renderImported(panel);
      } else {
        intake.querySelector(".step-content")?.remove();
        stepContent = null;
      }
    }
    if (intakeExpanded && frames.length) showIntake(true, false);
    else intakeExpanded = false;
    bindStepDisclosure(intake, "返回帧提取", intakeExpanded, showIntake);
    if (!organizer) return;
    const expanded = Boolean(organizer.querySelector(".step-content"));
    bindStepDisclosure(organizer, "返回编辑与整理", expanded, (open) => {
      if (root.querySelector('.export-actions-divider [data-busy="1"]')) return false;
      if (open) {
        const render = exportStage.tab === "edit" && frames.length ? renderStep2 : renderStep2Organize;
        void render();
      } else {
        clearInterval(organizerPlayTimer);
        organizerPlayTimer = null;
        organizerBindings?.abort();
        editThumbnails = null;
        tabThumbnails = null;
        closeGlobalLayerPanel();
        rememberGridScroll();
        organizer.querySelector(".step-content")?.remove();
        if (workflowStage === "edit" || workflowStage === "organize") {
          workflowStage = intakeExpanded ? "intake" : "export";
          updateWorkbenchNav();
        }
      }
    });
  }

  function openLicenseDialog() {
    const notices = [
      ["X-Frame-Work · GPL-3.0", "/LICENSE.txt"],
      ["Sortable", "/static/vendor/sortable-1.15.7-LICENSE.txt"],
      ["JSZip", "/static/vendor/jszip-3.10.2-LICENSE.txt"],
      ["Mediabunny", "/static/vendor/mediabunny-1.55.2-LICENSE.txt"],
      ["pako", "/static/vendor/pako-1.0.11-LICENSE.txt"],
      ["zlib", "/static/vendor/pako-1.0.11-ZLIB.txt"],
      ["UPNG.js", "/static/vendor/upng-js-2.1.0-LICENSE.txt"],
      ["gifenc", "/static/vendor/gifenc-1.0.3-LICENSE.txt"],
      ["gifuct-js", "/static/vendor/gifuct-js-2.1.2-LICENSE.txt"],
      ["js-binary-schema-parser", "/static/vendor/js-binary-schema-parser-2.0.3-LICENSE.txt"],
      ["mp4-muxer", "/static/vendor/mp4-muxer-5.2.1-LICENSE.txt"],
      ["Gifsicle", "/static/vendor/gifsicle-1.92-GPL-2.0.txt"],
      ["gifsicle-wasm-browser", "/static/vendor/gifsicle-wasm-browser-1.5.19-LICENSE.txt"],
      ["Zopfli", "/static/wasm/zopfli-1.0.15-LICENSE.txt"],
    ];
    const dialog = document.createElement("dialog");
    dialog.className = "studio-license";
    dialog.setAttribute("aria-labelledby", "studio-license-title");
    dialog.setAttribute("aria-describedby", "studio-license-description");
    dialog.innerHTML = `
      <header class="studio-license-header">
        <span class="studio-license-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <path d="M7 3.5h7l4 4v13H7z M14 3.5V8h4 M10 12h5 M10 15.5h5 M10 19h3"/>
          </svg>
        </span>
        <div><h2 id="studio-license-title">开源许可</h2>
        <p id="studio-license-description">点击项目或组件名称查看许可原文。</p></div>
      </header>
      <ul class="studio-license-list" aria-label="组件许可"></ul>
      <form method="dialog" class="studio-license-footer"><button type="submit" autofocus>关闭</button></form>
    `;
    const list = dialog.querySelector("ul");
    for (const [name, href] of notices) {
      const item = document.createElement("li");
      const link = document.createElement("a");
      link.href = href;
      link.textContent = name;
      link.target = "_blank";
      link.rel = "noopener";
      item.append(link);
      list.append(item);
    }
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
  }


  const compactTouchScreen = navigator.maxTouchPoints > 0 && screen.width <= 768;
  let deviceWarningDismissed = false;
  function bindDeviceWarning() {
    if (!compactTouchScreen) return;
    const banner = root.querySelector(".env-banner");
    if (!banner) return;
    if (deviceWarningDismissed) {
      banner.remove();
      return;
    }
    banner.classList.replace("env-banner-info", "env-banner-warning");
    banner.querySelector(".env-banner-text").textContent =
      "⚠️ X-Frame-Work 为电脑浏览器设计，当前设备上部分功能可能受限。建议在电脑端浏览器（如 Chrome、Edge、Safari）中使用";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "env-banner-close";
    close.setAttribute("aria-label", "关闭设备提示");
    close.innerHTML = '<span class="fp-icon-close" aria-hidden="true"></span>';
    close.addEventListener("click", () => {
      deviceWarningDismissed = true;
      banner.remove();
    });
    banner.append(close);
  }

  function updateWorkbenchNav() {
    syncWorkbenchNav(root, workflowStage, { hasFrames: frames.length > 0, canExport: exportableFrames().length > 0 });
  }

  async function navigateWorkbench(target) {
    if (workflowBusy || root.querySelector('.export-actions-divider [data-busy="1"]')) return;
    const [intake, work, output] = workbenchCards(root);
    if (!intake || !work || !output || (target === "export" && !exportableFrames().length)) return;
    workflowBusy = true;
    try {
      if (target === "intake") {
        rememberGridScroll();
        if (intake.classList.contains("step-completed") && !intake.querySelector(".step-content")) {
          intake.querySelector(".step-toggle")?.click();
        }
        workflowStage = "intake";
        updateWorkbenchNav();
      } else if (target === "edit") {
        if (workflowStage !== target || !work.querySelector(".edit-grid-scroll")) await renderStep2(navigationCache());
      } else if (target === "organize") {
        if (workflowStage !== target || !work.querySelector(".organize-split")) await renderStep2Organize(navigationCache());
      } else if (target === "export") {
        if (workflowStage !== target || !output.querySelector(".step-content")) await renderStep3(Boolean(exportStage));
      }
      root.querySelector(`.studio-flow [data-flow-stage="${target}"]`)?.focus({ preventScroll: true });
      window.scrollTo({ top: 0, behavior: "instant" });
    } finally {
      workflowBusy = false;
    }
  }

  function bindWorkbenchNav() {
    updateWorkbenchNav();
    root.querySelector(".studio-flow")?.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-flow-stage]");
      if (button && !button.disabled) void navigateWorkbench(button.dataset.flowStage);
    });
  }

  function bindHeader() {
    dismissProjectMenu?.(false);
    organizerBindings?.abort();
    organizerBindings = null;
    editThumbnails = null;
    tabThumbnails = null;
    bindDeviceWarning();
    bindWorkbenchNav();
    bindButton(root.querySelector(".footer-oss-link"), openLicenseDialog);
    const dropdown = root.querySelector(".save-project-dropdown");
    const trigger = root.querySelector(".save-project-trigger");
    if (dropdown) root.querySelector(".app-header-right")?.prepend(dropdown);
    if (trigger) {
      trigger.setAttribute("aria-disabled", String(!frames.length));
      bindButton(trigger, (event) => {
        event.stopPropagation();
        dismissProjectMenu?.(false);
        if (frames.length) void saveProject();
      });
      if (!frames.length) trigger.tabIndex = -1;
    }
    if (dropdown) {
      const arrow = document.createElement("button");
      arrow.type = "button";
      arrow.className = "save-project-arrow";
      arrow.setAttribute("aria-label", "工程选项");
      arrow.setAttribute("aria-expanded", "false");
      const icon = document.createElement("span");
      icon.className = "save-project-arrow-icon fp-icon-triangle-down";
      icon.setAttribute("aria-hidden", "true");
      arrow.append(icon);
      arrow.addEventListener("click", (event) => {
        event.stopPropagation();
        openProjectMenu(dropdown, arrow);
      });
      dropdown.append(arrow);
    }
    refreshRecentProjects = null;
    if (dropdown) {
      refreshRecentProjects = mountRecentProjectsMenu(dropdown, {
        openProject: (file, handle) => importFiles([file], { projectOnly: true, handle }),
        hasWorkspace: () => frames.length > 0,
      });
    }
    void refreshRecentProjects?.().catch((error) => console.warn("[project] 无法读取最近工程", error));

  }

  /** The main button saves immediately; the arrow exposes alternate actions. */
  function openProjectMenu(dropdown, trigger) {
    if (dismissProjectMenu) {
      dismissProjectMenu(true);
      return;
    }
    trigger.setAttribute("aria-expanded", "true");
    const menu = document.createElement("div");
    menu.className = "fp-project-menu";
    const entries = [
      ["另存为工程", () => saveProject(true), frames.length > 0],
      ["打开工程", () => openProjectFileFromDisk(), true],
    ];
    const menuListeners = new AbortController();
    function dismiss(restoreFocus) {
      if (menuListeners.signal.aborted) return;
      menuListeners.abort();
      dismissProjectMenu = null;
      trigger.setAttribute("aria-expanded", "false");
      if (restoreFocus) trigger.focus();
      menu.remove();
    }
    dismissProjectMenu = dismiss;
    for (const [label, run, enabled] of entries) {
      const item = document.createElement("button");
      item.type = "button";
      item.disabled = !enabled;
      item.className = "fp-project-menu-item";
      const text = document.createElement("span");
      text.textContent = label;
      item.append(text);
      item.addEventListener("click", () => {
        dismiss(true);
        void run();
      });
      menu.appendChild(item);
    }
    dropdown.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      dismiss(true);
    }, { signal: menuListeners.signal });
    dropdown.addEventListener("focusout", (event) => {
      if (event.relatedTarget !== trigger && !menu.contains(event.relatedTarget)) dismiss(false);
    }, { signal: menuListeners.signal });
    document.addEventListener("pointerdown", (event) => {
      if (!dropdown.contains(event.target)) dismiss(false);
    }, { signal: menuListeners.signal });
    dropdown.appendChild(menu);
    menu.querySelector("button:enabled")?.focus();
  }

  /** 当前工程名：取首个帧文件名（去掉扩展名与序号后缀） */
  function projectName() {
    const base = frames[0]?.fileName?.replace(/\.[a-z0-9]+$/i, "") || "framepacker-project";
    return base.replace(/[-_]\d{3,}$/, "");
  }

  async function saveProject(saveAs = false) {
    if (!frames.length || savingProject) return;
    // A save requested while the split preview is pending must not serialize stale tiles.
    if (splitState.enabled && (splitTimer !== null || atlasSource?.dirty)) sliceAtlas();
    if (splitActive() && atlasSource.empty) return;
    savingProject = true;
    projectInfo ??= {};
    const current = projectInfo;
    const workspace = frames;
    const frameCount = frames.length;
    try {
      const destination = await selectProjectDestination(current.savedName || projectName(), current.handle, saveAs);
      if (!destination || current !== projectInfo || workspace !== frames) return;
      const { name } = destination;
      const id = saveAs || !current.projectId ? generateProjectId() : current.projectId;
      const savedProjectName = saveAs ? name : current.savedName;
      const { fileName, blob, handle } = await saveProjectFile(workspace, {
        projectId: id,
        step3: current.step3,
        name,
        savedProjectName,
        handle: destination.handle,
        sourceName: name,
        archiveSource: current.archiveSource,
        intake: current.source,
        refitted: current.refitted,
        workspaceGlobalLayers: globalLayersForSave(),
      });
      Object.assign(current, { projectId: id, savedName: savedProjectName, handle });
      // A disk-backed File may become unreadable after replacing its contents.
      if (handle && current.archiveSource) current.archiveSource = blob;
      try {
        await rememberRecentProject({ id, name, fileName, handle }, blob, frameCount);
        await refreshRecentProjects?.();
      } catch (error) {
        console.warn("[project] 工程已保存，最近工程副本保存失败", error);
      }
    } catch (error) {
      console.error("[project] 保存失败", error);
      globalThis.alert?.(`保存工程失败: ${error.message}`);
    } finally {
      savingProject = false;
    }
  }

  async function openProjectFileFromDisk() {
    const file = await pickOneFile(".fp.html,.fphtml,.fpproj,.html,application/zip");
    if (file) await importFiles([file], { projectOnly: true });
  }

  /** 单文件选择框（打开工程用） */
  function pickOneFile(accept) {
    return new Promise((resolve) => {
      const picker = document.createElement("input");
      picker.type = "file";
      picker.accept = accept;
      picker.style.display = "none";
      picker.addEventListener("change", () => {
        const file = picker.files?.[0] || null;
        picker.remove();
        resolve(file);
      });
      picker.addEventListener("cancel", () => {
        picker.remove();
        resolve(null);
      });
      root.appendChild(picker);
      picker.click();
    });
  }


  function pickFiles() {
    return new Promise((resolve) => {
      const picker = document.createElement("input");
      picker.type = "file";
      picker.multiple = true;
      picker.accept = FILE_PICKER_ACCEPT + ",.apng,.fphtml,.fpproj";
      picker.style.display = "none";
      picker.addEventListener("change", () => {
        const files = [...(picker.files || [])];
        picker.remove();
        resolve(files);
      });
      picker.addEventListener("cancel", () => {
        picker.remove();
        resolve([]);
      });
      root.appendChild(picker);
      picker.click();
    });
  }

  /** Provide cancellation for video seek and for ZIP extraction, without touching the old workset. */
  async function decodeIntake(files, options, task, showZipProgress = false) {
    if (!options.video && !showZipProgress) return loadWorkspaceMedia(files, options);
    const title = showZipProgress ? "正在导入 ZIP" : "正在取帧";
    const dialog = document.createElement("dialog");
    if (showZipProgress) dialog.className = "fp-organize-analysis";
    dialog.setAttribute("aria-label", title);
    dialog.innerHTML = `<p>${title}</p>
      <progress aria-label="${showZipProgress ? "当前 ZIP 导入进度" : "视频取帧进度"}" max="1"></progress>
      <button type="button">${showZipProgress ? "取消导入" : "取消取帧"}</button>`;
    const progress = dialog.querySelector("progress");
    const cancel = () => task.abort();
    dialog.querySelector("button").onclick = cancel;
    dialog.addEventListener("cancel", cancel);
    root.append(dialog);
    dialog.showModal();
    try {
      return await loadWorkspaceMedia(files, {
        ...options,
        onFile() { progress.removeAttribute("value"); },
        onProgress(ratio) { progress.value = ratio; },
      });
    } finally {
      dialog.close();
      dialog.remove();
    }
  }

  /** Keep the displayed preview until a replacement file is actually selected and decoded. */
  async function chooseIntakeFiles() {
    const files = await pickFiles();
    if (files.length) await importFiles(files);
  }

  function renderEmpty() {
    intakeTask?.abort();
    intakeTask = null;
    projectInfo = null;
    highlightAnchor = null;
    deletionUndo = null;
    frames = [];
    restoreGlobalLayers();
    renderShell();
    stepContent.innerHTML = emptyFragment;
    root.querySelector(".save-project-trigger")?.classList.add("save-project-trigger-disabled");
    root.querySelector(".step2-header-actions")?.remove();
    root.querySelector(".step-title-warn")?.remove();
    root.querySelector(".step-title-warn-visible")?.classList.remove("step-title-warn-visible");
    const upload = stepContent.querySelector(".upload-area");
    bindButton(upload, chooseIntakeFiles, "选择文件");
    upload?.addEventListener("dragover", (event) => event.preventDefault());
    upload?.addEventListener("drop", (event) => {
      event.preventDefault();
      void importFiles(Array.from(event.dataTransfer?.files ?? []));
    });
  }

  function renderImported(inlinePanel = null) {
    if (inlinePanel) stepContent = inlinePanel;
    else renderShell();
    const first = frames[0];
    stepContent.innerHTML = fill(importedFragment, {
      mismatchCount: projectInfo?.mismatchCount ?? 0,
      // 切割状态下文件名仍显示原素材，而不是切片序号名
      fileName: escapeHtml(splitState.enabled && projectInfo?.source?.fileName ? projectInfo.source.fileName : first.fileName),
      frameCount: frames.length,
      canvasSize: `${first.canvas.width}×${first.canvas.height}`,
      canvasSizeSpaced: `${first.canvas.width} × ${first.canvas.height}`,
    });
    // 切割是主动操作，不需要再提示"分辨率不一致"
    if (splitState.enabled || !projectInfo?.mismatchCount) stepContent.querySelector(".intake-mismatch-hint")?.remove();
    const preview = stepContent.querySelector(".step1-confirm-preview-box");
    const image = preview.querySelector(".step1-confirm-canvas-img");
    const previous = preview.querySelector(".step1-confirm-nav-btn-prev");
    const next = preview.querySelector(".step1-confirm-nav-btn-next");
    const nextButton = stepContent.querySelector(".step1-bottom-actions .btn-primary");
    const updateGrid = atlasSource && attachAtlasPreview(preview, atlasSource, splitState, (result) => {
      splitState.result = result;
      if (splitTimer !== null || atlasSource.dirty || (result && atlasSource.empty)) {
        // Avoid repainting the previous mode immediately before switching.
        sliceAtlas(() => showFrame(0));
      } else showFrame(0);
    });
    let index = 0;
    function showFrame(position) {
      const active = splitActive();
      const result = active && splitState.result;
      const source = active && !result;
      const sequence = source ? atlasSource.originalFrames : frames;
      index = Math.min(sequence.length - 1, Math.max(0, position));
      const { fileName } = sequence[index];
      const canvas = source ? atlasSource.sources[index] : sequence[index].canvas;
      // Present the existing raster; re-encoding a large sheet blocks the UI
      // and creates a second image that the browser has to decode again.
      if (image.firstElementChild !== canvas) image.replaceChildren(canvas);
      image.setAttribute("aria-label", fileName);
      preview.style.setProperty("--frame-aspect", String(canvas.width / canvas.height));
      const pending = result && (atlasSource.dirty || atlasSource.empty);
      previous.hidden = pending || index === 0;
      next.hidden = pending || index === sequence.length - 1;
      updateGrid?.(active, result, canvas, index);
      if (atlasSource) {
        const meta = stepContent.querySelector(".info-meta-text uni-text span");
        const empty = active && atlasSource.empty;
        const unit = result && !pending ? "帧" : "张";
        meta.textContent = empty ? "没有可用切片，请调整切割参数" :
          result || sequence.length > 1 ? `· 共 ${sequence.length} ${unit}` : "";
        nextButton?.setAttribute("aria-disabled", String(Boolean(empty)));
        if (!inlinePanel) root.querySelector(".canvas-res-text span").textContent = `画布分辨率 ${canvas.width} × ${canvas.height}`;
      }
      if (document.activeElement === previous && previous.hidden) next.focus();
      else if (document.activeElement === next && next.hidden) previous.focus();
    }
    bindButton(previous, () => showFrame(index - 1), "上一张");
    bindButton(next, () => showFrame(index + 1), "下一张");
    showFrame(0);
    bindButton(stepContent.querySelector(".step1-grid-reselect"), chooseIntakeFiles, "重新选择");
    root.querySelector(".save-project-trigger")?.classList.remove("save-project-trigger-disabled");
    bindButton(nextButton, async () => {
      if (splitState.enabled && (splitTimer !== null || atlasSource?.dirty)) sliceAtlas(refreshPreview);
      if (splitActive() && atlasSource.empty) return;
      intakeExpanded = false;
      exportStage = null;
      await renderStep2();
      onNext?.(frames);
    });
    const sheet = stepContent.querySelector(".sheet-split-panel");
    if (!atlasSource) {
      sheet?.remove();
    } else {
      if (atlasSource.sources.length > 1) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "sheet-options-trigger";
        button.setAttribute("aria-label", "图集切割");
        button.textContent = "图集切割";
        function expand(open) {
          atlasSource.expanded = open;
          button.setAttribute("aria-expanded", String(open));
          sheet.style.display = open ? "" : "none";
        }
        button.onclick = () => expand(!atlasSource.expanded);
        sheet.before(button);
        expand(Boolean(atlasSource.expanded || splitState.enabled));
      }
      bindAtlasSplit(refreshPreview);
      // The completed step only reviews the source. Reslicing it would discard later edits.
      if (inlinePanel) {
        sheet.inert = true;
        sheet.classList.add("sheet-split-panel-disabled");
        sheet.querySelector(".split-panel-toggle").classList.add("split-panel-toggle-disabled");
        for (const input of sheet.querySelectorAll("input")) input.disabled = true;
      }
    }

    // Avoid rebuilding the input panel during a drag.
    function refreshPreview() {
      showFrame(splitState.result ? 0 : index);
    }
  }

  function splitActive() {
    return Boolean(atlasSource && splitState.enabled && (splitState.rows > 1 || splitState.cols > 1));
  }

  // ---------- 图集切割 ----------

  /** 保留未适配的源图和导入帧，便于多图切割及恢复。 */
  let atlasSource = null;
  let splitTimer = null;
  const splitState = {
    result: false,
    enabled: false,
    rows: 1,
    cols: 1,
    padH: 0,
    padV: 0,
    borderTop: 0,
    borderBottom: 0,
    borderLeft: 0,
    borderRight: 0,
    offsetX: 0,
    offsetY: 0,
    columnFirst: false,
    dropEmpty: true,
    keepPartial: false,
    trimEdges: false,
    trimThreshold: 0,
  };

  /** 切割面板的输入项：类名片段 → 状态字段 */
  const SPLIT_FIELDS = [
    ["splitRows", "rows", 1],
    ["splitCols", "cols", 1],
    ["splitPaddingH", "padH", 0],
    ["splitPaddingV", "padV", 0],
    ["splitBorderTop", "borderTop", 0],
    ["splitBorderBottom", "borderBottom", 0],
    ["splitBorderLeft", "borderLeft", 0],
    ["splitBorderRight", "borderRight", 0],
    ["splitOffsetX", "offsetX", 0],
    ["splitOffsetY", "offsetY", 0],
    ["splitTrimThreshold", "trimThreshold", 0],
  ];

  /** The grid remains prefillable. Padding, ordering and trimming require an actual split. */
  function applySplitState() {
    const panel = stepContent?.querySelector(".sheet-split-panel");
    if (!panel) return;
    const toggle = panel.querySelector(".split-panel-toggle");
    panel.querySelector(".split-panel-field-threshold-inline").hidden = !splitState.trimEdges;
    const ready = splitActive();
    toggle.classList.toggle("split-panel-toggle-on", splitState.enabled);
    toggle.setAttribute("aria-checked", String(splitState.enabled));
    panel.querySelector(".split-panel-body").classList.toggle("split-panel-body-disabled", !splitState.enabled);
    panel.querySelector(".split-panel-params").classList.toggle("split-panel-params-disabled", !ready);
    const sections = [...panel.querySelectorAll(".split-panel-section")];
    for (const [index, section] of sections.entries()) {
      if (index === 0) continue;
      section.classList.toggle("split-panel-section-disabled", !ready);
    }
    for (const [slug, key] of SPLIT_FIELDS) {
      const input = panel.querySelector(`.split-drag-${slug} input`);
      if (!input) continue;
      input.disabled = !ready && key !== "rows" && key !== "cols";
      if (document.activeElement !== input) input.value = String(splitState[key]);
    }
    for (const row of panel.querySelectorAll(".split-panel-checkbox-row")) {
      const checkbox = row.querySelector(".split-panel-checkbox");
      if (!checkbox) continue;
      const label = row.textContent;
      const key = label.includes("丢弃空白帧") ? "dropEmpty" : label.includes("保留不完整帧") ? "keepPartial" : label.includes("透明边缘") ? "trimEdges" : null;
      if (!key) continue;
      const checked = Boolean(splitState[key]);
      row.setAttribute("aria-checked", String(checked));
      row.setAttribute("aria-disabled", String(!ready));
      row.tabIndex = ready ? 0 : -1;
      checkbox.classList.toggle("split-panel-checkbox-checked", checked);
      checkbox.innerHTML = checked ? '<uni-view data-v-75e6ef07 class="split-panel-checkbox-icon fp-icon-check"></uni-view>' : "";
    }
    for (const item of panel.querySelectorAll(".split-panel-ordered-row .seg-item")) {
      const active = item.textContent.includes("列优先") === splitState.columnFirst;
      item.setAttribute("aria-pressed", String(active));
      item.setAttribute("aria-disabled", String(!ready));
      item.tabIndex = ready ? 0 : -1;
      item.classList.toggle("seg-item-active", active);
      item.querySelector(".seg-item-text")?.classList.toggle("seg-item-text-active", active);
    }
  }

  /** 按当前行/列/间距/边距把原图切成多帧 */
  function sliceAtlas(refresh = renderImported) {
    clearTimeout(splitTimer);
    splitTimer = null;
    if (!atlasSource) return;
    atlasSource.dirty = false;
    const { sources, originalInfo } = atlasSource;
    const baseName = (atlasSource.fileName || "atlas").replace(/\.[a-z0-9]+$/i, "");
    const cells = splitActive() ? sliceAtlasGrid(sources, splitState) : [];
    // Reuse the extractor's decisions so a discarded tile never gets a playback number.
    atlasSource.numbers = new Map(cells.map(({ index }, order) => [index, order + 1]));
    const sliced = cells.map(({ canvas, index }, workspaceOrder) => ({
      ...createFrame({ canvas, width: canvas.width, height: canvas.height, originalIndex: workspaceOrder }),
      fileName: `${baseName}-${String(index + 1).padStart(4, "0")}.png`,
      workspaceOrder,
    }));
    atlasSource.empty = splitActive() && sliced.length === 0;
    if (!sliced.length) {
      frames = atlasSource.originalFrames;
      workspaceOrder = frames.length;
      projectInfo = originalInfo;
      if (!splitActive()) splitState.result = false;
      refresh();
      return;
    }
    frames = sliced;
    workspaceOrder = sliced.length;
    projectInfo = {
      source: {
        ...originalInfo.source,
        sourceType: "atlas",
      },
    };
    refresh();
  }

  /** 绑定切割面板：开关、数值输入、排列顺序与丢空帧 */
  function bindAtlasSplit(refreshPreview) {
    const panel = stepContent?.querySelector(".sheet-split-panel");
    if (!panel) return;
    const toggle = panel.querySelector(".split-panel-toggle");
    const trim = panel.querySelector(".split-panel-trim-row");
    trim.insertAdjacentHTML("beforeend", `
      <div class="split-panel-field split-panel-field-threshold-inline" data-v-75e6ef07 hidden>
        <span class="split-panel-field-label" data-v-75e6ef07>阈值</span>
        <div class="split-drag-splitTrimThreshold fp-drag-input-hint" data-v-75e6ef07 data-min="0" data-max="254" data-step="1">
          <uni-input class="split-panel-input" data-v-75e6ef07>
            <input class="uni-input-input" type="number" min="0" max="254" aria-label="透明边缘阈值">
          </uni-input>
        </div>
      </div>`);
    bindButton(toggle, () => {
      if (!atlasSource) return;
      splitState.enabled = !splitState.enabled;
      applySplitState();
      sliceAtlas(refreshPreview);
    }, "启用图集切割");
    toggle.setAttribute("role", "switch");

    // In result mode defer expensive extraction until Refresh or Next. In source mode
    // keep the overlay live, without rebuilding the controls under a captured pointer.
    const updateSplit = (defer = false) => {
      clearTimeout(splitTimer);
      splitTimer = null;
      if (splitState.result && splitActive()) {
        atlasSource.dirty = true;
        atlasSource.empty = false;
        refreshPreview();
        return;
      }
      if (!defer || !splitActive()) return sliceAtlas(refreshPreview);
      splitTimer = setTimeout(() => {
        splitTimer = null;
        if (panel.isConnected && splitState.enabled) sliceAtlas(refreshPreview);
      }, 220);
    };
    for (const [slug, key] of SPLIT_FIELDS) {
      const wrapper = panel.querySelector(`.split-drag-${slug}`);
      const input = wrapper?.querySelector("input");
      if (!input) continue;
      function setValue(value) {
        if (value === splitState[key]) return;
        const wasReady = splitActive();
        splitState[key] = value;
        if (wasReady !== splitActive()) applySplitState();
        if (splitState.enabled) updateSplit(true);
      }
      input.addEventListener("input", () => {
        const min = Number(wrapper.dataset.min);
        const max = Number(wrapper.dataset.max);
        setValue(Math.max(min, Math.min(max, Math.round(Number(input.value)) || 0)));
      });
      input.addEventListener("blur", () => { input.value = String(splitState[key]); });
      bindNumberScrub(wrapper, input, {
        read: () => splitState[key],
        change: setValue,
        commit: () => {
          if (splitTimer !== null && panel.isConnected && splitState.enabled) sliceAtlas(refreshPreview);
        },
      });
    }

    for (const item of panel.querySelectorAll(".split-panel-ordered-row .seg-item")) {
      bindButton(item, () => {
        if (!splitActive()) return;
        const columnFirst = item.textContent.includes("列优先");
        if (columnFirst === splitState.columnFirst) return;
        splitState.columnFirst = columnFirst;
        applySplitState();
        updateSplit();
      });
    }

    for (const row of panel.querySelectorAll(".split-panel-checkbox-row")) {
      const checkbox = row.querySelector(".split-panel-checkbox");
      if (!checkbox) continue;
      const label = row.textContent;
      const key = label.includes("丢弃空白帧") ? "dropEmpty" : label.includes("保留不完整帧") ? "keepPartial" : label.includes("透明边缘") ? "trimEdges" : null;
      if (!key) continue;
      bindButton(row, () => {
        if (!splitActive()) return;
        splitState[key] = !splitState[key];
        applySplitState();
        updateSplit();
      });
      row.setAttribute("role", "checkbox");
    }

    applySplitState();
  }

  /**
   * 导入素材。
   * @param {File[]} files
   * @param {{ append?: boolean, projectOnly?: boolean, handle?: FileSystemFileHandle, renderAfterAppend?: () => Promise<void>,
   *           insertAt?: { uid: string, after: boolean } }} options
   */
  async function importFiles(files,
                             { append = false, projectOnly = false, handle, renderAfterAppend = renderStep2, insertAt } = {}) {
    if (!files?.length) return;
    root.querySelector(".intake-image-error")?.remove();
    intakeTask?.abort();
    const task = new AbortController();
    intakeTask = task;
    const { signal } = task;
    try {
      const includesProject = files.some(({ name }) => /\.(html|fphtml|fpproj)$/i.test(name));
      if (append && files.length === 1 && includesProject) {
        globalThis.alert?.("这是工程文件，请使用「打开工程」");
        return;
      }
      const mayNeedRoute = files.some((file) => isVideoFile(file) || isZipFile(file)) || (includesProject && !append);
      const route = mayNeedRoute && !projectOnly
        ? await classifyMediaFiles(files, { projectEnabled: !append })
        : null;
      signal.throwIfAborted();
      if (projectOnly || route?.route === ROUTE_PROJECT) {
        const project = await openProjectFile(route?.firstFile ?? files[0]);
        signal.throwIfAborted();
        highlightAnchor = null;
        atlasSource = null;
        splitState.enabled = false;
        projectInfo = {
          projectId: project.projectId,
          handle,
          savedName: handle?.name.replace(/\.fp\.html$/i, ""),
          step3: project.step3,
          archiveSource: project.archiveSource,
          source: project.source,
        };
        // Older projects can restart sourceIndex at zero for each imported file.
        // Only infer labels for missing or repeated originals, never from sorted positions of copies.
        const used = new Set();
        workspaceOrder = project.frames.reduce((max, frame) => Math.max(max, frame.originalIndex + 1), 0);
        frames = project.frames.map((frame) => {
          if (frame.organizerBlank || frame.copyIndex) return { ...frame, workspaceOrder: workspaceOrder++ };
          let index = frame.originalIndex;
          if (index < 0 || used.has(index)) index = workspaceOrder++;
          used.add(index);
          return { ...frame, originalIndex: index, workspaceOrder: index };
        });
        restoreGlobalLayers(project.workspaceGlobalLayers);
        renderImported();
        return;
      }

      const fitTo = append && frames.length ? { width: frames[0].width, height: frames[0].height } : null;
      const video = route?.route === ROUTE_VIDEO
        ? await chooseVideoOptions(root, route.firstFile, signal, { inline: !append })
        : undefined;
      if (video === null) return;
      signal.throwIfAborted();
      const decoded = await decodeIntake(
        files, { video, fitTo, keepRefitSource: Boolean(fitTo), signal }, task, route?.route === ROUTE_ZIP,
      );
      signal.throwIfAborted();
      // 单帧文件沿用原文件名。ZIP 图片和图集帧的名称由包内条目决定。
      if (decoded.sourceType !== ROUTE_ZIP && decoded.sourceType !== "atlas") {
        const framesPerFile = new Map();
        for (const frame of decoded.frames) {
          const key = frame.blob?.name ?? "";
          framesPerFile.set(key, (framesPerFile.get(key) ?? 0) + 1);
        }
        for (const frame of decoded.frames) {
          const key = frame.blob?.name ?? "";
          if (key && framesPerFile.get(key) === 1) frame.name = key;
        }
      }
      const width = fitTo?.width ?? Math.max(...decoded.frames.map((frame) => frame.width));
      const height = fitTo?.height ?? Math.max(...decoded.frames.map((frame) => frame.height));
      if (!append) workspaceOrder = 0;
      const incoming = decoded.frames.map((item) => {
        const refit = item.width !== width || item.height !== height;
        let canvas = item.canvas;
        if (refit) {
          canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const offset = centerOffset(item.width, item.height, width, height);
          canvas.getContext("2d").drawImage(item.canvas, offset.x, offset.y);
        }
        return {
          ...createFrame({ ...item, canvas, width, height, originalIndex: workspaceOrder }),
          fileName: item.name,
          organizerUnnumbered: decoded.sourceType === ROUTE_IMAGE && decoded.frames.length === 1,
          refitSource: item.refitSource ?? (refit ? item.canvas : null),
          workspaceOrder: workspaceOrder++,
        };
      });
      if (append) {
        const context = frames.map(editableArchive).find(Boolean)?.context;
        const layers = context?.layers;
        if (context) {
          for (const frame of incoming) {
            signal.throwIfAborted();
            frame.archiveEdit = await prepareArchiveRaster(frame.canvas, context);
          }
          if (layers !== context.layers) throw new Error("导入期间工程图层已更改，请重新导入");
        }
        signal.throwIfAborted();
        if (fitTo && (fitTo.width !== frames[0]?.width || fitTo.height !== frames[0]?.height)) {
          throw new Error("导入期间画布尺寸已更改，请重新导入");
        }
        // 解码期间允许整理现有帧，按目标帧 UID 重新定位插入位置。
        const anchorIndex = insertAt ? frames.findIndex(({ uid }) => uid === insertAt.uid) : -1;
        const insertion = anchorIndex < 0 ? frames.length : anchorIndex + Number(insertAt.after);
        frames = [...frames.slice(0, insertion), ...incoming, ...frames.slice(insertion)];
      } else frames = incoming;
      if (!append) {
        highlightAnchor = null;
        restoreGlobalLayers();
        Object.assign(splitState, {
          result: false,
          enabled: false,
          rows: 1,
          cols: 1,
          padH: 0,
          padV: 0,
          borderTop: 0,
          borderBottom: 0,
          borderLeft: 0,
          borderRight: 0,
          offsetX: 0,
          offsetY: 0,
          columnFirst: false,
          dropEmpty: true,
          keepPartial: false,
          trimEdges: false,
          trimThreshold: 0,
        });
        projectInfo = {
          mismatchCount: decoded.frames.filter((item) => item.width !== width || item.height !== height).length,
          source: {
            fileName: decoded.fileName,
            sourceType: decoded.sourceType,
            originalWidth: width,
            originalHeight: height,
          },
        };
        const canSplit = decoded.sourceType === ROUTE_IMAGE || decoded.sourceType === ROUTE_ZIP;
        atlasSource = canSplit ? {
          sources: decoded.frames.map(({ canvas }) => canvas),
          fileName: decoded.frames[0].blob?.name || files[0]?.name || "atlas",
          originalFrames: frames,
          originalInfo: projectInfo,
        } : null;
        renderImported();
      } else await renderAfterAppend();
    } catch (error) {
      if (signal.aborted) return;
      if (error.code === "IMAGE_LOAD_FAILED" && !append) {
        const toast = document.createElement("div");
        toast.className = "intake-image-error";
        toast.setAttribute("role", "alert");
        toast.textContent = "图片加载失败";
        root.append(toast);
        setTimeout(() => toast.remove(), 2000);
        return;
      }
      console.error("[intake] 导入失败", error);
      globalThis.alert?.(`导入失败: ${error.message}`);
    } finally {
      if (intakeTask === task) intakeTask = null;
    }
  }

  // 供验收脚本以传统 input 方式塞文件
  root.addEventListener("fp-import-files", (event) => {
    const files = event.detail?.files;
    if (files?.length) importFiles([...files]);
  });

  let refreshFrameStage;
  /** 同一组页头操作出现在编辑、整理和导出页；提交成功后刷新原来的视图。 */
  function bindFrameActions(refresh) {
    refreshFrameStage = () => exportStage && !root.querySelector(".step2-tabbar") ? renderStep3(true) : refresh();
    const adjust = root.querySelector(".canvas-res-adjust");
    const importButton = root.querySelector(".step2-header-import");
    const busy = () => root.querySelector(".export-actions-divider .btn-primary")?.dataset.busy === "1";
    bindButton(importButton, async () => {
      if (busy()) return;
      // During a tab transition the old header may be replaced while the picker is open.
      const workspace = frames;
      const files = await pickFiles();
      if (files.length && workspace === frames && root.querySelector(".step2-header-import") && !busy()) {
        await importFiles(files, { append: true, renderAfterAppend: refreshFrameStage });
      }
    });
    if (!frames.length) {
      adjust?.classList.add("canvas-res-adjust-disabled");
      adjust?.setAttribute("aria-disabled", "true");
      return;
    }
    bindButton(adjust, () => {
      if (!busy() && !root.querySelector(".editor-overlay")) openCanvasSizePanel(refreshFrameStage);
    });
  }

  function bindEditStage(cells, signal, revealActiveFrame) {
    const stage = root.querySelector(".studio-edit-stage");
    if (!stage) return;
    const canvas = stage.querySelector("canvas");
    const context = canvas.getContext("2d");
    const previous = stage.querySelector('[data-edit-preview="previous"]');
    const next = stage.querySelector('[data-edit-preview="next"]');
    const play = stage.querySelector('[data-edit-preview="play"]');
    const strip = root.querySelector(".edit-grid-scroll");
    let animation = null;
    let activeCell = null;
    let deadline = 0;
    let durations;
    let cycle;

    function stop() {
      if (animation !== null) cancelAnimationFrame(animation);
      animation = null;
      play.textContent = "▶";
      play.setAttribute("aria-label", "播放预览");
      play.setAttribute("aria-pressed", "false");
    }
    function paint(index, reveal = true) {
      currentEditFrame = Math.max(0, Math.min(frames.length - 1, index));
      const frame = frames[currentEditFrame];
      if (!frame) return;
      const source = withGlobalLayers(frame.canvas);
      const scale = Math.min(1, 640 / Math.max(source.width, source.height));
      const width = Math.max(1, Math.round(source.width * scale));
      const height = Math.max(1, Math.round(source.height * scale));
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      context.clearRect(0, 0, width, height);
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      stage.querySelector(".studio-edit-index").textContent = "#" + String(currentEditFrame + 1).padStart(3, "0");
      stage.querySelector(".studio-edit-position").textContent = `第 ${currentEditFrame + 1} / ${frames.length} 帧`;
      root.querySelector('[data-preview-fact="size"]').textContent = `${source.width} × ${source.height} px`;
      root.querySelector('[data-preview-fact="included"]').textContent = frame.selected === false ? "未入工作集" : "已入工作集";
      const selectedCell = cells[currentEditFrame];
      if (activeCell !== selectedCell) {
        activeCell?.classList.remove("studio-current-frame");
        selectedCell?.classList.add("studio-current-frame");
        activeCell = selectedCell;
        if (reveal && strip && activeCell) {
          // Move only the filmstrip; never pull the entire page away from the preview.
          const viewport = strip.getBoundingClientRect();
          const cell = activeCell.getBoundingClientRect();
          const left = viewport.left + strip.clientLeft;
          const right = left + strip.clientWidth;
          if (cell.left < left) strip.scrollLeft += cell.left - left;
          else if (cell.right > right) strip.scrollLeft += cell.right - right;
        }
      }
      previous.disabled = currentEditFrame === 0;
      next.disabled = currentEditFrame === frames.length - 1;
    }
    function tick(now) {
      if (!stage.isConnected || stage.closest("[inert]") || root.querySelector(".editor-overlay")) return stop();
      if (now >= deadline) {
        // Catch up on the timeline after a long frame or backgrounding, then paint once.
        deadline += Math.floor((now - deadline) / cycle) * cycle;
        let index = currentEditFrame;
        do {
          index = (index + 1) % durations.length;
          deadline += durations[index];
        } while (now >= deadline);
        if (index !== currentEditFrame) paint(index);
      }
      animation = requestAnimationFrame(tick);
    }
    previous.addEventListener("click", () => { stop(); paint(currentEditFrame - 1); }, { signal });
    next.addEventListener("click", () => { stop(); paint(currentEditFrame + 1); }, { signal });
    play.addEventListener("click", () => {
      if (animation !== null) return stop();
      durations = frames.map(({ duration }) => Number.isFinite(duration) && duration > 0 ? Math.max(1, duration) : 100);
      cycle = durations.reduce((total, duration) => total + duration, 0);
      deadline = performance.now() + durations[currentEditFrame];
      play.textContent = "Ⅱ";
      play.setAttribute("aria-label", "暂停预览");
      play.setAttribute("aria-pressed", "true");
      animation = requestAnimationFrame(tick);
    }, { signal });
    play.disabled = frames.length < 2;
    signal.addEventListener("abort", stop, { once: true });
    bindButton(root.querySelector(".edit-empty-hint-clickable"), () => { stop(); return openEditor(currentEditFrame); });
    // Stage navigation restores the browsing position. Frame changes still follow the active cell.
    paint(currentEditFrame, revealActiveFrame);
  }


  async function renderStep2(previous, { revealActiveFrame = false } = {}) {
    const enteringEditor = !root.querySelector(".edit-grid-scroll");
    clearInterval(organizerPlayTimer);
    organizerPlayTimer = null;
    closeGlobalLayerPanel();
    const [pageTemplate2, step2Template, cellTemplate] = await Promise.all([
      loadTemplate("page2.template.html"),
      loadTemplate("step2.template.html"),
      loadTemplate("cell.template.html"),
    ]);
    ensureGlobalLayers();
    const thumbnails = organizerThumbnails(frames, cellTemplate, (frame) => withGlobalLayers(frame.canvas), previous);
    // Fixed-width groups let the browser skip offscreen layout without removing any
    // frame controls or changing the filmstrip's scroll and keyboard order.
    const groupSize = 12;
    let cells = "";
    for (let start = 0; start < frames.length; start += groupSize) {
      const end = Math.min(start + groupSize, frames.length);
      cells += `<div class="studio-edit-strip-group" style="--edit-group-size:${end - start}">`;
      for (let index = start; index < end; index++) {
        const frame = frames[index];
        const label = organizerLabel(frame);
        const edited = Boolean(editableArchive(frame)?.operations.length);
        cells += fill(thumbnails.cellTemplate, {
          frameNumber: label ? `<span class="frame-number-inline">${escapeHtml(label)}</span>` : "",
          frameUid: escapeHtml(frame.uid),
          frameIndex: index,
          framePosition: index + 1,
          editStatusClass: edited ? " edit-icon-done" : "",
          editStatus: edited ? "✔" : "●",
        });
      }
      cells += "</div>";
    }
    const width = frames[0].canvas.width;
    const height = frames[0].canvas.height;
    renderWorkbench(pageTemplate2, "edit", {
      frameCount: frames.length,
      step2Content: fill(step2Template, { cells }),
      canvasSize: `${width}×${height}`,
      canvasSizeSpaced: `${width} × ${height}`,
    });
    bindHeader();
    bindCompletedSteps();
    const editScroll = root.querySelector(".edit-grid-scroll");
    const editCells = editScroll.querySelectorAll(".edit-cell");
    if (gridScroll.editLeft) editScroll.scrollLeft = gridScroll.editLeft;
    if (gridScroll.edit) editScroll.scrollTop = gridScroll.edit;
    organizerBindings = new AbortController();
    const { signal } = organizerBindings;
    editScroll.addEventListener("click", (event) => {
      const cell = event.target.closest(".edit-cell");
      if (cell) void openEditor(Number(cell.dataset.index));
    }, { signal });
    editScroll.addEventListener("keydown", (event) => {
      if (!event.target.matches(".edit-cell") || !["Enter", " "].includes(event.key)) return;
      event.preventDefault();
      if (!event.repeat) event.target.click();
    }, { signal });
    editThumbnails = thumbnails;
    tabThumbnails = thumbnails.cache;
    thumbnails.observe(editCells, signal);
    bindFrameActions(renderStep2);
    bindButton(root.querySelector(".edit-section-actions .btn-text"), () => renderStep2Organize(navigationCache()));
    bindEditStage(editCells, signal, revealActiveFrame);
    // 底栏「全局图层」：点开/收起图层列表
    const layerTrigger = root.querySelector(".step2-bottom-actions .layer-panel-trigger");
    layerTrigger?.addEventListener("click", (event) => {
      event.stopPropagation();
      if (globalPanelEl) closeGlobalLayerPanel();
      else openGlobalLayerPanel(event.currentTarget.closest(".layer-panel-anchor") ?? event.currentTarget);
    });
    // 点面板外部收起；有待应用改动时由遮罩挡住，保持打开
    if (!root.__fpLayerOutsideClick) {
      root.__fpLayerOutsideClick = (event) => {
        if (!globalPanelEl || globalPending) return;
        // 行内点击会重建列表，target 可能已脱离文档，因此按事件派发时的路径判断
        const path = event.composedPath?.() ?? [];
        if (path.some((node) => node instanceof Element && node.classList.contains("glp-anchor"))) return;
        closeGlobalLayerPanel();
      };
      document.addEventListener("click", root.__fpLayerOutsideClick);
    }
    syncGlobalLayerTrigger();
    // 「整理」页签直接切到整理页
    for (const tab of root.querySelectorAll(".step2-tabbar-item")) {
      if (!tab.textContent.includes("整理")) continue;
      tab.addEventListener("click", () => {
        if (!tab.classList.contains("step2-tabbar-item-active")) void renderStep2Organize(navigationCache());
      });
    }
    // 编辑页签底部的「下一步」进入整理页签
    root.querySelector(".step2-bottom-actions .btn-primary")?.addEventListener("click", () => renderStep2Organize(navigationCache()));
    // Reset only once the new page and preview are ready, so the touch viewport
    // resets against the editor, not the soon-to-be-removed intake card.
    if (enteringEditor && !exportStage) window.scrollTo({ top: 0, behavior: "instant" });
  }


  function openCanvasSizePanel(refresh) {
    root.querySelector(".crf-overlay")?.remove();
    const baseWidth = frames[0].canvas.width;
    const baseHeight = frames[0].canvas.height;
    const detected = detectCanvasCornerFill(exportableFrames()[0]?.canvas ?? frames[0].canvas);
    const state = {
      width: baseWidth,
      height: baseHeight,
      algorithm: "smooth",
      scaleX: 100,
      scaleY: 100,
      offsetX: 0,
      offsetY: 0,
      keepRatio: true,
      syncScale: true,
      fill: detected.strategy === "solid" ? "solid" : "transparent",
      fillColor: detected.color || "#00C800",
      frame: 0,
      playing: false,
      playbackSpeed: 250,
    };
    let playTimer = null;

    const maxSide = 8192;
    const offsetBound = (axis) => {
      const [target, source, scale] = axis === "x"
        ? [state.width, baseWidth, state.scaleX]
        : [state.height, baseHeight, state.scaleY];
      return Math.round((target + Math.round(source * scale / 100)) / 2);
    };
    const maxScale = () => Math.min(2000, 10 * Math.ceil(
      Math.max(300, 120 * Math.max(state.width / baseWidth, state.height / baseHeight)) / 10,
    ));
    const stepFor = (span) => Math.max(1, Math.round(span / 500));
    function clampOffsets() {
      const x = offsetBound("x"), y = offsetBound("y");
      state.offsetX = Math.max(-x, Math.min(x, state.offsetX));
      state.offsetY = Math.max(-y, Math.min(y, state.offsetY));
    }
    const fillOptions = () => {
      if (state.fill === "transparent") return { strategy: "transparent" };
      if (state.fill === "edge") return { strategy: "edge" };
      return { strategy: "solid", color: state.fillColor };
    };
    // 缩放百分比按原图像素计算，偏移量叠加在居中位置之上
    const drawOptionsFor = (sourceWidth, sourceHeight, targetWidth, targetHeight) => {
      const scaleX = state.scaleX / 100;
      const scaleY = state.scaleY / 100;
      return {
        mode: "fit",
        scaleX,
        scaleY,
        offset: {
          x: Math.round((targetWidth - sourceWidth * scaleX) / 2) + state.offsetX,
          y: Math.round((targetHeight - sourceHeight * scaleY) / 2) - state.offsetY,
        },
        fill: fillOptions(),
      };
    };

    const sliderRow = (role, label) => `
      <uni-view class="crf-slider-row" data-v-edb53b29="">
        <uni-text class="crf-slider-label" data-v-edb53b29=""><span>${label}</span></uni-text>
        <uni-text class="crf-range-text" data-v-edb53b29=""><span data-role="${role}-min">1%</span></uni-text>
        <uni-slider class="crf-slider" data-v-edb53b29="" data-slider="${role}">
          <div class="uni-slider-wrapper"><div class="uni-slider-tap-area"><div class="uni-slider-handle-wrapper">
            <div class="uni-slider-handle" style="left: 0%;"></div>
            <div class="uni-slider-thumb" style="width: 28px; height: 28px; margin-left: -14px; margin-top: -14px; left: 0%;"></div>
            <div class="uni-slider-track" style="width: 0%; background-color: rgb(0, 122, 255);"></div>
          </div></div></div>
          <span class="uni-slider-value" style="display: none;"></span>
        </uni-slider>
        <uni-text class="crf-range-text" data-v-edb53b29=""><span data-role="${role}-max">300%</span></uni-text>
        <uni-view class="crf-input-wrap fp-drag-input-hint" data-v-edb53b29="">
          <uni-input class="crf-number-input" data-v-edb53b29=""><div class="uni-input-wrapper"><input type="number" class="uni-input-input" data-role="${role}-input" /></div></uni-input>
        </uni-view>
        <uni-text class="crf-unit" data-v-edb53b29=""><span data-role="${role}-unit">${role.startsWith("scale") ? "%" : "px"}</span></uni-text>
      </uni-view>`;

    const dialog = document.createElement("uni-view");
    dialog.className = "crf-overlay";
    dialog.setAttribute("data-v-edb53b29", "");
    dialog.innerHTML = `
      <uni-view class="crf-mask" data-v-edb53b29=""></uni-view>
      <uni-view class="crf-card" data-v-edb53b29="">
        <uni-view class="crf-header" data-v-edb53b29="">
          <uni-text class="crf-title" data-v-edb53b29=""><span>调整画布分辨率</span></uni-text>
          <uni-view class="crf-close" data-v-edb53b29=""><uni-view class="crf-close-icon fp-icon-close" data-v-edb53b29=""></uni-view></uni-view>
        </uni-view>
        <uni-view class="crf-warn-block" data-v-edb53b29="">
          <uni-view class="crf-warn-row" data-v-edb53b29="">
            <uni-text class="crf-warn-icon" data-v-edb53b29=""><span>⚠️</span></uni-text>
            <uni-text class="crf-warn-text crf-warn-text-strong" data-v-edb53b29=""><span>本操作将会合并全部图层，已编辑内容会固化为图像，并清理所有编辑历史，不可回退。是否继续？</span></uni-text>
          </uni-view>
        </uni-view>
        <uni-view class="crf-body" data-v-edb53b29="">
          <uni-scroll-view class="crf-settings" data-v-edb53b29="">
            <div class="uni-scroll-view"><div class="uni-scroll-view" style="overflow: hidden auto;"><div class="uni-scroll-view-content">
              <uni-view class="crf-settings-inner" data-v-edb53b29="">
                <uni-view class="crf-section" data-v-edb53b29="">
                  <uni-text class="crf-section-header" data-v-edb53b29=""><span>新画布尺寸</span></uni-text>
                  <uni-view class="crf-size-line" data-v-edb53b29="">
                    <uni-view class="crf-size-input-wrap fp-drag-input-hint" data-v-edb53b29="">
                      <uni-input class="crf-size-input" data-v-edb53b29="" aria-label="宽"><div class="uni-input-wrapper"><input type="number" class="uni-input-input" data-role="width" /></div></uni-input>
                    </uni-view>
                    <uni-text class="crf-size-x" data-v-edb53b29=""><span>×</span></uni-text>
                    <uni-view class="crf-size-input-wrap fp-drag-input-hint" data-v-edb53b29="">
                      <uni-input class="crf-size-input" data-v-edb53b29="" aria-label="高"><div class="uni-input-wrapper"><input type="number" class="uni-input-input" data-role="height" /></div></uni-input>
                    </uni-view>
                    <uni-view class="crf-inline-check" data-v-edb53b29="" data-role="keep-ratio">
                      <uni-view class="crf-check-box checkbox-checked" data-v-edb53b29=""><uni-view class="checkbox-icon fp-icon-check" data-v-edb53b29=""></uni-view></uni-view>
                      <uni-text class="crf-inline-check-text" data-v-edb53b29=""><span>保持宽高比</span></uni-text>
                    </uni-view>
                  </uni-view>
                  <uni-view class="crf-field-note" data-role="size-note" data-v-edb53b29=""></uni-view>
                </uni-view>
                <uni-view class="crf-section crf-section-row" data-v-edb53b29="">
                  <uni-text class="crf-inline-label" data-v-edb53b29=""><span>缩放算法:</span></uni-text>
                  <uni-view class="seg-control seg-control-equal" data-v-edb53b29="">
                    <uni-view class="seg-item seg-item-active" data-v-edb53b29="" data-algorithm="smooth" title="通用模式，缩小时更平滑，减少锯齿（多步降采样）"><uni-text class="seg-item-text seg-item-text-active" data-v-edb53b29=""><span>平滑缩放</span></uni-text></uni-view>
                    <uni-view class="seg-item" data-v-edb53b29="" data-algorithm="pixel" title="像素画/Sprite 专用，放大后保持锐利方块边缘（Nearest Neighbor）"><uni-text class="seg-item-text" data-v-edb53b29=""><span>像素风格</span></uni-text></uni-view>
                  </uni-view>
                </uni-view>
                <uni-view class="crf-section" data-v-edb53b29="">
                  <uni-text class="crf-section-header" data-v-edb53b29=""><span>缩放</span></uni-text>
                  <uni-view class="crf-compact-row" data-v-edb53b29="">
                    <uni-view class="crf-quick-btn" data-v-edb53b29="" data-role="scale-100">100%</uni-view>
                    <uni-view class="crf-quick-btn" data-v-edb53b29="" data-role="scale-cover">铺满画面</uni-view>
                    <uni-view class="crf-inline-check crf-inline-check-end" data-v-edb53b29="" data-role="sync-scale">
                      <uni-view class="crf-check-box checkbox-checked" data-v-edb53b29=""><uni-view class="checkbox-icon fp-icon-check" data-v-edb53b29=""></uni-view></uni-view>
                      <uni-text class="crf-inline-check-text" data-v-edb53b29=""><span>同步缩放</span></uni-text>
                    </uni-view>
                  </uni-view>
                  <uni-view class="fp-slider-pair" data-v-edb53b29="">
                    ${sliderRow("scale-x", "水平")}
                    ${sliderRow("scale-y", "垂直")}
                  </uni-view>
                </uni-view>
                <uni-view class="crf-section" data-v-edb53b29="">
                  <uni-text class="crf-section-header" data-v-edb53b29=""><span>画面偏移</span></uni-text>
                  <uni-view class="fp-slider-pair" data-v-edb53b29="">
                    ${sliderRow("offset-x", "水平")}
                    ${sliderRow("offset-y", "垂直")}
                  </uni-view>
                </uni-view>
                <uni-view class="crf-section" data-v-edb53b29="">
                  <uni-text class="crf-section-header" data-v-edb53b29=""><span>填充方式</span></uni-text>
                  <uni-view class="crf-chips" data-v-edb53b29="">
                    <uni-view class="crf-chip${state.fill === "solid" ? " crf-chip-active" : ""}" data-v-edb53b29="" data-fill="solid"><uni-text class="crf-chip-text${state.fill === "solid" ? " crf-chip-text-active" : ""}" data-v-edb53b29=""><span>纯色</span></uni-text></uni-view>
                    <uni-view class="crf-chip${state.fill === "transparent" ? " crf-chip-active" : ""}" data-v-edb53b29="" data-fill="transparent"><uni-text class="crf-chip-text${state.fill === "transparent" ? " crf-chip-text-active" : ""}" data-v-edb53b29=""><span>透明</span></uni-text></uni-view>
                    <uni-view class="crf-chip${state.fill === "edge" ? " crf-chip-active" : ""}" data-v-edb53b29="" data-fill="edge"><uni-text class="crf-chip-text${state.fill === "edge" ? " crf-chip-text-active" : ""}" data-v-edb53b29=""><span>边缘延伸</span></uni-text></uni-view>
                  </uni-view>
                  <uni-view class="crf-color-row" data-v-edb53b29="" data-role="fill-color-row" style="${state.fill === "solid" ? "" : "display:none;"}">
                    <uni-view class="color-preview-box color-preview-clickable" data-v-edb53b29="" data-role="fill-preview" style="background-color: ${state.fillColor};"></uni-view>
                    <uni-text class="color-hex-text" data-v-edb53b29=""><span data-role="fill-hex">${state.fillColor.toUpperCase()}</span></uni-text>
                    <input type="color" data-role="fill-color" value="${state.fillColor}" style="position:absolute;width:0;height:0;opacity:0;" />
                  </uni-view>
                </uni-view>
              </uni-view>
            </div></div></div>
          </uni-scroll-view>
          <uni-view class="crf-preview" data-v-edb53b29="">
            <uni-view class="crf-preview-title-row" data-v-edb53b29="">
              <uni-text class="crf-preview-title" data-v-edb53b29=""><span>预览</span></uni-text>
              <uni-text class="crf-preview-meta" data-v-edb53b29=""><span data-role="preview-meta"></span></uni-text>
            </uni-view>
            <uni-view class="crf-preview-wrap" data-v-edb53b29="">
              <uni-view class="crf-canvas-stack" data-v-edb53b29="">
                <uni-view class="crf-canvas-slot" data-v-edb53b29=""><canvas class="crf-preview-canvas"></canvas></uni-view>
                <uni-view class="fp-canvas-frame-inner fp-canvas-frame crf-frame-overlay" data-v-edb53b29="">
                  <uni-view class="fp-canvas-frame-corner fp-canvas-frame-corner-tl" data-v-edb53b29=""></uni-view>
                  <uni-view class="fp-canvas-frame-corner fp-canvas-frame-corner-tr" data-v-edb53b29=""></uni-view>
                  <uni-view class="fp-canvas-frame-corner fp-canvas-frame-corner-bl" data-v-edb53b29=""></uni-view>
                  <uni-view class="fp-canvas-frame-corner fp-canvas-frame-corner-br" data-v-edb53b29=""></uni-view>
                </uni-view>
              </uni-view>
            </uni-view>
            <uni-view class="crf-player" data-v-edb53b29="">
              <uni-view class="crf-player-nav" data-v-edb53b29="">
                <uni-view class="crf-nav-btn" data-v-edb53b29="" data-role="prev"><uni-view class="crf-nav-icon fp-icon-triangle-left" data-v-edb53b29=""></uni-view></uni-view>
                <uni-text class="crf-frame-label" data-v-edb53b29=""><span>第</span></uni-text>
                <uni-view class="crf-frame-input-wrap" data-v-edb53b29=""><uni-input class="crf-frame-input" data-v-edb53b29=""><div class="uni-input-wrapper"><input type="number" class="uni-input-input" data-role="frame" /></div></uni-input></uni-view>
                <uni-text class="crf-frame-label" data-v-edb53b29=""><span data-role="frame-total"></span></uni-text>
                <uni-view class="crf-nav-btn" data-v-edb53b29="" data-role="next"><uni-view class="crf-nav-icon fp-icon-triangle-right" data-v-edb53b29=""></uni-view></uni-view>
                <uni-slider class="crf-frame-slider" data-v-edb53b29="" data-slider="frame">
                  <div class="uni-slider-wrapper"><div class="uni-slider-tap-area"><div class="uni-slider-handle-wrapper">
                    <div class="uni-slider-handle" style="left: 0%;"></div>
                    <div class="uni-slider-thumb" style="width: 28px; height: 28px; margin-left: -14px; margin-top: -14px; left: 0%;"></div>
                    <div class="uni-slider-track" style="width: 0%; background-color: rgb(0, 122, 255);"></div>
                  </div></div></div>
                </uni-slider>
                <uni-view class="crf-play-btn" data-v-edb53b29="" data-role="play"><uni-view class="play-icon-root" data-v-92c22fe6=""><uni-view class="play-icon-triangle" data-v-92c22fe6=""></uni-view></uni-view></uni-view>
              </uni-view>
              <uni-view class="crf-speed-row" data-v-edb53b29="">
                <uni-text class="crf-speed-label" data-v-edb53b29=""><span>播放速度</span></uni-text>
                <uni-text class="crf-speed-edge" data-v-edb53b29=""><span>慢</span></uni-text>
                <uni-slider class="crf-speed-slider" data-v-edb53b29="" data-slider="speed">
                  <div class="uni-slider-wrapper"><div class="uni-slider-tap-area"><div class="uni-slider-handle-wrapper">
                    <div class="uni-slider-handle" style="left: 33.3333%;"></div>
                    <div class="uni-slider-thumb" style="width: 28px; height: 28px; margin-left: -14px; margin-top: -14px; left: 33.3333%;"></div>
                    <div class="uni-slider-track" style="width: 33.3333%; background-color: rgb(0, 122, 255);"></div>
                  </div></div></div>
                </uni-slider>
                <uni-text class="crf-speed-edge" data-v-edb53b29=""><span>快</span></uni-text>
              </uni-view>
            </uni-view>
          </uni-view>
        </uni-view>
        <uni-view class="crf-footer" data-v-edb53b29="">
          <uni-view class="crf-footer-left" data-v-edb53b29=""><uni-view class="crf-btn crf-btn-quiet" data-v-edb53b29="" data-role="reset"><uni-text class="crf-btn-text" data-v-edb53b29=""><span>重置</span></uni-text></uni-view></uni-view>
          <uni-view class="crf-footer-right" data-v-edb53b29="">
            <uni-view class="crf-btn crf-btn-cancel" data-v-edb53b29="" data-role="cancel"><uni-text class="crf-btn-text" data-v-edb53b29=""><span>取消</span></uni-text></uni-view>
            <uni-view class="crf-btn crf-btn-apply" data-v-edb53b29="" data-role="apply"><uni-text class="crf-btn-text crf-btn-text-apply" data-v-edb53b29=""><span>应用</span></uni-text></uni-view>
          </uni-view>
        </uni-view>
      </uni-view>`;
    root.appendChild(dialog);

    const find = (selector) => dialog.querySelector(selector);
    const widthInput = find('[data-role="width"]');
    const heightInput = find('[data-role="height"]');
    const sizeNote = find('[data-role="size-note"]');
    const previewCanvas = find(".crf-preview-canvas");
    const frameInput = find('[data-role="frame"]');
    const frameTotal = find('[data-role="frame-total"]');
    const frameSlider = find('[data-slider="frame"]');
    if (frames.length < 2) frameSlider.remove();
    const setFrameSlider = frames.length > 1
      ? previewSlider(frameSlider, "预览帧", 0, frames.length - 1, 1, goToFrame)
      : null;
    const speedSlider = find('[data-slider="speed"]');
    const setSpeedSlider = previewSlider(speedSlider, "播放速度", 50, 500, 10, (value) => {
      state.playbackSpeed = value;
    });
    setSpeedSlider(state.playbackSpeed);

    /** 同步滑块的把手、圆点与轨道位置 */
    function setSliderVisual(slider, ratio) {
      if (!slider) return;
      const percent = `${(Math.min(1, Math.max(0, ratio)) * 100).toFixed(4)}%`;
      const handle = slider.querySelector(".uni-slider-handle");
      const thumb = slider.querySelector(".uni-slider-thumb");
      const track = slider.querySelector(".uni-slider-track");
      if (handle) handle.style.left = percent;
      if (thumb) thumb.style.left = percent;
      if (track) track.style.width = percent;
    }

    /** 绑定滑块的点击与拖动；value 由调用方写入状态 */
    function bindSlider(role, getRange, set) {
      const slider = find(`[data-slider="${role}"]`);
      if (!slider) return;
      let dragging = false;
      const apply = (clientX) => {
        const area = slider.querySelector(".uni-slider-tap-area") || slider;
        const rect = area.getBoundingClientRect();
        if (!rect.width) return;
        const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
        const { min, max } = getRange();
        set(min + ratio * (max - min));
      };
      slider.addEventListener("pointerdown", (event) => {
        if (!event.isPrimary || event.button !== 0) return;
        dragging = true;
        event.preventDefault();
        slider.setPointerCapture?.(event.pointerId);
        apply(event.clientX);
      });
      slider.addEventListener("pointermove", (event) => {
        if (dragging) apply(event.clientX);
      });
      const stop = () => {
        dragging = false;
      };
      slider.addEventListener("pointerup", stop);
      slider.addEventListener("pointercancel", stop);
      return slider;
    }

    function syncScaleUI() {
      const limit = maxScale();
      for (const [axis, role] of [["x", "scale-x"], ["y", "scale-y"]]) {
        const value = axis === "x" ? state.scaleX : state.scaleY;
        const slider = find(`[data-slider="${role}"]`);
        setSliderVisual(slider, (value - 1) / (limit - 1));
        const input = find(`[data-role="${role}-input"]`);
        if (input) input.value = String(value);
        const minLabel = find(`[data-role="${role}-min"]`);
        const maxLabel = find(`[data-role="${role}-max"]`);
        if (minLabel) minLabel.textContent = "1%";
        if (maxLabel) maxLabel.textContent = `${limit}%`;
      }
      for (const [axis, role] of [["x", "offset-x"], ["y", "offset-y"]]) {
        const bound = offsetBound(axis);
        const value = axis === "x" ? state.offsetX : state.offsetY;
        const slider = find(`[data-slider="${role}"]`);
        setSliderVisual(slider, (value + bound) / (bound * 2 || 1));
        const input = find(`[data-role="${role}-input"]`);
        if (input) input.value = String(value);
        const minLabel = find(`[data-role="${role}-min"]`);
        const maxLabel = find(`[data-role="${role}-max"]`);
        if (minLabel) minLabel.textContent = String(-bound);
        if (maxLabel) maxLabel.textContent = String(bound);
      }
    }

    function syncSizeUI() {
      widthInput.value = String(state.width);
      heightInput.value = String(state.height);
      const meta = find('[data-role="preview-meta"]');
      if (meta) meta.textContent = `${state.width} × ${state.height}`;
      sizeNote.textContent =
        state.width === baseWidth && state.height === baseHeight
          ? "参数与当前画面一致，本次操作只会固化图层与编辑历史"
          : `将从 ${baseWidth}×${baseHeight} 调整为 ${state.width}×${state.height}`;
      syncScaleUI();
    }

    function updateScale(axis, value) {
      const clamped = Math.max(1, Math.min(maxScale(), Math.round(value)));
      if (state.syncScale) {
        state.scaleX = clamped;
        state.scaleY = clamped;
      } else if (axis === "x") state.scaleX = clamped;
      else state.scaleY = clamped;
      clampOffsets();
      syncScaleUI();
      drawPreview();
    }

    function updateOffset(axis, value) {
      const bound = offsetBound(axis);
      const clamped = Math.max(-bound, Math.min(bound, Math.round(value)));
      if (axis === "x") state.offsetX = clamped;
      else state.offsetY = clamped;
      syncScaleUI();
      drawPreview();
    }

    function updateSize(axis, value) {
      const next = Math.max(1, Math.min(maxSide, Math.round(Number(value) || 0)));
      if (axis === "width") {
        state.width = next;
        if (state.keepRatio) state.height = Math.max(1, Math.round((next * baseHeight) / baseWidth));
      } else {
        state.height = next;
        if (state.keepRatio) state.width = Math.max(1, Math.round((next * baseWidth) / baseHeight));
      }
      state.scaleX = Math.min(state.scaleX, maxScale());
      state.scaleY = Math.min(state.scaleY, maxScale());
      clampOffsets();
      syncSizeUI();
      drawPreview();
    }

    /** 预览画布显示尺寸按容器等比缩放，实际像素保持目标画布大小 */
    function fitPreviewCanvas() {
      if (!previewCanvas) return;
      const wrap = find(".crf-preview-wrap");
      if (!wrap) return;
      const fit = Math.min(
        Math.max(64, wrap.clientWidth - 24) / state.width,
        Math.max(64, wrap.clientHeight - 24) / state.height,
      );
      previewCanvas.style.width = `${Math.max(1, Math.round(state.width * fit))}px`;
      previewCanvas.style.height = `${Math.max(1, Math.round(state.height * fit))}px`;
    }

    function syncFrameUI() {
      state.frame = Math.max(0, Math.min(frames.length - 1, state.frame));
      if (frameInput) frameInput.value = String(state.frame + 1);
      if (frameTotal) frameTotal.textContent = `/${frames.length}帧`;
      setFrameSlider?.(state.frame);
    }

    function syncPlayIcon() {
      const icon = find(".crf-play-btn .play-icon-root");
      if (!icon) return;
      icon.innerHTML = state.playing
        ? '<uni-view data-v-92c22fe6="" class="play-icon-pause"><uni-view data-v-92c22fe6="" class="play-icon-bar"></uni-view><uni-view data-v-92c22fe6="" class="play-icon-bar"></uni-view></uni-view>'
        : '<uni-view data-v-92c22fe6="" class="play-icon-triangle"></uni-view>';
    }

    function stopPlayback() {
      if (playTimer !== null) clearTimeout(playTimer);
      playTimer = null;
      state.playing = false;
      syncPlayIcon();
    }

    function drawPreview() {
      if (!previewCanvas) return;
      const frame = frames[state.frame] ?? frames[0];
      if (!frame) return;
      previewCanvas.width = state.width;
      previewCanvas.height = state.height;
      fitPreviewCanvas();
      const source = withGlobalLayers(frame.canvas);
      drawResizedImage(
        previewCanvas.getContext("2d"),
        source,
        state.width,
        state.height,
        state.algorithm,
        drawOptionsFor(source.width, source.height, state.width, state.height),
      );
      syncFrameUI();
    }

    function bindNumericField(input, read, change, bounds) {
      input.addEventListener("change", () => change(input.value));
      bindNumberScrub(input.closest(".fp-drag-input-hint"), input, {
        read,
        change,
        range: () => {
          const { min, max } = bounds();
          return { min, max, step: stepFor(max - min) };
        },
      });
    }

    const sizeRange = () => ({ min: 1, max: maxSide });
    bindNumericField(widthInput, () => state.width, (value) => updateSize("width", value), sizeRange);
    bindNumericField(heightInput, () => state.height, (value) => updateSize("height", value), sizeRange);

    // 保持宽高比 / 同步缩放
    find('[data-role="keep-ratio"]')?.addEventListener("click", () => {
      state.keepRatio = !state.keepRatio;
      find('[data-role="keep-ratio"] .crf-check-box')?.classList.toggle("checkbox-checked", state.keepRatio);
    });
    find('[data-role="sync-scale"]')?.addEventListener("click", () => {
      state.syncScale = !state.syncScale;
      find('[data-role="sync-scale"] .crf-check-box')?.classList.toggle("checkbox-checked", state.syncScale);
    });

    // 缩放算法
    for (const item of dialog.querySelectorAll("[data-algorithm]")) {
      item.addEventListener("click", () => {
        state.algorithm = item.dataset.algorithm;
        for (const other of dialog.querySelectorAll("[data-algorithm]")) {
          const active = other === item;
          other.classList.toggle("seg-item-active", active);
          other.querySelector(".seg-item-text")?.classList.toggle("seg-item-text-active", active);
        }
        drawPreview();
      });
    }

    // 缩放/偏移滑块与数字输入
    const scaleRange = () => ({ min: 1, max: maxScale() });
    for (const [axis, suffix] of [["x", "X"], ["y", "Y"]]) {
      const offsetRange = () => ({ min: -offsetBound(axis), max: offsetBound(axis) });
      const setScale = (value) => updateScale(axis, value);
      const setOffset = (value) => updateOffset(axis, value);
      bindSlider(`scale-${axis}`, scaleRange, setScale);
      bindSlider(`offset-${axis}`, offsetRange, setOffset);
      bindNumericField(find(`[data-role="scale-${axis}-input"]`), () => state[`scale${suffix}`], setScale, scaleRange);
      bindNumericField(find(`[data-role="offset-${axis}-input"]`), () => state[`offset${suffix}`], setOffset, offsetRange);
    }

    // 快捷缩放
    find('[data-role="scale-100"]')?.addEventListener("click", () => {
      state.scaleX = 100;
      state.scaleY = 100;
      clampOffsets();
      syncScaleUI();
      drawPreview();
    });
    find('[data-role="scale-cover"]')?.addEventListener("click", () => {
      const frame = frames[state.frame] ?? frames[0];
      if (!frame) return;
      const cover = Math.min(maxScale(), Math.max(1, Math.round(Math.max(state.width / frame.canvas.width, state.height / frame.canvas.height) * 100)));
      state.scaleX = cover;
      state.scaleY = cover;
      clampOffsets();
      syncScaleUI();
      drawPreview();
    });

    // 填充方式
    for (const chip of dialog.querySelectorAll("[data-fill]")) {
      chip.addEventListener("click", () => {
        state.fill = chip.dataset.fill;
        for (const other of dialog.querySelectorAll("[data-fill]")) {
          const active = other === chip;
          other.classList.toggle("crf-chip-active", active);
          other.querySelector(".crf-chip-text")?.classList.toggle("crf-chip-text-active", active);
        }
        const colorRow = find('[data-role="fill-color-row"]');
        if (colorRow) colorRow.style.display = state.fill === "solid" ? "" : "none";
        drawPreview();
      });
    }
    const colorInput = find('[data-role="fill-color"]');
    find('[data-role="fill-preview"]')?.addEventListener("click", () => colorInput?.click());
    colorInput?.addEventListener("input", () => {
      state.fillColor = colorInput.value;
      const preview = find('[data-role="fill-preview"]');
      if (preview) preview.style.backgroundColor = state.fillColor;
      const hex = find('[data-role="fill-hex"]');
      if (hex) hex.textContent = state.fillColor.toUpperCase();
      drawPreview();
    });

    // Manual frame navigation stops playback and clamps at the first/last frame.
    function goToFrame(index) {
      stopPlayback();
      state.frame = Math.max(0, Math.min(frames.length - 1, Math.round(index)));
      drawPreview();
    }
    find('[data-role="prev"]')?.addEventListener("click", () => goToFrame(state.frame - 1));
    find('[data-role="next"]')?.addEventListener("click", () => goToFrame(state.frame + 1));
    frameInput?.addEventListener("change", () => {
      const value = Number(frameInput.value);
      if (Number.isFinite(value)) goToFrame(value - 1);
    });
    function queuePlayback() {
      playTimer = setTimeout(() => {
        state.frame = (state.frame + 1) % frames.length;
        drawPreview();
        if (state.playing) queuePlayback();
      }, 550 - state.playbackSpeed);
    }
    find('[data-role="play"]')?.addEventListener("click", () => {
      if (state.playing) {
        stopPlayback();
        return;
      }
      state.playing = true;
      syncPlayIcon();
      queuePlayback();
    });

    // 关闭与重置
    function onDialogKeydown(event) {
      if (event.key === "Escape") closeDialog();
    }
    function closeDialog() {
      stopPlayback();
      dialog.remove();
      window.removeEventListener("resize", fitPreviewCanvas);
      document.removeEventListener("keydown", onDialogKeydown);
    }
    document.addEventListener("keydown", onDialogKeydown);
    find(".crf-close")?.addEventListener("click", closeDialog);
    find(".crf-mask")?.addEventListener("click", closeDialog);
    find('[data-role="cancel"]')?.addEventListener("click", closeDialog);
    find('[data-role="reset"]')?.addEventListener("click", () => {
      Object.assign(state, {
        width: baseWidth,
        height: baseHeight,
        algorithm: "smooth",
        scaleX: 100,
        scaleY: 100,
        offsetX: 0,
        offsetY: 0,
        fill: detected.strategy === "solid" ? "solid" : "transparent",
        fillColor: detected.color || "#00C800",
      });
      for (const item of dialog.querySelectorAll("[data-algorithm]")) {
        const active = item.dataset.algorithm === "smooth";
        item.classList.toggle("seg-item-active", active);
        if (item.matches("button")) item.setAttribute("aria-pressed", String(active));
        item.querySelector(".seg-item-text")?.classList.toggle("seg-item-text-active", active);
      }
      for (const chip of dialog.querySelectorAll("[data-fill]")) {
        const active = chip.dataset.fill === state.fill;
        chip.classList.toggle("crf-chip-active", active);
        chip.querySelector(".crf-chip-text")?.classList.toggle("crf-chip-text-active", active);
      }
      const colorRow = find('[data-role="fill-color-row"]');
      if (colorRow) colorRow.style.display = state.fill === "solid" ? "" : "none";
      const preview = find('[data-role="fill-preview"]');
      if (preview) preview.style.backgroundColor = state.fillColor;
      const hex = find('[data-role="fill-hex"]');
      if (hex) hex.textContent = state.fillColor.toUpperCase();
      syncSizeUI();
      drawPreview();
    });

    find('[data-role="apply"]')?.addEventListener("click", () => {
      try {
        frames = refitFrameCanvases(frames, state.width, state.height, {
          algorithm: state.algorithm,
          sample: exportableFrames()[0]?.canvas,
          draw: drawOptionsFor(baseWidth, baseHeight, state.width, state.height),
        });
        const source = {
          ...projectInfo?.source,
          originalWidth: state.width,
          originalHeight: state.height,
        };
        projectInfo = { ...projectInfo, source, refitted: true };
      } catch (error) {
        globalThis.alert(`调整画布失败：${error.message}`);
        return;
      }
      closeDialog();
      void refresh();
    });

    syncSizeUI();
    drawPreview();
    window.addEventListener("resize", fitPreviewCanvas);
    requestAnimationFrame(fitPreviewCanvas);
  }

  /** 打开画布编辑器；关闭后按帧画布重渲染，保证缩略图是最新内容 */
  async function openEditor(index) {
    const page = root.querySelector("uni-view.page");
    if (!page) return;
    // 首次进入编辑器前留一份原图，供整理页「原始画面」展示
    const target = frames[index];
    currentEditFrame = index;
    if (target && !target.originalCanvas) {
      const snapshot = document.createElement("canvas");
      snapshot.width = target.canvas.width;
      snapshot.height = target.canvas.height;
      snapshot.getContext("2d").drawImage(target.canvas, 0, 0);
      target.originalCanvas = snapshot;
    }
    root.querySelector(".canvas-res-adjust")?.classList.add("canvas-res-adjust-disabled");
    await mountFrameEditor({
      page, frames, index,
      retainedFrames: () => deletionUndo?.previous ?? [],
      onFramesChange(next) {
        frames = next;
        deletionUndo = null;
      },
      onClose: ({ uid, index: lastIndex }) => {
        const finalIndex = frames.findIndex((frame) => frame.uid === uid);
        currentEditFrame = finalIndex >= 0 ? finalIndex : lastIndex;
        return renderStep2(undefined, { revealActiveFrame: true });
      },
    });
  }

  function openFrameRefit(frame) {
    if (!frame.refitSource || frame.selected === false || root.querySelector(".fp-frame-refit-dialog[open]")) return;
    const archive = editableArchive(frame);
    const hasEdits = Boolean(archive?.operations.length);
    if (hasEdits && !globalThis.confirm("重新适配会固化当前画面并清除该帧的编辑历史，确认继续？")) return;
    const source = hasEdits ? frame.canvas : frame.refitSource;
    const dialog = document.createElement("dialog");
    dialog.className = "fp-frame-refit-dialog";
    dialog.setAttribute("aria-label", "重新适配画面");
    dialog.innerHTML = `<form method="dialog">
      <h2>重新适配画面</h2>
      <label>适配方式 <select name="mode"><option value="fit">等比缩放</option><option value="stretch">拉伸</option></select></label>
      <label>缩放算法 <select name="algorithm"><option value="smooth">平滑</option><option value="pixel">像素</option></select></label>
      <canvas aria-label="适配预览" style="display:block;max-width:min(70vw,480px);max-height:45vh;margin:12px auto"></canvas>
      <p role="status" hidden></p>
      <button type="button">取消</button>
      <button type="submit">应用</button>
    </form>`;
    const form = dialog.querySelector("form");
    const preview = dialog.querySelector("canvas");
    preview.width = frame.canvas.width;
    preview.height = frame.canvas.height;
    const modeInput = form.elements.mode;
    const algorithmInput = form.elements.algorithm;
    modeInput.value = frame.refitOptions?.mode ?? "fit";
    algorithmInput.value = frame.refitOptions?.algorithm ?? "smooth";
    const status = form.querySelector('[role="status"]');
    const applyButton = form.querySelector('button[type="submit"]');
    let applying = false;
    function drawPreview() {
      const drawn = drawResizedImage(preview.getContext("2d"), source, preview.width, preview.height, algorithmInput.value, {
        mode: modeInput.value,
        fill: { strategy: "transparent" },
      });
      status.hidden = drawn;
      status.textContent = drawn ? "" : "无法适配当前帧";
      applyButton.disabled = applying || !drawn;
    }
    form.addEventListener("change", drawPreview);
    form.querySelector('button[type="button"]').addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => dialog.remove());
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (applyButton.disabled || !frames.includes(frame)) return;
      applying = true;
      applyButton.disabled = true;
      const nextOptions = { mode: modeInput.value, algorithm: algorithmInput.value };
      const nextCanvas = document.createElement("canvas");
      nextCanvas.width = preview.width;
      nextCanvas.height = preview.height;
      nextCanvas.getContext("2d").drawImage(preview, 0, 0);
      const layers = archive?.context.layers;
      try {
        const nextArchive = archive ? await prepareArchiveRaster(nextCanvas, archive.context) : null;
        if (!dialog.open || !frames.includes(frame)) return;
        if (layers !== archive?.context.layers) throw new Error("工程图层已更改，请重新适配");
        frame.canvas = nextCanvas;
        frame.archiveEdit = nextArchive;
        frame.refitSource = source;
        frame.refitOptions = nextOptions;
        dialog.close();
        await renderStep2Organize();
      } catch (error) {
        if (!dialog.open) return;
        status.hidden = false;
        status.textContent = error.message;
        applying = false;
        applyButton.disabled = false;
      }
    });
    root.appendChild(dialog);
    drawPreview();
    dialog.showModal();
  }


  async function renderStep2Organize(previous) {
    const enteringOrganizer = !root.querySelector(".organize-split");
    // A grid refresh must not resume a paused animation or jump back to the first frame.
    const resumePlayback = enteringOrganizer || Boolean(organizerPlayTimer);
    const previousPosition = Number(root.querySelector(".preview-frame-slider")?.ariaValueNow) || 1;
    if (deletionUndo?.remaining !== frames) deletionUndo = null;
    clearInterval(organizerPlayTimer);
    organizerPlayTimer = null;
    closeGlobalLayerPanel();
    ensureGlobalLayers();
    const [pageTemplate4, organizeTemplate, cellTemplate, addCellTemplate, markerTemplate] = await Promise.all([
      loadTemplate("page4.template.html"),
      loadTemplate("step2-organize.template.html"),
      loadTemplate("organize-cell.template.html"),
      loadTemplate("organize-add-cell.template.html"),
      loadTemplate("organize-marker.template.html"),
    ]);
    const canvas = (frames[0] ?? deletionUndo?.previous[0])?.canvas;
    const canvasSize = canvas ? `${canvas.width}×${canvas.height}` : "—";
    const canvasSizeSpaced = canvas ? `${canvas.width} × ${canvas.height}` : "—";
    // 被编辑过的帧才有 originalCanvas；没编辑过的帧两种模式看到的是同一张图
    // 全局图层始终叠加在最上层（导出时同样），不随「展示」切换消失
    let globalPreviewScratch;
    const displayCanvas = (frame) => {
      const source = organizerDisplay === "original" && frame.originalCanvas ? frame.originalCanvas : frame.canvas;
      if (!globalLayers.some(hasGlobalLayerContent)) return source;
      // Keep the same two compositing passes, but do not allocate a full-size
      // intermediate canvas on every playback tick or thumbnail paint.
      globalPreviewScratch ??= document.createElement("canvas");
      return compositeGlobalLayers(source, globalLayers, globalPreviewScratch);
    };
    const thumbnails = organizerThumbnails(frames, cellTemplate, displayCanvas, previous);
    // Keep the whole grid's scroll geometry, focus order and drag targets, but
    // don't lay out controls for every offscreen frame on the entry click.
    const deferControls = frames.length > 72;
    const controls = document.createDocumentFragment();
    let shell = thumbnails.cellTemplate;
    if (deferControls) {
      const template = document.createElement("template");
      template.innerHTML = shell;
      for (const control of template.content.querySelectorAll(".check-icon, .frame-delete-btn, .frame-edit-btn")) {
        controls.append(control);
      }
      shell = template.innerHTML;
    }
    const cells = frames
      .map((frame, index) =>
        fill(shell, {
          frameNumber: organizerLabel(frame),
          frameUid: escapeHtml(frame.uid),
          frameIndex: index,
          framePosition: index + 1,
        }),
      )
      .join("");
    const content = fill(organizeTemplate, {
      cells: cells + addCellTemplate,
      canvasSize,
      canvasSizeSpaced,
      workSetCount: exportableFrames().length,
      totalCount: frames.length,
      previewUrl: frames.length ? thumbnails.urlFor(0) : "",
    });
    renderWorkbench(pageTemplate4, "organize", {
      frameCount: frames.length,
      step2OrganizeContent: content,
      canvasSizeSpaced,
    });
    bindHeader();
    bindCompletedSteps();
    organizerBindings = new AbortController();
    const { signal } = organizerBindings;
    if (enteringOrganizer && !exportStage) window.scrollTo({ top: 0, behavior: "instant" });
    root.querySelector(".step3-grid-scroll").scrollTop = gridScroll.organize;
    bindFrameActions(renderStep2Organize);

    // 「编辑」页签直接切回编辑页
    for (const tab of root.querySelectorAll(".step2-tabbar-item")) {
      if (!tab.textContent.includes("编辑")) continue;
      if (!frames.length) {
        tab.setAttribute("aria-disabled", "true");
        continue;
      }
      tab.addEventListener("click", () => {
        if (!tab.classList.contains("step2-tabbar-item-active")) void renderStep2(navigationCache());
      });
    }
    const countLabel = root.querySelector(".selected-count-inline span");
    // 「展示」切换：编辑画面 / 原始画面
    for (const option of root.querySelectorAll(".thumbnail-display-option")) {
      const original = option.textContent.includes("原始画面");
      option.classList.toggle("thumbnail-display-option-active", (organizerDisplay === "original") === original);
      option.addEventListener("click", () => {
        const next = original ? "original" : "edited";
        if (next === organizerDisplay) return;
        organizerDisplay = next;
        void renderStep2Organize();
      });
    }
    const nextButton = root.querySelector(".step2-bottom-actions .btn-primary");
    const cellsByIndex = [...root.querySelectorAll(".thumbnail-cell")];
    tabThumbnails = thumbnails.cache;
    const toolbar = [...root.querySelectorAll(".toolbar-btn")];
    const byTitle = (prefix) => toolbar.find((button) => button.title.startsWith(prefix));
    const worksetButton = byTitle("将所有选中的帧");
    const reductionButton = byTitle("在被选中的范围内");
    const copyButton = byTitle("复制选中帧");
    const removeButton = byTitle("删除当前选中的帧");
    const purgeButton = byTitle("删除未加入工作集的帧");
    const originalOrderButton = byTitle("按视频原顺序还原");
    const reverseOrderButton = byTitle("将当前帧序列顺序翻转");
    const duplicate = byTitle("在工作集中查找冗余帧");
    const jump = byTitle("在工作集中查找与前后");
    const loopButton = byTitle("基于自相似矩阵");
    const thresholdInput = root.querySelector('.organize-toolbar input[type="number"], .toolbar-row input[type="number"]');
    let analyzing = false;

    const nameOrderButton = document.createElement("button");
    nameOrderButton.type = "button";
    nameOrderButton.className = "toolbar-btn";
    nameOrderButton.textContent = "按文件名排序";
    originalOrderButton?.after(nameOrderButton);
    const undoDeleteButton = document.createElement("button");
    undoDeleteButton.type = "button";
    undoDeleteButton.className = "toolbar-btn";
    undoDeleteButton.textContent = "撤销删除";
    purgeButton?.after(undoDeleteButton);
    let layerBusy = false;
    function newLayerButton(text, title) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "toolbar-btn";
      button.textContent = text;
      button.title = title;
      return button;
    }
    const convertButton = newLayerButton("转为图层", "把选中帧的画面转为覆盖所有帧的全局图层（源帧移出工作集）");
    const undoLayers = newLayerButton("撤回图层修改", "撤回最近一次转为图层");
    const redoLayers = newLayerButton("重做图层修改", "重做刚撤回的转为图层");
    for (const button of [undoLayers, redoLayers]) {
      button.classList.add("fp-layer-history-btn");
      button.hidden = true;
    }
    const layerStatus = document.createElement("output");
    layerStatus.className = "fp-layer-task-status";
    layerStatus.setAttribute("aria-live", "polite");
    layerStatus.hidden = true;
    undoDeleteButton.after(convertButton, undoLayers, redoLayers, layerStatus);
    const frameMatchesShelf = (frame) => organizerFilter === "all" ||
      (organizerFilter === "included") === (frame.selected !== false);
    const shelf = mountOrganizerShelf(root, worksetButton, [copyButton, removeButton, undoDeleteButton], signal, (filter) => {
      organizerFilter = filter;
      root.querySelector(".step3-grid-scroll").scrollTop = 0;
      syncControls();
    });

    async function runLayerTask(work, successMessage) {
      if (layerBusy) return;
      const startFrames = frames;
      const current = () => convertButton.isConnected && frames === startFrames;
      layerBusy = true;
      layerStatus.hidden = false;
      layerStatus.textContent = "正在应用图层修改…";
      syncControls();
      try {
        if (await work(startFrames, current) && current()) {
          await renderStep2Organize();
          if (successMessage) feedback(successMessage);
        }
      } catch (error) {
        if (current()) {
          console.error("[organizer] 图层操作失败", error);
          globalThis.alert?.(error.message);
        }
      } finally {
        layerBusy = false;
        if (current()) {
          layerStatus.hidden = true;
          syncControls();
        }
      }
    }

    convertButton.addEventListener("click", () => {
      if (!frames.some((frame) => frame.selected !== false && !frame.highlighted)) {
        feedback("转化后工作集将为空，请至少保留一帧");
        return;
      }
      const sources = frames.filter((frame) => frame.highlighted);
      void runLayerTask((allFrames, current) => convertFramesToLayers(allFrames, sources, current),
        `已转为 ${sources.length} 个图层`);
    });
    undoLayers.addEventListener("click", () => void runLayerTask((allFrames, current) =>
      changeFrameLayerHistory(allFrames, "undo", current)));
    redoLayers.addEventListener("click", () => void runLayerTask((allFrames, current) =>
      changeFrameLayerHistory(allFrames, "redo", current)));

    function enabled(button, yes) {
      if (!button) return;
      button.classList.toggle("toolbar-btn-disabled", !yes);
      button.setAttribute("aria-disabled", String(!yes));
    }

    const cellPaintState = cellsByIndex.map((cell) => ({
      check: cell.querySelector(".check-icon"),
      text: cell.querySelector(".check-text"),
      visible: true,
      highlighted: false,
      included: true,
      controlsMounted: false,
    }));

    function mountCellControls(cell) {
      const index = Number(cell.dataset.index);
      const state = cellPaintState[index];
      if (state.controlsMounted) return;
      state.controlsMounted = true;
      const frame = frames[index];
      if (deferControls) {
        const fragment = controls.cloneNode(true);
        const edit = fragment.querySelector(".frame-edit-btn");
        edit.setAttribute("aria-label", `编辑第 ${index + 1} 帧`);
        state.check = fragment.querySelector(".check-icon");
        state.text = fragment.querySelector(".check-text");
        if (!state.included) {
          state.check.classList.remove("check-icon-checked");
          state.text.hidden = true;
        }
        cell.append(fragment);
      }
      if (frame.refitSource) cell.querySelector(".frame-delete-btn")?.insertAdjacentHTML("beforebegin", markerTemplate);
      if (frame.tagColor) paintTag(cell, frame.tagColor);
    }

    function syncControls({ highlightOnly = false } = {}) {
      if (!highlightOnly) syncPreviewFrames();
      const selected = previewFrames.length;
      for (const [index, cell] of cellsByIndex.entries()) {
        const frame = frames[index];
        const state = cellPaintState[index];
        if (!highlightOnly) {
          const visible = frameMatchesShelf(frame);
          if (state.visible !== visible) {
            state.visible = visible;
            cell.hidden = !visible;
          }
          if (!visible) {
            frame.highlighted = false;
            if (highlightAnchor === frame.uid) highlightAnchor = null;
          }
          const included = frame.selected !== false;
          if (state.included !== included) {
            state.included = included;
            cell.classList.toggle("cell-dimmed", !included);
            if (state.text) state.text.hidden = !included;
            state.check?.classList.toggle("check-icon-checked", included);
          }
        }
        const highlighted = Boolean(frame.highlighted);
        if (state.highlighted !== highlighted) {
          state.highlighted = highlighted;
          cell.classList.toggle("cell-highlighted", highlighted);
        }
      }
      const workset = resolveWorksetToggleAction(frames);
      shelf.sync(organizerFilter, frames.length, selected, workset.count);
      const candidates = filterSelectedFrames(frames, workset.count > 0).length;
      if (!highlightOnly) {
        if (countLabel) {
          const text = `已加入工作集: ${selected} / ${frames.length} 帧`;
          if (countLabel.textContent !== text) countLabel.textContent = text;
        }
        nextButton?.setAttribute("aria-disabled", String(selected === 0));
        updateWorkbenchNav();
      }
      const label = worksetButton?.querySelector(".toolbar-btn-text span");
      if (label) label.textContent = workset.action === "remove" ? "🚫 移出工作集" : workset.count ? "✓ 加入工作集" : "加入工作集";
      const tagEnabled = frames.some((frame) => frame.highlighted);
      tagWrapper?.classList.toggle("frame-tag-wrapper-disabled", !tagEnabled);
      tagButton?.classList.toggle("frame-tag-btn-disabled", !tagEnabled);
      enabled(worksetButton, workset.count > 0);
      enabled(copyButton, workset.count > 0);
      enabled(removeButton, workset.count > 0);
      enabled(purgeButton, selected < frames.length);
      enabled(originalOrderButton, frames.length > 1);
      enabled(reverseOrderButton, frames.length > 1);
      nameOrderButton.disabled = frames.length < 2;
      undoDeleteButton.disabled = deletionUndo?.remaining !== frames;
      undoDeleteButton.hidden = undoDeleteButton.disabled;
      const layerHistory = frameLayerHistory(frames);
      convertButton.disabled = layerBusy || !tagEnabled;
      undoLayers.hidden = !layerHistory.undo;
      undoLayers.disabled = layerBusy || !layerHistory.undo;
      redoLayers.hidden = !layerHistory.redo;
      redoLayers.disabled = layerBusy || !layerHistory.redo;
      enabled(reductionButton, candidates >= 2);
      enabled(duplicate, selected >= 3 && !analyzing);
      enabled(jump, selected >= 3 && !analyzing);
      enabled(loopButton, selected >= 2 && !analyzing);
    }

    function bindAction(button, action) {
      button?.addEventListener("click", () => {
        if (button.getAttribute("aria-disabled") !== "true") void action();
      });
    }

    function toggleWorkset() {
      const { action } = resolveWorksetToggleAction(frames);
      if (action === "noop") return;
      frames.forEach((frame) => {
        if (frame.highlighted) frame.selected = action === "add";
      });
      syncControls();
    }

    async function removeFrames(kind, single) {
      const removed = new Set(frames.filter((frame) => {
        if (kind === "single") return frame === single;
        if (kind === "excluded") return frame.selected === false;
        return frame.highlighted;
      }));
      if (!removed.size || !await confirmOrganizerDeletion(root, kind, removed.size, frames.length, signal)) return;
      if (signal.aborted) return;
      const remaining = frames.filter((frame) => !removed.has(frame));
      deletionUndo = { remaining, previous: frames, highlightAnchor };
      frames = remaining;
      if (!frames.some(({ uid }) => uid === highlightAnchor)) highlightAnchor = null;
      await renderStep2Organize();
    }

    function feedback(message) {
      if (!root.querySelector(".organize-split")) return;
      root.querySelector(".fp-organize-message")?.remove();
      const notice = document.createElement("output");
      notice.className = "fp-organize-message";
      notice.setAttribute("aria-live", "polite");
      notice.textContent = message;
      root.append(notice);
      setTimeout(() => notice.remove(), 1800);
    }

    async function duplicateHighlighted() {
      const count = frames.filter((frame) => frame.highlighted).length;
      const lastCopy = new Map();
      for (const { originalIndex, copyIndex } of frames) {
        if (copyIndex) lastCopy.set(originalIndex, Math.max(copyIndex, lastCopy.get(originalIndex) ?? 0));
      }
      highlightAnchor = null;
      frames = frames.flatMap((frame) => {
        if (!frame.highlighted) return [frame];
        const copy = cloneFrame(frame, "-copy");
        copy.workspaceOrder = workspaceOrder++;
        if (frame.organizerUnnumbered) copy.organizerUnnumbered = true;
        else if (frame.organizerBlank) copy.organizerBlank = true;
        else {
          copy.copyIndex = (lastCopy.get(frame.originalIndex) ?? 0) + 1;
          lastCopy.set(frame.originalIndex, copy.copyIndex);
        }
        frame.highlighted = false;
        highlightAnchor ??= copy.uid;
        return [frame, copy];
      });
      await renderStep2Organize();
      feedback(`已复制 ${count} 帧`);
    }

    // ---------- 缩略图拖拽排序及文件插入 ----------

    const grid = root.querySelector(".thumbnail-grid");
    const dropMarker = document.createElement("span");
    dropMarker.setAttribute("aria-hidden", "true");
    dropMarker.style.cssText = "position:fixed;width:2px;background:#3b82f6;z-index:10;pointer-events:none";
    function findDropAnchor(event) {
      const pointed = document.elementFromPoint(event.clientX, event.clientY)?.closest(".thumbnail-cell");
      if (!pointed || !grid.contains(pointed)) return null;
      const index = Number(pointed.dataset.index);
      const anchor = frames[index];
      if (!anchor) return null;
      const rect = pointed.getBoundingClientRect();
      return { uid: anchor.uid, after: event.clientX >= rect.left + rect.width / 2, rect };
    }
    grid?.addEventListener("dragover", (event) => {
      const transfer = event.dataTransfer;
      if (!transfer || !Array.from(transfer.types).includes("Files")) return;
      event.preventDefault();
      transfer.dropEffect = "copy";
      const anchor = findDropAnchor(event);
      const rect = anchor?.rect ?? cellsByIndex.at(-1)?.getBoundingClientRect();
      if (!rect) return;
      dropMarker.style.left = `${anchor?.after === false ? rect.left : rect.right}px`;
      dropMarker.style.top = `${rect.top}px`;
      dropMarker.style.height = `${rect.height}px`;
      if (!dropMarker.isConnected) grid.appendChild(dropMarker);
    });
    grid?.addEventListener("dragleave", (event) => {
      if (!event.relatedTarget || !grid.contains(event.relatedTarget)) dropMarker.remove();
    });
    grid?.addEventListener("drop", (event) => {
      dropMarker.remove();
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (!files.length) return;
      event.preventDefault();
      const insertAt = findDropAnchor(event);
      void importFiles(files, { append: true, renderAfterAppend: renderStep2Organize, insertAt });
    });
    function renderReorderedFrames(ordered) {
      // Frame identity and composite pixels survive a pure reorder. Re-key
      // only already encoded thumbnails, retaining their LRU priority.
      const { cache } = thumbnails;
      const positions = new Map(ordered.map((frame, index) => [frame, index]));
      const recent = new Map();
      let size = 0;
      if (!globalPending) for (const [index, url] of cache.recent) {
        const next = positions.get(cache.frames[index]);
        if (next === undefined) continue;
        recent.set(next, url);
        size += url.length;
      }
      frames = ordered;
      return renderStep2Organize({ frames, recent, size, bound: cache.bound });
    }
    bindOrganizerDrag({
      grid, frames, cells: cellsByIndex, signal,
      cancelZone: root.querySelector(".drag-cancel-zone"),
      selectOnly(index) {
        highlightAnchor = activateFrameHighlight(frames, highlightAnchor, frames[index].uid);
        syncControls({ highlightOnly: true });
      },
      reorder(ordered) {
        void renderReorderedFrames(ordered);
      },
    });

    // ---------- 帧标记颜色 ----------

    const tagWrapper = root.querySelector(".frame-tag-wrapper");
    const tagButton = tagWrapper?.querySelector(".frame-tag-btn");
    const tagDropdown = tagWrapper?.querySelector(".frame-tag-dropdown");
    function setTagOpen(open) {
      tagDropdown.style.display = open ? "inline-flex" : "none";
      tagButton.setAttribute("aria-expanded", String(open));
    }
    function paintTag(cell, color) {
      let marker = cell.querySelector(".frame-tag-indicator");
      if (!color) return marker?.remove();
      if (!marker) {
        marker = document.createElement("uni-view");
        marker.className = "frame-tag-indicator frame-tag-dot";
        cell.appendChild(marker);
      }
      marker.style.backgroundColor = color;
    }
    setTagOpen(false);
    bindButton(tagButton, () => {
      if (frames.some((frame) => frame.highlighted)) setTagOpen(tagDropdown.style.display === "none");
    }, "标记");
    document.addEventListener("pointerdown", (event) => {
      if (!tagWrapper.contains(event.target)) setTagOpen(false);
    }, { signal });
    tagDropdown.addEventListener("click", (event) => {
      const item = event.target.closest(".frame-tag-dropdown-item");
      if (!item) return;
      const color = item.querySelector(".frame-tag-dropdown-swatch")?.style.backgroundColor || null;
      frames.forEach((frame, index) => {
        if (!frame.highlighted) return;
        frame.tagColor = color;
        paintTag(cellsByIndex[index], color);
      });
      setTagOpen(false);
    });

    // ---------- 减帧（每 N 帧保留 M 帧） ----------


    function openReducePanel() {
      root.querySelector(".fp-reduce-overlay")?.remove();
      const targets = filterSelectedFrames(frames, frames.some((frame) => frame.highlighted));
      if (!targets.length) return;
      let step = 2;
      let keep = 1;
      let position = "first";

      const radioHtml = (value, label) => {
        const checked = position === value;
        return `
          <uni-label class="uni-label-pointer radio-row" data-v-bd94ea32="" data-position="${value}">
            <uni-radio data-v-bd94ea32=""><div class="uni-radio-wrapper" style="--HOVER-BD-COLOR: #007AFF;">
              <div class="uni-radio-input${checked ? " uni-radio-input-checked" : ""}"${checked ? ' style="background-color: rgb(0, 122, 255); border-color: rgb(0, 122, 255);"' : ""}>${checked ? '<svg width="18" height="18" viewBox="0 0 32 32"><path d="M1.952 18.080q-0.32-0.352-0.416-0.88t0.128-0.976l0.16-0.352q0.224-0.416 0.64-0.528t0.8 0.176l6.496 4.704q0.384 0.288 0.912 0.272t0.88-0.336l17.312-14.272q0.352-0.288 0.848-0.256t0.848 0.352l-0.416-0.416q0.32 0.352 0.32 0.816t-0.32 0.816l-18.656 18.912q-0.32 0.352-0.8 0.352t-0.8-0.32l-7.936-8.064z" fill="currentColor"></path></svg>' : ""}</div>
            </div></uni-radio>
            <uni-text class="radio-text" data-v-bd94ea32=""><span>${label}</span></uni-text>
          </uni-label>`;
      };

      const overlay = document.createElement("uni-view");
      overlay.className = "modal-overlay fp-reduce-overlay";
      overlay.setAttribute("data-v-bd94ea32", "");
      overlay.innerHTML = `
        <uni-view class="modal-mask" data-v-bd94ea32="" aria-hidden="true"></uni-view>
        <uni-view class="dialog-card" data-v-bd94ea32="">
          <uni-view class="dialog-header" data-v-bd94ea32="">
            <uni-text class="dialog-title" data-v-bd94ea32=""><span>减帧</span></uni-text>
            <uni-view class="dialog-close" data-v-bd94ea32=""><uni-view class="dialog-close-icon fp-icon-close" data-v-bd94ea32=""></uni-view></uni-view>
          </uni-view>
          <uni-view class="dialog-body" data-v-bd94ea32="">
            <uni-text class="info-row" data-v-bd94ea32=""><span>当前工作集共 ${targets.length} 帧</span></uni-text>
            <uni-view class="param-block" data-v-bd94ea32="">
              <uni-text class="param-label" data-v-bd94ea32=""><span>每</span></uni-text>
              <uni-view class="param-input-wrap" data-min="2" data-max="50" data-step="1" data-v-bd94ea32="">
                <uni-input class="param-input fp-drag-input-hint" data-v-bd94ea32="" min="2"><div class="uni-input-wrapper"><input type="number" class="uni-input-input" aria-label="每组帧数" min="2" max="50" data-role="step" /></div></uni-input>
              </uni-view>
              <uni-text class="param-label" data-v-bd94ea32=""><span>帧保留</span></uni-text>
              <uni-view class="param-input-wrap param-input-wrap-no-drag" data-min="1" data-max="49" data-step="1" data-v-bd94ea32="">
                <uni-input class="param-input" data-v-bd94ea32="" min="1" max="1"><div class="uni-input-wrapper"><input type="number" class="uni-input-input" aria-label="保留帧数" data-role="keep" min="1" value="1" disabled /></div></uni-input>
              </uni-view>
              <uni-text class="param-label" data-v-bd94ea32=""><span>帧</span></uni-text>
            </uni-view>
            <uni-view class="position-block" data-v-bd94ea32="">
              <uni-text class="position-label" data-v-bd94ea32=""><span>保留位置</span></uni-text>
              <uni-radio-group data-v-bd94ea32="" data-role="positions">${radioHtml("first", "每组的前 1 帧")}${radioHtml("last", "每组的后 1 帧")}</uni-radio-group>
            </uni-view>
            <uni-text class="estimate-row" data-v-bd94ea32=""><span data-role="estimate"></span></uni-text>
          </uni-view>
          <uni-view class="dialog-footer" data-v-bd94ea32="">
            <uni-view class="action-btn action-btn-cancel" data-v-bd94ea32=""><uni-text class="action-btn-cancel-text" data-v-bd94ea32=""><span>取消</span></uni-text></uni-view>
            <uni-view class="action-btn action-btn-confirm" data-v-bd94ea32=""><uni-text class="action-btn-confirm-text" data-v-bd94ea32=""><span>确认减帧</span></uni-text></uni-view>
          </uni-view>
        </uni-view>`;
      root.appendChild(overlay);

      const stepInput = overlay.querySelector('[data-role="step"]');
      const keepInput = overlay.querySelector('[data-role="keep"]');
      const estimate = overlay.querySelector('[data-role="estimate"]');
      const positionGroup = overlay.querySelector('[data-role="positions"]');

      function removals() {
        return pickFramesToRemove(targets, step, keep, position);
      }
      function syncEstimate() {
        const removed = removals().length;
        estimate.textContent = `预计保留约 ${targets.length - removed} 帧（移出 ${removed} 帧）`;
      }
      function syncRadios() {
        positionGroup.innerHTML = radioHtml("first", `每组的前 ${keep} 帧`) + radioHtml("last", `每组的后 ${keep} 帧`);
        for (const row of positionGroup.querySelectorAll("[data-position]")) {
          row.addEventListener("click", () => {
            position = row.dataset.position;
            syncRadios();
            syncEstimate();
          });
        }
      }

      function updateCounts() {
        const groupSize = parseInt(stepInput.value, 10);
        const retained = parseInt(keepInput.value, 10);
        step = Math.max(2, Math.min(50, Number.isNaN(groupSize) ? step : groupSize));
        keep = Math.max(1, Math.min(step - 1, Number.isNaN(retained) ? keep : retained));
        stepInput.value = String(step);
        keepInput.value = String(keep);
        keepInput.max = String(step - 1);
        keepInput.disabled = step === 2;
        keepInput.closest(".param-input-wrap").classList.toggle("param-input-wrap-no-drag", step === 2);
        keepInput.closest("uni-input").classList.toggle("fp-drag-input-hint", step > 2);
        syncRadios();
        syncEstimate();
      }
      for (const input of [stepInput, keepInput]) {
        const wrapper = input.closest(".param-input-wrap");
        input.addEventListener("change", updateCounts);
        input.addEventListener("keydown", (event) => {
          if (event.key === "Enter") input.blur();
        });
        bindNumberScrub(wrapper, input, {
          read: () => Number(input.value),
          range: () => ({ min: input.min, max: input.max, step: 1 }),
          change: updateCounts,
          commit: updateCounts,
        });
      }
      updateCounts();

      const onKeydown = (event) => {
        if (event.key === "Escape") close();
      };
      const close = () => {
        overlay.remove();
        document.removeEventListener("keydown", onKeydown);
      };
      document.addEventListener("keydown", onKeydown);
      overlay.querySelector(".dialog-close")?.addEventListener("click", close);
      overlay.addEventListener("click", (event) => {
        if (event.target === overlay || event.target.classList.contains("modal-mask")) close();
      });
      overlay.querySelector(".action-btn-cancel")?.addEventListener("click", close);
      overlay.querySelector(".action-btn-confirm")?.addEventListener("click", () => {
        const removeSet = new Set(removals());
        for (const frame of removeSet) frame.selected = false;
        close();
        syncControls();
        feedback(`已移出 ${removeSet.size} 帧`);
      });
    }

    async function analyze(search) {
      if (analyzing) return;
      const analyzedFrames = frames;
      const selectedAtStart = exportableFrames();
      const panel = root.querySelector(".step2-bottom-actions");
      const type = search === findDuplicateFrames ? "重复帧" : "跳变帧";
      let cancelled = false;
      const progress = document.createElement("dialog");
      progress.className = "fp-organize-analysis";
      progress.setAttribute("aria-label", `寻找${type}`);
      progress.innerHTML = '<output></output><progress></progress><button type="button">取消</button>';
      const label = progress.querySelector("output");
      const bar = progress.querySelector("progress");
      label.textContent = `正在寻找${type}…`;
      progress.oncancel = () => { cancelled = true; };
      progress.querySelector("button").onclick = () => {
        cancelled = true;
        progress.close();
      };
      // Quick searches need only a result message, not a flashing modal.
      const delay = setTimeout(() => {
        if (!panel.isConnected) return;
        root.append(progress);
        progress.showModal();
      }, 200);
      analyzing = true;
      syncControls();
      try {
        const stale = () => {
          if (cancelled || !panel?.isConnected || frames !== analyzedFrames) return true;
          const currentWorkset = exportableFrames();
          return selectedAtStart.length !== currentWorkset.length ||
            selectedAtStart.some((frame, index) => currentWorkset[index] !== frame);
        };
        const result = await search(analyzedFrames, similarityThreshold, {
          isCancelled: stale,
          onProgress(done, total) {
            label.textContent = `正在寻找${type} ${done}/${total}`;
            bar.max = total;
            bar.value = done;
          },
        });
        if (stale()) return;
        const matches = new Set(result.uids);
        if (matches.size && organizerFilter === "excluded") organizerFilter = "all";
        frames.forEach((frame) => { frame.highlighted = matches.has(frame.uid); });
        highlightAnchor = null;
        if (result.autoAdjustedThreshold != null) {
          similarityThreshold = result.autoAdjustedThreshold;
          syncThresholdSlider();
          feedback(`阈值自动调整为 ${similarityThreshold}，找到 ${matches.size} 个${type}`);
        } else {
          feedback(matches.size ? `找到 ${matches.size} 个${type}` : `未找到${type}`);
        }
      } catch (error) {
        if (!cancelled && panel.isConnected) {
          console.error("[organizer] 帧分析失败", error);
          feedback(`帧分析失败: ${error.message}`);
        }
      } finally {
        clearTimeout(delay);
        progress.close();
        progress.remove();
        analyzing = false;
        if (panel?.isConnected) syncControls();
      }
    }

    for (const [index, cell] of cellsByIndex.entries()) {
      const frame = frames[index];
      if (!organizerLabel(frame)) cell.querySelector(".frame-number")?.remove();
      if (!deferControls) mountCellControls(cell);
    }
    // Keep selection and keyboard affordances on every tile, without attaching
    // separate handlers and retaining event closures for each offscreen frame.
    function pointedCell(event) {
      const cell = event.target.closest(".thumbnail-cell");
      const index = Number(cell?.dataset.index);
      return cellsByIndex[index] === cell ? cell : null;
    }
    function openFrameActions(event, cell, keyboard = false) {
      event.preventDefault();
      const frame = frames[Number(cell.dataset.index)];
      if (!frame.highlighted) highlightAnchor = activateFrameHighlight(frames, highlightAnchor, frame.uid);
      syncControls({ highlightOnly: true });
      const anchor = keyboard ? cell.getBoundingClientRect() : null;
      shelf.openPanel(anchor ? anchor.left + 6 : event.clientX, anchor ? anchor.bottom : event.clientY, cell);
    }
    if (deferControls) grid.addEventListener("focusin", (event) => {
      const cell = pointedCell(event);
      if (cell) mountCellControls(cell);
    }, { signal });
    grid.addEventListener("contextmenu", (event) => {
      const cell = pointedCell(event);
      if (cell) openFrameActions(event, cell);
    }, { signal });
    grid.addEventListener("keydown", (event) => {
      const cell = pointedCell(event);
      if (!cell) return;
      if (event.target === cell && (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) {
        openFrameActions(event, cell, true);
      } else if (event.target.matches(".frame-imported-marker, .frame-edit-btn") &&
        (event.key === "Enter" || event.key === " ")) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) event.target.click();
      }
    }, { signal });
    grid.addEventListener("click", async (event) => {
      const cell = pointedCell(event);
      if (!cell) return;
      const index = Number(cell.dataset.index);
      const frame = frames[index];
      if (event.target.closest(".frame-edit-btn")) {
        event.stopPropagation();
        clearInterval(organizerPlayTimer);
        organizerPlayTimer = null;
        await renderStep2();
        if (frames[index] === frame) await openEditor(index);
        return;
      }
      const worksetClick = Boolean(event.target.closest(".check-icon"));
      if (worksetClick) {
        frame.selected = frame.selected === false;
        // A direct check starts a new range; Space still toggles the highlighted group in place.
        highlightAnchor = clearHighlightedFrames(frames);
      } else if (event.target.closest(".frame-delete-btn")) {
        void removeFrames("single", frame);
        return;
      } else if (event.target.closest(".frame-imported-marker")) {
        openFrameRefit(frame);
        return;
      } else {
        highlightAnchor = activateFrameHighlight(
          organizerFilter === "all" ? frames : frames.filter(frameMatchesShelf), highlightAnchor, frame.uid, event,
        );
        cell.focus({ preventScroll: true });
      }
      syncControls({ highlightOnly: !worksetClick });
    }, { signal });
    // 加号只创建一张同尺寸的透明帧；追加文件走页头“导入素材”或网格拖放。
    const addCell = root.querySelector(".thumbnail-cell-add");
    bindButton(addCell, async () => {
      if (!canvas || addCell.getAttribute("aria-busy") === "true") return;
      addCell.setAttribute("aria-busy", "true");
      const blank = document.createElement("canvas");
      blank.width = canvas.width;
      blank.height = canvas.height;
      const context = (frames.length ? frames : deletionUndo?.previous ?? []).map(editableArchive).find(Boolean)?.context;
      const layers = context?.layers;
      try {
        const archiveEdit = context ? await prepareArchiveRaster(blank, context) : null;
        if (!addCell.isConnected) return;
        if (context && layers !== context.layers) throw new Error("工程图层已更改，请重新创建空白帧");
        const name = "空白帧.png";
        const frame = createFrame({ canvas: blank, width: blank.width, height: blank.height, name });
        frames = [...frames, { ...frame, fileName: name, archiveEdit, organizerBlank: true, workspaceOrder: workspaceOrder++ }];
        await renderStep2Organize();
        root.querySelector(".thumbnail-cell-add")?.scrollIntoView({ block: "nearest" });
      } catch (error) {
        if (addCell.isConnected) globalThis.alert?.(`创建空白帧失败：${error.message}`);
      } finally {
        addCell.removeAttribute("aria-busy");
      }
    }, "创建空白帧");

    // ---------- 动画预览：切帧与播放 ----------

    let previewAt = previousPosition - 1;
    let previewFrames = [];
    const previewBox = root.querySelector(".animation-preview-container");
    const previewOutline = previewBox.querySelector(".fp-canvas-frame");
    const emptyPreview = document.createElement("span");
    emptyPreview.className = "no-preview-text";
    emptyPreview.textContent = "请加入至少一帧到工作集以预览动画";
    previewBox.append(emptyPreview);
    const previewImage = previewBox.querySelector(".animation-preview-img img");
    const previewBackdrop = previewBox.querySelector(".animation-preview-img div");
    const previewInput = root.querySelector(".preview-frame-input input");
    const previewTotal = root.querySelectorAll(".preview-frame-info span")[1];
    const previewSubtitles = [...root.querySelectorAll(".section-label-subtitle span")];
    const previewNavButtons = [...root.querySelectorAll(".preview-nav-btn")];
    const playButton = root.querySelector(".preview-play-btn");
    const frameSlider = root.querySelector(".preview-frame-slider");
    const speedSlider = root.querySelector(".speed-slider");

    /** Both sliders display their real value, including changes from playback and keyboard navigation. */
    function setSlider(slider, value, min, max) {
      const position = (max > min ? 100 * (value - min) / (max - min) : 0) + "%";
      slider.setAttribute("aria-valuemin", min);
      slider.setAttribute("aria-valuemax", max);
      slider.setAttribute("aria-valuenow", value);
      slider.querySelector(".uni-slider-handle").style.left = position;
      slider.querySelector(".uni-slider-thumb").style.left = position;
      slider.querySelector(".uni-slider-track").style.width = position;
      slider.querySelector(".uni-slider-value").textContent = value;
    }

    function bindPreviewSlider(slider, label, step, change) {
      slider.tabIndex = 0;
      slider.setAttribute("role", "slider");
      slider.setAttribute("aria-label", label);
      const area = slider.querySelector(".uni-slider-tap-area");
      function scrub(event) {
        const box = area.getBoundingClientRect();
        if (!box.width) return;
        const ratio = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
        const min = Number(slider.ariaValueMin);
        change(min + step * Math.round(ratio * (Number(slider.ariaValueMax) - min) / step));
      }
      slider.onpointerdown = (event) => {
        if (!event.isPrimary || event.button !== 0) return;
        slider.setPointerCapture(event.pointerId);
        scrub(event);
      };
      slider.onpointermove = (event) => {
        if (slider.hasPointerCapture(event.pointerId)) scrub(event);
      };
      slider.onkeydown = (event) => {
        const min = Number(slider.ariaValueMin);
        const max = Number(slider.ariaValueMax);
        const now = Number(slider.ariaValueNow);
        const keys = { Home: min, End: max, ArrowLeft: now - step, ArrowRight: now + step };
        if (!Object.hasOwn(keys, event.key)) return;
        event.preventDefault();
        change(Math.min(max, Math.max(min, keys[event.key])));
      };
    }

    function showPreviewFrame(index) {
      const count = previewFrames.length;
      if (!count) return;
      previewAt = ((index % count) + count) % count;
      const { frame, sourceIndex } = previewFrames[previewAt];
      previewBox.style.setProperty("--preview-ratio", String(frame.canvas.width / frame.canvas.height));
      thumbnails.drawPreview(sourceIndex, previewImage, previewBackdrop);
      if (document.activeElement !== previewInput) previewInput.value = String(previewAt + 1);
      previewSubtitles[0].textContent = organizerLabel(frame);
      previewSubtitles[0].parentElement.hidden = !previewSubtitles[0].textContent;
      setSlider(frameSlider, previewAt + 1, 1, count);
    }

    function syncDurationLabel() {
      previewSubtitles[1].textContent = `· ${organizerDuration(previewFrames.length, organizerPlaybackSpeed)}`;
    }

    function syncPreviewFrames() {
      const selected = frames.flatMap((frame, sourceIndex) => frame.selected === false ? [] : [{ frame, sourceIndex }]);
      if (selected.length === previewFrames.length && selected.every(({ frame }, i) => frame === previewFrames[i].frame) && previewTotal.dataset.synced) return;
      previewFrames = selected;
      if (exportStage) syncExportStage(selected.map(({ frame }) => frame));
      const count = selected.length;
      previewTotal.dataset.synced = "true";
      previewTotal.textContent = `/${count}帧`;
      previewInput.disabled = count === 0;
      frameSlider.hidden = count < 2;
      previewOutline.hidden = count === 0;
      playButton.setAttribute("aria-disabled", String(!count));
      for (const button of previewNavButtons) button.setAttribute("aria-disabled", String(count < 2));
      previewImage.closest(".animation-preview-img").hidden = !count;
      emptyPreview.hidden = count > 0;
      for (const subtitle of previewSubtitles) subtitle.parentElement.hidden = !count;
      syncDurationLabel();
      if (count) showPreviewFrame(Math.min(previewAt, count - 1));
      else {
        stopPreviewPlayback();
        previewAt = 0;
        previewInput.value = "1";
        previewImage.removeAttribute("src");
        previewBackdrop.style.backgroundImage = "none";
        previewSubtitles[0].textContent = "";
      }
    }

    function seek(index) {
      if (previewFrames.length < 2) return;
      stopPreviewPlayback();
      showPreviewFrame(index);
    }
    bindButton(previewNavButtons[0], () => seek(previewAt - 1), "上一帧");
    bindButton(previewNavButtons[1], () => seek(previewAt + 1), "下一帧");
    previewInput.onchange = () => {
      const value = Math.min(previewFrames.length, Math.max(1, Math.round(Number(previewInput.value) || 1)));
      previewInput.value = String(value);
      seek(value - 1);
    };
    bindPreviewSlider(frameSlider, "预览帧", 1, value => seek(value - 1));
    setSlider(speedSlider, organizerPlaybackSpeed, 50, 500);
    bindPreviewSlider(speedSlider, "播放速度", 10, value => {
      if (organizerPlaybackSpeed === value) return;
      organizerPlaybackSpeed = value;
      syncDurationLabel();
      setSlider(speedSlider, value, 50, 500);
      if (organizerPlayTimer) {
        stopPreviewPlayback();
        startPreviewPlayback();
      }
    });

    function syncPlayIcon(playing) {
      const icon = playButton?.querySelector(".play-icon-root");
      if (!icon) return;
      icon.innerHTML = playing
        ? '<uni-view data-v-92c22fe6="" class="play-icon-pause"><uni-view data-v-92c22fe6="" class="play-icon-bar"></uni-view><uni-view data-v-92c22fe6="" class="play-icon-bar"></uni-view></uni-view>'
        : '<uni-view data-v-92c22fe6="" class="play-icon-triangle"></uni-view>';
    }
    function startPreviewPlayback() {
      if (organizerPlayTimer || !previewFrames.length) return;
      organizerPlayTimer = setInterval(() => showPreviewFrame(previewAt + 1), 550 - organizerPlaybackSpeed);
      syncPlayIcon(true);
    }
    function stopPreviewPlayback() {
      if (!organizerPlayTimer) return;
      clearInterval(organizerPlayTimer);
      organizerPlayTimer = null;
      syncPlayIcon(false);
    }
    playButton?.addEventListener("click", () => {
      if (organizerPlayTimer) stopPreviewPlayback();
      else startPreviewPlayback();
    });
    syncPreviewFrames();
    if (previewFrames.length && resumePlayback) startPreviewPlayback();
    else syncPlayIcon(false);

    // The original hint is a native title, not a modal. Keep its complete text
    // available to keyboard and screen-reader users without trapping focus.
    const shortcuts = root.querySelector(".toolbar-link");
    shortcuts.tabIndex = 0;
    shortcuts.setAttribute("aria-label", shortcuts.title);

    bindAction(worksetButton, toggleWorkset);
    bindAction(byTitle("逐帧独立翻转"), () => {
      frames.forEach((frame) => { frame.selected = frame.selected === false; });
      syncControls();
    });
    bindAction(reverseOrderButton, () => renderReorderedFrames([...frames].reverse()));
    bindAction(originalOrderButton, () =>
      renderReorderedFrames([...frames].sort((left, right) => left.workspaceOrder - right.workspaceOrder)));
    nameOrderButton.addEventListener("click", () => void renderReorderedFrames(orderWorksetFrames(frames, "name")));
    undoDeleteButton.addEventListener("click", async () => {
      if (deletionUndo?.remaining !== frames) return;
      frames = deletionUndo.previous;
      highlightAnchor = deletionUndo.highlightAnchor;
      deletionUndo = null;
      await renderStep2Organize();
    });
    bindAction(copyButton, duplicateHighlighted);
    bindAction(removeButton, () => removeFrames("highlighted"));
    bindAction(purgeButton, () => removeFrames("excluded"));
    bindAction(reductionButton, () => openReducePanel());
    bindAction(duplicate, () => analyze(findDuplicateFrames));
    bindAction(jump, () => analyze(findJumpFrames));
    bindAction(loopButton, () => {
      if (analyzing || root.querySelector(".fp-loop-results")) return;
      const source = exportableFrames();
      if (source.length < 4) {
        feedback("至少需要 4 帧才能分析循环");
        return;
      }
      openLoopFinder(root, source, {
        signal,
        highlight(uids) {
          highlightAnchor = null;
          if (uids.size && organizerFilter === "excluded") organizerFilter = "all";
          for (const frame of frames) frame.highlighted = uids.has(frame.uid);
          syncControls();
        },
        trim(uids) {
          for (const frame of source) frame.selected = uids.has(frame.uid);
          syncControls();
          feedback(`已移出循环区间外的 ${source.length - uids.size} 帧`);
        },
      });
    });

    if (thresholdInput) {
      thresholdInput.value = String(similarityThreshold);
      bindNumberScrub(thresholdInput.closest(".step2-threshold-input-wrap"), thresholdInput, {
        read: () => similarityThreshold,
        change: (value) => {
          similarityThreshold = value;
          syncThresholdSlider();
        },
        commit: syncThresholdSlider,
      });
      thresholdInput.addEventListener("change", () => {
        const value = Number(thresholdInput.value);
        if (Number.isFinite(value)) similarityThreshold = Math.min(100, Math.max(0, Math.round(value)));
        thresholdInput.value = String(similarityThreshold);
        syncThresholdSlider();
      });
    }

    const thresholdSlider = root.querySelector(".threshold-slider");
    function syncThresholdSlider() {
      setSlider(thresholdSlider, similarityThreshold, 0, 100);
      if (thresholdInput) thresholdInput.value = String(similarityThreshold);
    }
    bindPreviewSlider(thresholdSlider, "相似度阈值", 1, (value) => {
      similarityThreshold = value;
      syncThresholdSlider();
    });
    syncThresholdSlider();

    grid.closest(".step3-grid-scroll").addEventListener("click", (event) => {
      if (event.target.closest(".thumbnail-cell, .thumbnail-cell-add")) return;
      highlightAnchor = clearHighlightedFrames(frames);
      syncControls();
    });
    document.addEventListener("keydown", (event) => {
      // The introduction leaves a connected but inert workspace behind it.
      if (!grid.isConnected || grid.closest("[inert]") || event.defaultPrevented || event.isComposing ||
          event.target.closest("input, textarea, select, [contenteditable=true]") ||
          document.querySelector("dialog[open], .fp-reduce-overlay, .modal-overlay:not([hidden])")) return;
      if (event.key === "Escape" && shelf.closeMenu()) return;
      if (event.key === "Escape" && tagDropdown.style.display !== "none") {
        setTagOpen(false);
        return;
      }
      if (analyzing) return;
      if (event.key === " " && event.target.closest("button, [role=button]")) return;
      switch (event.key) {
        case " ":
        case "Spacebar":
          if (!frames.some((frame) => frame.highlighted)) return;
          event.preventDefault();
          toggleWorkset();
          return;
        case "Escape":
          highlightAnchor = clearHighlightedFrames(frames);
          break;
        case "Delete":
        case "Backspace":
          if (!frames.some((frame) => frame.highlighted)) return;
          event.preventDefault();
          void removeFrames("highlighted");
          return;
        default:
          if (!(event.ctrlKey || event.metaKey)) return;
          if (event.key.toLowerCase() === "a") {
            event.preventDefault();
            frames.forEach((frame) => { frame.highlighted = frameMatchesShelf(frame); });
            highlightAnchor = frames.find(frameMatchesShelf)?.uid ?? null;
          } else if (event.key.toLowerCase() === "d") {
            event.preventDefault();
            if (frames.some((frame) => frame.highlighted)) void duplicateHighlighted();
            return;
          } else return;
      }
      syncControls();
    }, { signal });
    syncControls();
    thumbnails.observe(cellsByIndex, signal, deferControls ? mountCellControls : undefined);
    if (deferControls) {
      // Populate the still-offscreen controls in bounded idle batches, so
      // keyboard/screen-reader discovery and existing drag targets stay intact.
      const idle = typeof requestIdleCallback === "function";
      let next = 0;
      let pending;
      function schedule() {
        pending = idle ? requestIdleCallback(mountBatch, { timeout: 120 }) : setTimeout(mountBatch, 16);
      }
      function mountBatch(deadline) {
        if (signal.aborted) return;
        const end = Math.min(next + 24, cellsByIndex.length);
        do mountCellControls(cellsByIndex[next++]);
        while (next < end && (!deadline || deadline.didTimeout || deadline.timeRemaining() > 3));
        if (next < cellsByIndex.length) schedule();
      }
      schedule();
      signal.addEventListener("abort", () => {
        if (idle) cancelIdleCallback(pending);
        else clearTimeout(pending);
      }, { once: true });
    }
    nextButton?.addEventListener("click", () => void navigateWorkbench("export"));
  }

  /** Keep the export panel mounted when either previous step is opened for review. */
  function renderWorkbench(template, tab, values) {
    workflowStage = tab;
    rememberGridScroll();
    if (!exportStage) {
      root.innerHTML = fill(template, values);
      return;
    }
    exportStage.tab = tab;
    const oldCard = root.querySelector(".page-body > .step-card:last-child");
    root.innerHTML = fill(exportStage.page, { ...values, workSetCount: exportableFrames().length, step3Content: "" });
    const [, organizer, placeholder] = root.querySelectorAll(".page-body > .step-card");
    const content = document.createElement("uni-view");
    content.className = "step-content";
    content.setAttribute("data-v-bc67b3c8", "");
    content.innerHTML = values.step2Content ?? values.step2OrganizeContent;
    organizer.append(content);
    placeholder.replaceWith(oldCard);
    syncExportStage(exportableFrames(), true);
  }

  /** Rebind only if ordering, membership or canvas size changes, never for a highlight or fold. */
  function syncExportStage(workset, repaint = false) {
    const stage = exportStage;
    const [, workspace, card] = workbenchCards(root);
    const count = workspace?.querySelector(".step-title-suffix span");
    if (count) count.textContent = `· 工作集 ${workset.length} 帧`;
    const { width, height } = workset[0]?.canvas ?? {};
    if (stage.frames?.length === workset.length && stage.width === width && stage.height === height &&
        workset.every((frame, index) => frame === stage.frames[index])) {
      if (repaint) stage.redraw?.();
      return;
    }
    stage.stop?.();
    stage.comparison ??= createCompareSession(card);
    stage.comparison.detach?.();
    Object.assign(stage, { frames: workset.slice(), width, height, stop: null, redraw: null });
    const content = card.querySelector(".step-content");
    if (!workset.length) {
      content.textContent = "请先将帧加入工作集";
      return;
    }
    content.innerHTML = fill(stage.template, {
      canvasSize: `${width}×${height}`,
      canvasSizeSpaced: `${width} × ${height}`,
      frameNames: workset.map((_, index) => `${String(index + 1).padStart(3, "0")}.png`).join(", "),
    });
    bindExportControls(card, stage.frames, width, height);
  }


  async function renderStep3(keepCurrentCard = false) {
    rememberGridScroll();
    clearInterval(organizerPlayTimer);
    organizerPlayTimer = null;
    closeGlobalLayerPanel();
    const [page, template] = await Promise.all([
      loadTemplate("page3.template.html"),
      loadTemplate("step3.template.html"),
    ]);
    const workset = exportableFrames();
    if (!workset.length) return;
    workflowStage = "export";
    const { width, height } = workset[0].canvas;
    // The expanded organizer’s “去导出” is a fold, not an exit. Preserve its live export as on resize.
    const previous = keepCurrentCard && exportStage && root.querySelector(".page-body > .step-card:last-child");
    if (!previous) exportStage = { page, template, tab: "organize" };
    root.innerHTML = fill(page, {
      frameCount: frames.length,
      workSetCount: workset.length,
      canvasSizeSpaced: `${width} × ${height}`,
      step3Content: "",
    });
    if (previous) root.querySelector(".page-body > .step-card:last-child").replaceWith(previous);
    bindHeader();
    bindCompletedSteps();
    bindFrameActions(renderStep3);
    syncExportStage(workset, Boolean(previous));
  }

  function bindExportControls(root, workset, width, height) {
    // 导出页交互：格式 / 分辨率 / 图片质量 / 压缩档位 / 预览 / 实际导出下载
    const singleFrame = workset.length === 1;
    const FORMAT_BY_LABEL = {
      ...(singleFrame && { PNG: "single-png" }),
      ZIP: "zip",
      "Sprite Sheet": "atlas",
      GIF: "gif",
      MP4: "mp4",
      WebM: "webm",
      APNG: "apng",
      SCML: "scml",
      SVG: "svg",
    };
    projectInfo ??= {};
    const settings = (projectInfo.step3 ??= {});
    // PNG is a one-frame variant, while a saved or explicitly chosen ZIP remains an archive.
    if (singleFrame && !settings.exportFormat) settings.singlePng = true;
    const storedFormat = singleFrame && settings.singlePng && (!settings.exportFormat || settings.exportFormat === "zip")
      ? "single-png" : settings.exportFormat === "sheet" ? "atlas" : settings.exportFormat;
    const storedFormatLabel = Object.keys(FORMAT_BY_LABEL).find((label) => FORMAT_BY_LABEL[label] === storedFormat);
    let currentFormat = storedFormatLabel ? storedFormat : "zip";
    let resolutionLabel = currentFormat === "mp4" && Object.hasOwn(mp4Resolutions, settings.exportResolution)
      ? settings.exportResolution
      : settings.exportResolution === "custom"
      ? "自定义"
      : RESOLUTIONS.find(({ width }) => width && String(width) === settings.exportResolution)?.label ?? "原始";
    let pngMode = settings.pngBitDepth === "8" ? "PNG-8" : "PNG-32";
    let compressionLabel = COMPRESSION_LEVELS.find(({ level }) => level === settings.pngCompressionLevel)?.label ?? "标准";
    let previewIndex = Math.max(0, workset.findIndex((frame) => frame.uid === exportStage.comparison.mainUid));
    let playTimer = null;
    let previewSpeed = 200;
    let completedPlays = 0;
    const mediaPreview = (format) => ["mp4", "webm", "apng"].includes(format);

    const formatChips = [...root.querySelectorAll(".export-format-chips .resolution-chip")];
    if (singleFrame) {
      const pngChip = formatChips[0].cloneNode(true);
      pngChip.querySelector("span").textContent = "PNG";
      formatChips[0].before(pngChip);
      formatChips.unshift(pngChip);
      pngChip.parentElement.classList.add("fp-single-formats");
    }
    const resolutionChips = [...root.querySelectorAll(".resolution-chips .resolution-chip")];
    const dimensionsAnchor = root.querySelector(".resolution-chips");
    const customDimensions = dimensionsAnchor && attachCustomExportDimensions(dimensionsAnchor, settings, width, height);
    const exportButton = root.querySelector(".export-actions-divider .btn-primary");
    const exportLabel = exportButton?.querySelector("span");
    const prefixInput = root.querySelector(".export-filename-row input");
    const hasSourceTiming = workset.some(({ duration }) => Number.isFinite(duration) && duration > 0);
    const zipPanel = root.querySelector(".zip-settings-panel");
    const segControls = [...root.querySelectorAll(".zip-settings-panel .seg-control")];
    if (customDimensions) zipPanel.before(customDimensions);
    const mp4Background = mp4BackgroundControl(settings, () => detectCanvasCornerFill(workset[0].canvas).color, drawPreview);
    zipPanel.before(mp4Background);
    const squareLabels = resolutionChips.slice(1, -1).map((chip) => chip.textContent.trim());
    function updateResolutionControls(format) {
      const video = format === "mp4";
      const labels = video ? Object.keys(mp4Resolutions) : squareLabels;
      for (const [index, chip] of resolutionChips.slice(1, -1).entries()) {
        chip.querySelector("span").textContent = labels[index] ?? "";
        chip.style.display = labels[index] ? "" : "none";
      }
      if (resolutionLabel !== "原始" && resolutionLabel !== "自定义" && !labels.includes(resolutionLabel)) {
        resolutionLabel = "原始";
        settings.exportResolution = "original";
      }
      mp4Background.hidden = !video;
      if (video) mp4Background.sync();
      applyResolution(resolutionLabel);
    }

    // ---------- 格式专属参数（帧率 / 视频画质），按需挂载 ----------
    const savedSheetColumns = Number(settings.sheetColumns);
    let atlasColumns = settings.sheetColumnsAuto === false && Number.isInteger(savedSheetColumns) && savedSheetColumns > 0
      ? savedSheetColumns
      : 0;
    let scmlBitDepth = settings.scmlPngBitDepth === "8" ? "8" : "32";
    let formatPanel = null;
    let svgPanel = null;
    let vectorControls = null;
    const animationOptions = (format) => animationSettings(format, settings, hasSourceTiming);

    /** 一组胶囊按钮，active 项高亮；点选后回调数值 */
    function buildChoiceRow(labelText, choices, current, onPick) {
      const line = document.createElement("uni-view");
      line.className = "fp-export-choices";
      const label = document.createElement("span");
      label.textContent = labelText;
      label.setAttribute("style", "min-width:52px;color:#475569;");
      line.appendChild(label);
      const group = document.createElement("uni-view");
      group.setAttribute("style", "display:flex;gap:6px;flex-wrap:wrap;");
      const buttons = [];
      const sync = (value) => {
        for (const button of buttons) {
          const active = button.dataset.value === String(value);
          button.setAttribute("aria-pressed", String(active));
          button.style.background = active ? "#007aff" : "#fff";
          button.style.color = active ? "#fff" : "#334155";
          button.style.borderColor = active ? "#007aff" : "#cbd5e1";
        }
      };
      for (const [text, value] of choices) {
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.value = String(value);
        button.textContent = text;
        button.setAttribute(
          "style",
          "padding:4px 10px;font-size:12px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;color:#334155;cursor:pointer;",
        );
        button.addEventListener("click", () => {
          sync(value);
          onPick(value);
        });
        buttons.push(button);
        group.appendChild(button);
      }
      sync(current);
      line.syncChoice = sync;
      line.appendChild(group);
      return line;
    }

    function ensureFormatPanel(format, label) {
      if (formatPanel || ["zip", "single-png", "svg"].includes(format)) return;
      formatPanel = document.createElement("div");
      formatPanel.className = "fp-format-settings";
      if (format === "gif") {
        // Materialize fresh defaults so saving never reverts them to older archive defaults.
        settings.gifDitherEnabled ??= true;
        settings.gifColorMode ??= "stable";
        settings.gifDenoiseLevel ??= 10;
      }
      const animation = buildAnimationControls(
        format, animationOptions(format), settings, hasSourceTiming, buildChoiceRow, syncDuration, drawPreview,
      );
      if (format === "atlas") {
        if (settings.sheetMaxSizeMax == null) {
          const target = exportRasterGeometry();
          settings.sheetMaxSize = recommendAtlasPageSize(target?.width || width, target?.height || height,
            workset.length, { browserMax: 4096, ...atlasExportOptions(settings) });
          settings.sheetMaxSizeMax = !settings.sheetMaxSize;
        }
        const columnInput = document.createElement("input");
        columnInput.type = "number";
        columnInput.min = "1";
        columnInput.max = String(workset.length);
        columnInput.setAttribute("aria-label", "图集列数");
        function syncColumns(value) {
          atlasColumns = value;
          settings.sheetColumnsAuto = value === 0;
          if (value > 0) settings.sheetColumns = value;
          columnInput.disabled = !value;
          columnInput.value = String(value || Math.ceil(Math.sqrt(workset.length)));
        }
        syncColumns(atlasColumns);
        const columns = [...new Set([2, 4, 8, atlasColumns])].filter((n) => n && n <= workset.length).sort((a, b) => a - b);
        const columnRow = buildChoiceRow(
          "列数", [["自动", 0], ...columns.map((value) => [`${value} 列`, value])], atlasColumns,
          (value) => {
            // Clicking the active Auto checkbox unlocks manual columns at the current estimate.
            syncColumns(!value && !atlasColumns ? Math.ceil(Math.sqrt(workset.length)) : value);
            columnRow.syncChoice(atlasColumns);
          },
        );
        columnInput.addEventListener("input", () => {
          if (!Number.isFinite(columnInput.valueAsNumber)) return;
          const value = Math.max(1, Math.min(workset.length, Math.round(columnInput.valueAsNumber)));
          atlasColumns = settings.sheetColumns = value;
          columnRow.syncChoice(value);
        });
        columnInput.addEventListener("change", () => syncColumns(atlasColumns));
        columnRow.append(scrubExportNumber(columnInput, "sheet-columns-input-wrap"));
        const atlas = buildAtlasSettings(settings, buildChoiceRow, (enabled) => {
          animation.hidden = !enabled;
          syncDuration();
        });
        animation.hidden = !settings.sheetDescTres;
        atlas.querySelector(".fp-sheet-descriptors").before(columnRow);
        formatPanel.append(atlas, animation);
        for (const type of ["click", "input", "change"]) formatPanel.addEventListener(type, atlasPreview.refresh);
      } else {
        formatPanel.append(animation);
      }
      if (format === "scml") {
        formatPanel.append(buildChoiceRow("PNG 位深", [["32 位", "32"], ["8 位", "8"]], scmlBitDepth, (value) => {
          scmlBitDepth = value;
          settings.scmlPngBitDepth = value;
        }));
      }
      if (["apng", "scml", "atlas"].includes(format)) {
        zipPanel.querySelector(".zip-settings-title").after(formatPanel);
      } else {
        formatPanel.classList.add("fp-export-format-card");
        const heading = document.createElement("strong");
        heading.className = "zip-settings-title";
        heading.textContent = label + " 导出设置";
        formatPanel.prepend(heading);
        zipPanel.after(formatPanel);
      }
    }

    // 图片命名：模板实时预览（{n}/{n0}/{n:03}/{n:auto}）
    const namingInput = root.querySelector(".sheet-naming-input input");
    const namingPreview = root.querySelector(".sheet-naming-preview-text span");
    const defaultNaming = (format) => format === "atlas" ? "spritesheet_{n}" : "{n:03}";
    let frameNaming = settings.frameNamingTemplate || defaultNaming(currentFormat);
    if (namingInput) namingInput.value = frameNaming;
    const namingOf = (index, total) => {
      const ext = currentFormat === "svg" ? "svg" : "png";
      return frameNaming
        ? `${renderFrameFileNameTemplate(frameNaming, { index, total })}.${ext}`
        : `${String(index + 1).padStart(3, "0")}.${ext}`;
    };
    function syncNamingPreview() {
      if (!namingPreview) return;
      const total = Math.max(1, exportableFrames().length);
      const shown = Math.min(total, 2);
      const names = [];
      for (let index = 0; index < shown; index++) names.push(namingOf(index, total));
      namingPreview.textContent = total > shown ? `${names.join(", ")}, ...` : names.join(", ");
    }
    namingInput?.addEventListener("input", () => {
      frameNaming = namingInput.value;
      settings.frameNamingTemplate = frameNaming;
      settings.frameNamingDirty = true;
      syncNamingPreview();
    });

    namingInput?.addEventListener("blur", () => {
      if (frameNaming.trim()) return;
      frameNaming = defaultNaming(currentFormat);
      namingInput.value = frameNaming;
      settings.frameNamingTemplate = frameNaming;
      settings.frameNamingDirty = false;
      syncNamingPreview();
    });

    // 「使用视频名」：勾选后文件名固定为素材名，输入框置灰
    const sourceNameButton = root.querySelector(".export-use-video-name");
    const useSourceName = sourceNameButton?.querySelector(".export-checkbox");
    const sourceBaseName = (projectInfo?.source?.fileName || frames[0]?.fileName || "")
      .split(",")[0]
      .trim()
      .replace(/\.[a-z0-9]+$/i, "");
    let followSourceName = settings.useVideoName === true;
    const updatePrefix = () => {
      settings.exportInputName = prefixInput.value.trim() || timestampedExportName();
      prefixInput.value = settings.exportInputName;
    };
    prefixInput.value = settings.exportInputName || timestampedExportName();
    prefixInput.addEventListener("blur", updatePrefix);
    function syncSourceName() {
      if (!useSourceName) return;
      useSourceName.classList.toggle("export-checkbox-checked", followSourceName);
      if (sourceNameButton.matches("button")) sourceNameButton.setAttribute("aria-pressed", String(followSourceName));
      useSourceName.innerHTML = followSourceName ? '<uni-view class="export-checkbox-icon fp-icon-check"></uni-view>' : "";
      if (prefixInput) {
        prefixInput.disabled = followSourceName;
        prefixInput.value = followSourceName && sourceBaseName ? sourceBaseName : settings.exportInputName || prefixInput.value;
      }
    }
    sourceNameButton?.addEventListener("click", () => {
      if (!followSourceName) updatePrefix();
      followSourceName = !followSourceName;
      settings.useVideoName = followSourceName;
      syncSourceName();
    });
    syncSourceName();

    // 对比预览：展开后显示「参考帧 vs 当前预览帧」与差异占比
    const comparePanel = root.querySelector(".compare-panel");
    let compareBody = null;

    function ensureCompareBody() {
      if (!comparePanel || compareBody) return compareBody;
      compareBody = document.createElement("uni-view");
      compareBody.className = "fp-compare-diff";
      compareBody.setAttribute(
        "style",
        "padding:10px 12px 12px;display:flex;gap:14px;align-items:flex-start;flex-wrap:wrap;font-size:12px;color:#475569;",
      );
      compareBody.innerHTML = `
        <uni-view style="display:flex;flex-direction:column;gap:6px;">
          <span>参考帧</span>
          <select class="ppp-input" data-role="ref" style="font-size:12px;min-width:78px;"></select>
          <canvas data-role="ref-canvas" width="${width}" height="${height}" style="width:96px;height:96px;border:1px solid #e2e8f0;background:#fff;"></canvas>
        </uni-view>
        <uni-view style="display:flex;flex-direction:column;gap:6px;">
          <span>当前预览</span>
          <span style="height:24px;"></span>
          <canvas data-role="cur-canvas" width="${width}" height="${height}" style="width:96px;height:96px;border:1px solid #e2e8f0;background:#fff;"></canvas>
        </uni-view>
        <uni-view data-role="diff" style="line-height:1.9;padding-top:24px;"></uni-view>`;
      const details = document.createElement("details");
      details.className = "fp-compare-local";
      details.innerHTML = "<summary>工作集帧差异</summary>";
      details.append(compareBody);
      details.ontoggle = renderCompare;
      comparePanel.append(details);
      const select = compareBody.querySelector('[data-role="ref"]');
      exportFramesPreview.forEach((_, index) => {
        const option = document.createElement("option");
        option.value = String(index);
        option.textContent = `#${String(index + 1).padStart(3, "0")}`;
        select.appendChild(option);
      });
      select.addEventListener("change", () => renderCompare());
      return compareBody;
    }

    function renderCompare() {
      if (!compareBody?.parentElement.open) return;
      const select = compareBody.querySelector('[data-role="ref"]');
      const refIndex = Math.max(0, Math.min(exportFramesPreview.length - 1, Number(select?.value) || 0));
      const refFrame = exportFramesPreview[refIndex];
      const current = exportFramesPreview[previewIndex] ?? exportFramesPreview[0];
      const paint = (canvas, frame) => {
        if (!canvas || !frame) return;
        const ctx = canvas.getContext("2d");
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(frame.canvas, 0, 0, canvas.width, canvas.height);
      };
      paint(compareBody.querySelector('[data-role="ref-canvas"]'), refFrame);
      paint(compareBody.querySelector('[data-role="cur-canvas"]'), current);
      const diff = compareBody.querySelector('[data-role="diff"]');
      if (!diff) return;
      if (refIndex === previewIndex) {
        diff.textContent = "与当前预览是同一帧";
        return;
      }
      const ratio = frameDiffRatio(refFrame.canvas, current.canvas);
      diff.innerHTML = `差异像素占比<br><strong style="font-size:15px;color:#0f172a;">${(ratio * 100).toFixed(2)}%</strong>`;
    }

    root.querySelector(".compare-panel-header")?.addEventListener("click", (event) => {
      const collapsed = comparePanel.classList.toggle("compare-panel-collapsed");
      event.currentTarget.setAttribute("aria-expanded", String(!collapsed));
      if (!collapsed) ensureCompareBody();
      else comparison.pause();
      drawPreview();
    });

    /** 一组 chip 里只让目标项高亮 */
    function activateChip(chips, isActive) {
      for (const chip of chips) {
        const active = isActive(chip.textContent.trim());
        chip.classList.toggle("resolution-chip-active", active);
        if (chip.matches("button")) chip.setAttribute("aria-pressed", String(active));
        chip.querySelector(".resolution-chip-text")?.classList.toggle("resolution-chip-text-active", active);
      }
    }

    /** 分段控件（图片质量 / 压缩档位）同步高亮 */
    function activateSegment(control, label) {
      if (!control) return;
      for (const item of control.querySelectorAll(".seg-item")) {
        const active = item.textContent.trim() === label;
        item.classList.toggle("seg-item-active", active);
      }
    }

    const SVG_CHOICES = [["位图动画", "bitmap"], ["矢量动画", "vector"], ["矢量图", "still"]];
    function svgMode() {
      return SVG_CHOICES.some(([, value]) => value === settings.svgMode) ? settings.svgMode : "bitmap";
    }

    function mountSvgSettings(show) {
      if (!show) {
        if (vectorControls) {
          vectorControls.reset();
          vectorControls = null;
          drawPreview();
        }
        svgPanel?.remove();
        svgPanel = null;
        return;
      }
      if (svgPanel) return;
      svgPanel = document.createElement("div");
      svgPanel.className = "fp-format-settings fp-svg-settings";
      svgPanel.setAttribute("role", "group");
      svgPanel.setAttribute("aria-label", "SVG 导出设置");
      const heading = document.createElement("strong");
      heading.textContent = "SVG 导出设置";
      const description = document.createElement("p");
      description.className = "fp-svg-hint";
      description.setAttribute("aria-live", "polite");
      const animation = document.createElement("div");
      animation.className = "fp-svg-animation";
      const fpsLabel = document.createElement("label");
      const fps = document.createElement("input");
      fps.type = "number";
      fps.min = 1;
      fps.max = 60;
      fps.value = animationOptions("svg").fps;
      fps.addEventListener("change", () => {
        settings.svgFps = Math.min(60, Math.max(1, Math.round(Number(fps.value) || 12)));
        fps.value = settings.svgFps;
        syncDuration();
      });
      fpsLabel.append("SVG 帧率 ", scrubExportNumber(fps), " fps");
      const loopLabel = document.createElement("label");
      const loop = document.createElement("input");
      loop.type = "checkbox";
      loop.checked = settings.svgLoop !== false;
      loop.addEventListener("change", () => { settings.svgLoop = loop.checked; syncDuration(); });
      loopLabel.append(loop, " 循环播放");
      animation.append(fpsLabel, loopLabel);
      vectorControls = buildSvgControls(settings, workset, drawPreview);

      function syncSvgMode() {
        const mode = svgMode();
        animation.hidden = mode === "still";
        description.textContent = mode === "bitmap" ? "以单张内嵌 PNG 图集播放，保留原画面。"
          : mode === "vector" ? "逐帧播放矢量路径，不内嵌位图。"
          : "每帧生成独立的矢量 SVG，打包为 ZIP。";
        vectorControls.sync(mode);
        drawPreview();
        if (zipPanel) {
          zipPanel.style.display = mode === "vector" ? "none" : "";
          zipPanel.querySelector(".zip-settings-title span").textContent = mode === "bitmap" ? "SVG 位图图集设置" : "SVG 序列命名";
          for (const control of segControls) control.closest(".sheet-row").style.display = mode === "bitmap" ? "" : "none";
          for (const row of [namingInput.closest(".sheet-row"), zipPanel.querySelector(".sheet-naming-preview")])
            row.style.display = mode === "still" ? "" : "none";
          syncNamingPreview();
        }
        syncDuration();
      }
      const modeRow = buildChoiceRow("内容模式", SVG_CHOICES, svgMode(), (value) => {
        settings.svgMode = value;
        syncSvgMode();
      });
      modeRow.setAttribute("role", "group");
      modeRow.setAttribute("aria-label", "内容模式");
      svgPanel.append(heading, modeRow, animation, vectorControls.panel, description);
      zipPanel?.before(svgPanel);
      syncSvgMode();
    }

    function applyFormat(format, label) {
      const previous = currentFormat;
      if (previous !== format) {
        clearExportDone();
        stopPreview();
        if (mediaPreview(previous) || mediaPreview(format)) previewIndex = 0;
      }
      if (currentFormat !== format && formatPanel) {
        formatPanel.remove();
        formatPanel = null;
      }
      if (currentFormat !== format && !settings.frameNamingDirty && frameNaming === defaultNaming(currentFormat)) {
        frameNaming = defaultNaming(format);
        namingInput.value = frameNaming;
        settings.frameNamingTemplate = frameNaming;
        syncNamingPreview();
      }
      currentFormat = format;
      activateChip(formatChips, (text) => text === label);
      if (exportLabel) exportLabel.textContent = `导出 ${label}`;
      // 图像序列类格式才有 PNG 质量与压缩档位设置
      const pngBased = format === "single-png" || format === "zip" || format === "apng" || format === "atlas";
      if (zipPanel && format !== "svg") {
        zipPanel.style.display = pngBased || format === "scml" ? "" : "none";
        // SCML 的纹理位深由独立设置控制。
        for (const [index, control] of segControls.entries()) {
          control.closest(".sheet-row").style.display = pngBased || (format === "scml" && index === 1) ? "" : "none";
        }
        zipPanel.querySelector(".zip-settings-title span").textContent = `${label} 导出设置`;
        const namingRows = [namingInput.closest(".sheet-row"), zipPanel.querySelector(".sheet-naming-preview")];
        for (const row of namingRows) {
          row.style.display = format === "apng" || format === "single-png" ? "none" : "";
        }
      }
      // 帧率对动画类格式有意义；GIF/APNG 有循环，GIF 额外有抖动，视频有画质
      ensureFormatPanel(format, label);
      atlasPreview.setActive(format === "atlas");
      speedRow.style.display = ["zip", "atlas"].includes(format) ? "" : "none";
      previewNote.hidden = format !== "gif";
      mountSvgSettings(format === "svg");
      updateResolutionControls(format);
      syncNamingPreview();
      syncDuration();
      const autoPlay = mediaPreview(format) || format === "gif" || (format === "svg" && svgMode() !== "still")
        || (previous !== format && ["gif", "scml", "svg", "zip"].includes(previous) && ["scml", "zip"].includes(format));
      if (autoPlay && !comparison.active() && playTimer === null) startPreview();
    }

    function applyResolution(label) {
      resolutionLabel = label;
      drawPreview();
      if (customDimensions) customDimensions.hidden = label !== "自定义";
      activateChip(resolutionChips, (text) => label === "原始" ? text.startsWith(label) : text === label);
    }

    for (const chip of formatChips) {
      const label = chip.textContent.trim();
      const format = FORMAT_BY_LABEL[label];
      if (!format) continue;
      chip.addEventListener("click", () => {
        applyFormat(format, label);
        if (format === "zip" || format === "single-png") settings.singlePng = format === "single-png";
        settings.exportFormat = format === "atlas" ? "sheet" : format === "single-png" ? "zip" : format;
      });
    }

    for (const chip of resolutionChips) {
      // "原始 (宽×高)" 这一档在比较时按前缀识别
      chip.addEventListener("click", () => {
        const label = chip.textContent.trim();
        const key = label.startsWith("原始") ? "原始" : label;
        applyResolution(key);
        const preset = RESOLUTIONS.find(({ label }) => label === key);
        if (preset) settings.exportResolution = preset.width ? String(preset.width) : "original";
        else if (key === "自定义") settings.exportResolution = "custom";
        else if (Object.hasOwn(mp4Resolutions, key)) settings.exportResolution = key;
      });
    }

    for (const [index, control] of segControls.entries()) {
      for (const item of control.querySelectorAll(".seg-item")) {
        item.addEventListener("click", () => {
          const label = item.textContent.trim();
          if (index === 0) {
            pngMode = label;
            settings.pngBitDepth = pngMode === "PNG-8" ? "8" : "32";
            activateSegment(control, label);
          } else {
            compressionLabel = label;
            settings.pngCompressionLevel = COMPRESSION_LEVELS.find(({ label }) => label === compressionLabel)?.level;
            activateSegment(control, label);
          }
        });
      }
    }

    // 预览：逐帧绘制 + 播放
    const previewCanvas = root.querySelector(".export-preview-canvas");
    const syncFrame = previewSlider(root.querySelector(".export-preview-frame-slider"), "预览帧", 1, workset.length, 1, (frame) => {
      if (mediaPreview(currentFormat)) stopPreview();
      previewIndex = frame - 1;
      drawPreview();
    });
    customDimensions?.addEventListener("input", drawPreview);
    customDimensions?.addEventListener("change", drawPreview);
    const previewInput = root.querySelector(".export-preview-frame-input input");
    const previewFrameTotal = root.querySelectorAll(".export-preview-frame-info span")[1] || null;
    const previewDims = [...root.querySelectorAll(".export-preview-dim span")];
    const exportFramesPreview = workset;
    const gifPreview = createGifPreview(previewCanvas, workset.length, (index, ctx, geometry) => {
      const frame = workset[index];
      const { canvas } = prepareExportRaster(frame, geometry);
      try {
        ctx.drawImage(canvas, 0, 0, ctx.canvas.width, ctx.canvas.height);
      } finally {
        if (canvas !== frame.canvas) releaseCanvas(canvas);
      }
    }, () => {
      if (currentFormat === "gif") drawPreview({ keepClock: true });
    });
    exportStage.stop = () => {
      gifPreview.clear();
      stopPreview();
    };
    exportStage.redraw = () => {
      gifPreview.clear();
      drawPreview();
    };
    const atlasPreview = createAtlasPreview(root, workset, settings, exportRasterGeometry, prepareExportRaster, stopPreview);

    function exportRasterGeometry() {
      if (currentFormat === "mp4") return mp4Geometry(resolutionLabel, settings, width, height);
      if (resolutionLabel === "自定义") return customExportGeometry(settings, width, height);
      const target = parseResolutionLabel(resolutionLabel, width, height);
      return resolutionChanged(target, width, height) ? target : null;
    }

    // Preview tracing and downloads must see the same composed, resized source pixels.
    function prepareExportRaster(frame, geometry) {
      const composed = withGlobalLayers(frame.canvas);
      if (!geometry) return composed === frame.canvas ? frame : { ...frame, canvas: composed };
      try {
        const input = { ...frame, canvas: composed };
        return geometry.resize ? resizeCustomExportFrames([input], geometry)[0]
          : scaleFrames([input], geometry.width, geometry.height)[0];
      } finally {
        if (composed !== frame.canvas) releaseCanvas(composed);
      }
    }

    function drawPreview({ keepClock = false, playing = false } = {}) {
      if (!previewCanvas || !exportFramesPreview.length) return;
      if (currentFormat === "atlas") atlasPreview.refresh();
      previewIndex = (previewIndex + exportFramesPreview.length) % exportFramesPreview.length;
      const original = exportFramesPreview[previewIndex].canvas;
      const composed = withGlobalLayers(original);
      try {
        const gif = currentFormat === "gif" ? animationOptions("gif") : null;
        const geometry = exportRasterGeometry();
        if (!gif) gifPreview.clear();
        previewDims[0].textContent = renderExportPreview(
          previewCanvas, composed, geometry, gif,
          gif && (() => gifPreview.paint(previewIndex, gif, geometry, playing)),
        );
      } finally {
        if (composed !== original) releaseCanvas(composed);
      }
      vectorControls?.paint(previewCanvas, previewIndex, prepareExportRaster, exportRasterGeometry());
      syncFrame(previewIndex + 1);
      // A background palette refresh must not overwrite a frame number being typed before blur.
      if (previewInput && (!keepClock || document.activeElement !== previewInput)) {
        previewInput.value = String(previewIndex + 1);
      }
      if (previewFrameTotal) previewFrameTotal.textContent = `/${exportFramesPreview.length}帧`;
      if (compareBody) renderCompare();
      comparison.sync();
      if (!keepClock && playTimer !== null) schedulePreview();
    }

    let previewDelays = [];
    let playLimit = 0;
    function syncDuration() {
      const options = animationOptions(currentFormat);
      const freeSpeed = currentFormat === "single-png" || currentFormat === "zip" || (currentFormat === "atlas" && !settings.sheetDescTres);
      const timing = exportPreviewTiming(currentFormat, workset, options, freeSpeed ? previewSpeed : null);
      previewDelays = timing.delays;
      previewDims[1].textContent = timing.rate;
      previewDims[2].textContent = timing.duration;
      playLimit = ["gif", "scml", "svg", "apng"].includes(currentFormat) ? options.loop : 0;
      completedPlays = 0;
      if (playTimer !== null) schedulePreview();
    }

    function startPreview() {
      if (workset.length <= 1 || exportButton.dataset.busy === "1") return;
      completedPlays = 0;
      if (playLimit && previewIndex === workset.length - 1) {
        previewIndex = 0;
        drawPreview();
      }
      schedulePreview();
    }

    function stopPreview() {
      clearTimeout(playTimer);
      playTimer = null;
      playButton.setAttribute("aria-label", "播放预览");
    }

    function schedulePreview() {
      clearTimeout(playTimer);
      playButton.setAttribute("aria-label", "暂停预览");
      playTimer = setTimeout(() => {
        playTimer = null;
        if (!previewCanvas.isConnected) return;
        if (playLimit && previewIndex === workset.length - 1 && ++completedPlays >= playLimit) {
          stopPreview();
          return;
        }
        previewIndex += 1;
        drawPreview({ playing: true });
        schedulePreview();
      }, Math.max(1, previewDelays[previewIndex]));
    }

    root.querySelectorAll(".export-preview-nav-btn").forEach((button, index) => {
      button.addEventListener("click", () => {
        if (mediaPreview(currentFormat)) stopPreview();
        const next = previewIndex + (index === 0 ? -1 : 1);
        previewIndex = mediaPreview(currentFormat) ? next : Math.max(0, Math.min(next, workset.length - 1));
        drawPreview();
      });
    });
    const frameWrap = previewInput.closest(".export-preview-frame-input-wrap");
    frameWrap.dataset.max = String(workset.length);
    previewInput.setAttribute("aria-label", "预览帧号");
    bindNumberScrub(frameWrap, previewInput, {
      read: () => previewIndex + 1,
      change(value) {
        stopPreview();
        previewIndex = value - 1;
        drawPreview();
      },
      commit: () => {},
    });
    previewInput?.addEventListener("change", () => {
      const value = Number(previewInput.value);
      if (Number.isFinite(value)) {
        previewIndex = Math.max(0, Math.min(exportFramesPreview.length - 1, Math.round(value) - 1));
        drawPreview();
      }
    });

    const playButton = root.querySelector(".export-preview-play-btn");
    bindButton(playButton, () => {
      if (playTimer !== null) stopPreview();
      else startPreview();
    }, "播放预览");

    const speedRow = root.querySelector(".export-preview-speed-row");
    const previewNote = document.createElement("div");
    previewNote.className = "fp-export-hint";
    previewNote.textContent = "预览显示未压缩画面，GIF 的色彩和播放节奏请以导出文件为准。";
    speedRow.after(previewNote);
    const syncSpeed = previewSlider(speedRow.querySelector(".export-preview-speed-slider"), "播放速度", 50, 500, 10, (value) => {
      previewSpeed = value;
      syncDuration();
    });
    syncSpeed(previewSpeed);

    const comparison = mountExportCompare(comparePanel, {
      session: exportStage.comparison,
      frames: workset, canvas: previewCanvas, redraw: drawPreview, mainIndex: () => previewIndex,
      seek(index) { previewIndex = index; drawPreview(); },
      delays: () => previewDelays, stop: stopPreview,
    });
    if (exportStage.comparison.expanded) ensureCompareBody();
    applyFormat(currentFormat, storedFormatLabel ?? "ZIP");
    activateSegment(segControls[0], pngMode);
    activateSegment(segControls[1], compressionLabel);
    syncNamingPreview();

    function beginExportProgress() {
      const host = root.querySelector(".export-actions-divider");
      if (!host) return null;
      host.querySelector(".export-done")?.remove();
      host.querySelector(".exporting")?.remove();
      exportButton.style.display = "none";
      const box = document.createElement("uni-view");
      box.className = "exporting";
      box.innerHTML = `
        <uni-text class="progress-label"><span>正在加载导出组件...</span></uni-text>
        <uni-view class="export-progress-row">
          <uni-view class="export-progress-bar-wrap">
            <uni-view class="progress-bar-bg" role="progressbar" aria-label="导出进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><uni-view class="progress-bar-fill export-progress-fill" style="width: 0%;"></uni-view></uni-view>
            <uni-text class="progress-percent"><span>0%</span></uni-text>
          </uni-view>
          <uni-view class="btn-text" data-role="cancel"><uni-text class="btn-text-danger"><span>取消</span></uni-text></uni-view>
        </uni-view>`;
      host.appendChild(box);
      return box;
    }

    function updateExportProgress(box, done, total, stage = "encoding") {
      if (!box) return;
      const stages = {
        preparing: [0, 24, "正在准备帧"],
        denoising: [12, 24, "正在降噪"],
        composing: [10, 24, "正在合成"],
        encoding: [24, 77, "正在编码"],
        compressing: [77, 94, "正在压缩"],
        zipping: [94, 99, "正在打包"],
        muxing: [94, 99, "正在封装视频"],
      };
      const [start, end, text] = stages[stage] ?? stages.encoding;
      const ratio = total > 0 ? Math.max(0, Math.min(1, done / total)) : 0;
      const bar = box.querySelector('[role="progressbar"]');
      const previous = Number(bar.getAttribute("aria-valuenow"));
      const percent = stage === "done" ? 100 : Math.max(previous, Math.round(start + (end - start) * ratio));
      bar.setAttribute("aria-valuenow", String(percent));
      box.querySelector(".progress-label span").textContent = stage === "done" ? "导出完成" : text;
      box.querySelector(".export-progress-fill").style.width = `${percent}%`;
      box.querySelector(".progress-percent span").textContent = `${percent}%`;
    }

    function clearExportDone() {
      const done = root.querySelector(".export-actions-divider .export-done");
      if (!done) return;
      done.remove();
      exportButton.style.display = "";
    }

    function showExportDone(result) {
      const host = root.querySelector(".export-actions-divider");
      if (!host) return;
      const name = result?.fileName || "";
      const size = result?.blob?.size ? formatFileSize(result.blob.size) : "";
      const detail = [name ? `📁 ${name}` : "", size, "文件已下载"].filter(Boolean).join(" · ");
      const done = document.createElement("uni-view");
      done.className = "export-done";
      done.innerHTML = `
        <uni-view class="export-done-info">
          <uni-text class="export-done-title"><span>✅ 导出完成！</span></uni-text>
          <uni-text class="export-done-detail"><span>${escapeHtml(detail)}</span></uni-text>
        </uni-view>
        <uni-view class="export-done-actions">
          <uni-view class="btn-secondary btn-mini" data-role="again"><uni-text class="btn-text-primary"><span>重新导出</span></uni-text></uni-view>
          <uni-view class="btn-primary btn-mini" data-role="new"><uni-text class="btn-text-white"><span>处理新文件</span></uni-text></uni-view>
        </uni-view>`;
      host.appendChild(done);
      done.querySelector('[data-role="again"]')?.addEventListener("click", clearExportDone);
      done.querySelector('[data-role="new"]')?.addEventListener("click", () => renderEmpty());
    }

    exportButton?.addEventListener("click", async () => {
      const source = exportableFrames();
      if (exportButton.dataset.busy === "1" || source.length === 0) return;
      exportButton.dataset.busy = "1";
      const resumePlayback = playTimer !== null;
      stopPreview();
      comparison.pause();
      const prefix = (prefixInput?.value || "framepacker").trim() || "framepacker";
      const animation = animationOptions(currentFormat);
      const fps = animation.fps;
      const geometry = exportRasterGeometry();
      const options = buildExportOptions({
        formatId: currentFormat,
        frameWidth: width,
        frameHeight: height,
        resolutionLabel,
        pngMode,
        compressionLabel,
        prefix,
        fps,
      });
      const controller = new AbortController();
      const progressBox = beginExportProgress();
      progressBox?.querySelector('[data-role="cancel"]')?.addEventListener("click", () => controller.abort());
      // The user may have unfolded the source and organizer above this export.
      // A workset change would otherwise replace the running encoder's progress/cancel UI.
      const lockedSteps = root.parentElement.querySelectorAll(":scope > .step-completed:not([inert])");
      for (const step of lockedSteps) step.inert = true;
      // Keep the in-flight result attached to its format, without enabling previously disabled chips.
      const lockedFormats = formatChips.filter((chip) => !chip.disabled);
      for (const chip of lockedFormats) chip.disabled = true;
      const exportFrames = [];
      try {
        for (const frame of source) exportFrames.push(prepareExportRaster(frame, geometry));
        const result = await runExport(currentFormat, exportFrames, {
          ...options,
          ...(geometry && { width: geometry.width, height: geometry.height }),
          frameNaming,
          quality: animation.qualityRatio,
          qualityName: animation.quality,
          codec: animation.codec,
          gifAlphaThreshold: animation.gifAlphaThreshold,
          gifColorMode: animation.gifColorMode,
          gifExportAlphaMode: animation.gifExportAlphaMode,
          gifDenoiseLevel: animation.gifDenoiseLevel,
          loop: animation.loop,
          sourceTiming: animation.sourceTiming,
          dither: animation.dither,
          gifCompressionLevel: animation.gifCompressionLevel,
          svgMode: currentFormat === "svg" ? svgMode() : undefined,
          svgLoop: settings.svgLoop !== false,
          svgVector: settings.svgVector,
          columns: atlasColumns,
          ...atlasExportOptions(settings),
          pngBitDepth: scmlBitDepth,
          looping: settings.scmlLoop !== false,
          signal: controller.signal,
          onProgress: (done, total, stage) => updateExportProgress(progressBox, done, total, stage),
        });
        progressBox?.remove();
        showExportDone(result ?? {});
      } catch (error) {
        progressBox?.remove();
        exportButton.style.display = "";
        // 用户主动取消：静默收尾，不弹错误
        if (error.name !== "AbortError") {
          console.error("[export] 失败", error);
          globalThis.alert?.(`导出失败: ${error.message}`);
        }
      } finally {
        for (const [i, { canvas }] of exportFrames.entries())
          if (canvas !== source[i].canvas) releaseCanvas(canvas);
        for (const step of lockedSteps) step.inert = false;
        for (const chip of lockedFormats) chip.disabled = false;
        delete exportButton.dataset.busy;
        if (resumePlayback && previewCanvas.isConnected && !comparison.active()) startPreview();
      }
    });
  }
  /** 参与导出的帧：默认全部，取消勾选的帧跳过 */
  function exportableFrames() {
    return frames.filter((frame) => frame.selected !== false);
  }

  renderEmpty();
  return { reset: renderEmpty, getFrames: () => frames, importFiles, renderStep2, renderStep3 };
}
