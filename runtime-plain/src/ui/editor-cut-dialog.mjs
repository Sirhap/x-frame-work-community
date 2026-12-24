import { alphaBoundingBox } from "../../../runtime/runtime/atlas-export.mjs";
import { atlasCells, atlasGrid, sliceAtlasGrid } from "../../../runtime/runtime/atlas-grid-intake.mjs";
import { releaseCanvas } from "../../../runtime/runtime/canvas-resize.mjs";
import { attachAtlasPreview } from "./atlas-preview.mjs";
import { bindNumberScrub } from "./number-scrub.mjs";

const fields = [
  ["rows", "行", 1],
  ["cols", "列", 1],
  ["padH", "水平间距"],
  ["padV", "垂直间距"],
  ["borderTop", "上"],
  ["borderBottom", "下"],
  ["borderLeft", "左"],
  ["borderRight", "右"],
  ["offsetX", "水平偏移", -9999, 9999, 40],
  ["offsetY", "垂直偏移", -9999, 9999, 40],
];

function field([key, label, min = 0, max = 64, step = 1]) {
  return `<label>${label}<span class="fp-drag-input-hint" data-min="${min}" data-max="${max}" data-step="${step}">
    <input name="${key}" aria-label="${label}" type="number" min="${min}" max="${max}" value="${Math.max(0, min)}" required>
    </span></label>`;
}

/** Unlike frame output, layer tiles retain their original anchors even when transparent edges are trimmed. */
function layerTiles(source, options) {
  const positions = [...atlasCells(atlasGrid(source, options), options)];
  return sliceAtlasGrid([source], { ...options, trimEdges: false }).map(({ canvas, index }) => {
    const position = positions[index];
    const bounds = options.trimEdges && alphaBoundingBox(canvas);
    if (!bounds || (bounds.w === canvas.width && bounds.h === canvas.height)) return { canvas, ...position };
    const { x, y, w, h } = bounds;
    const cropped = document.createElement("canvas");
    cropped.width = w;
    cropped.height = h;
    cropped.getContext("2d").drawImage(canvas, x, y, w, h, 0, 0, w, h);
    releaseCanvas(canvas);
    return { canvas: cropped, index, cellX: position.cellX + x, cellY: position.cellY + y };
  });
}

/** Split a saved frame using the same grid, clipping, ordering and transparency rules as intake. */
export function openEditorCutDialog(host, source, createFrames, createLayers) {
  const { width, height } = source;
  const dialog = document.createElement("dialog");
  dialog.className = "editor-cut-dialog";
  dialog.setAttribute("aria-label", "切割当前帧");
  dialog.innerHTML = `<header>切割当前帧<button aria-label="关闭" data-close>×</button></header>
    <main><section>
      <div class="cut-stage"><div class="step1-confirm-canvas-preview"><canvas aria-label="切割画面"></canvas></div>
        <div class="cut-nav" hidden><button aria-label="上一张">‹</button><output></output><button aria-label="下一张">›</button></div>
      </div>
      <footer><span>新帧尺寸为画布 ${width}×${height}，切割内容按原像素居中放置</span></footer>
    </section><form class="sheet-split-panel">
      <div role="status"></div>
      <h4>基础</h4><div class="cut-grid">${fields.slice(0, 4).map(field).join("")}</div>
      <div class="cut-row">排列顺序<div><button type="button" name="rowFirst">行优先</button><button type="button" name="columnFirst">列优先</button></div></div>
      <h4>边距 / 偏移</h4><div class="cut-grid">${fields.slice(4).map(field).join("")}</div>
      <h4>帧处理</h4><div class="cut-grid">
        <label><input type="checkbox" name="dropEmpty" checked>丢弃空白帧</label>
        <label><input type="checkbox" name="keepPartial">保留不完整帧</label>
        <label><input type="checkbox" name="trimEdges">透明边缘裁切</label>
        ${field(["trimThreshold", "阈值", 0, 254])}
      </div>
      <div class="cut-row">输出到<div><button type="button" name="toFrames">新帧</button><button type="button" name="toLayers">新图层</button></div></div>
      <div class="cut-actions"><button type="button" data-close>取消</button><button type="submit" disabled>创建</button></div>
    </form></main>`;
  const form = dialog.querySelector("form");
  const controls = form.elements;
  const status = form.querySelector("[role=status]");
  const submit = form.querySelector('[type="submit"]');
  const stage = dialog.querySelector(".cut-stage");
  const canvas = stage.querySelector("canvas");
  const nav = stage.querySelector(".cut-nav");
  const options = { columnFirst: false };
  const atlas = { sources: [source], numbers: new Map() };
  let layers = false,
    result = false,
    index = 0,
    cells = [],
    pending = false;
  const hint = dialog.querySelector("footer span");
  const frameHint = hint.textContent;
  const drawGuides = attachAtlasPreview(stage, atlas, options, (next) => {
    result = next;
    paint();
  });
  dialog.querySelector("footer").append(dialog.querySelector(".split-preview-mode-switch"));

  function paint() {
    const image = result ? cells[index].canvas : source;
    const scale = Math.min(stage.clientWidth / image.width, stage.clientHeight / image.height);
    const box = canvas.parentElement;
    box.style.width = image.width * scale + "px";
    box.style.height = image.height * scale + "px";
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.getContext("2d").drawImage(image, 0, 0);
    drawGuides(options.rows * options.cols > 1, result, image, 0);
    nav.hidden = !result;
    nav.querySelector("output").value = `${index + 1} / ${cells.length}`;
    nav.firstElementChild.disabled = index === 0;
    nav.lastElementChild.disabled = index >= cells.length - 1;
  }

  function release() {
    for (const item of cells) releaseCanvas(item.canvas);
    cells = [];
  }

  function update() {
    if (pending) return;
    const multiple = Number(controls.rows.value) * Number(controls.cols.value) > 1;
    for (const input of form.querySelectorAll("input")) {
      input.disabled = !multiple && !["rows", "cols"].includes(input.name);
      options[input.name] = input.type === "checkbox" ? input.checked : input.valueAsNumber;
    }
    controls.trimThreshold.closest("label").hidden = !options.trimEdges;
    if (!options.trimEdges) options.trimThreshold = 0;
    for (const button of [controls.rowFirst, controls.columnFirst]) {
      button.disabled = !multiple;
      button.setAttribute("aria-pressed", String((button === controls.columnFirst) === options.columnFirst));
    }
    submit.disabled = true;
    if (!form.checkValidity()) {
      status.textContent = "请检查行、列和边距参数";
      return;
    }
    release();
    controls.toFrames.setAttribute("aria-pressed", String(!layers));
    controls.toLayers.setAttribute("aria-pressed", String(layers));
    hint.textContent = layers
      ? `新图层叠在当前帧最上层，每格内容保持原位置（画布 ${width}×${height} 不变）`
      : frameHint;
    cells = !multiple ? [] : layers ? layerTiles(source, options) : sliceAtlasGrid([source], options);
    atlas.empty = !cells.length;
    atlas.numbers = new Map(cells.map(({ index }, order) => [index, order + 1]));
    result = result && !!cells.length;
    index = 0;
    const count = multiple ? cells.length : 1;
    const tooLarge = count * width * height > 64 * 1024 * 1024;
    status.textContent =
      count < 2
        ? `切割至少需要 2 张（当前 ${count} 张），请增加行数或列数`
        : tooLarge
          ? "输出画布总尺寸过大，请减少行列数或缩小画布"
          : layers
            ? `将在当前帧创建 ${count} 个新图层`
            : `将创建 ${count} 张新帧`;
    submit.textContent = layers ? `创建 ${count} 个图层` : `创建 ${count} 张`;
    submit.disabled = tooLarge || count < 2;
    paint();
  }

  const observer = new ResizeObserver(paint);
  for (const wrapper of form.querySelectorAll(".fp-drag-input-hint")) {
    const input = wrapper.querySelector("input");
    bindNumberScrub(wrapper, input, { read: () => input.valueAsNumber || 0, change: update });
  }
  for (const button of dialog.querySelectorAll("[data-close]")) button.onclick = () => dialog.close();
  nav.firstElementChild.onclick = () => {
    index--;
    paint();
  };
  nav.lastElementChild.onclick = () => {
    index++;
    paint();
  };
  form.oninput = update;
  controls.toFrames.onclick = () => {
    layers = false;
    update();
  };
  controls.toLayers.onclick = () => {
    layers = true;
    update();
  };
  controls.rowFirst.onclick = () => {
    options.columnFirst = false;
    update();
  };
  controls.columnFirst.onclick = () => {
    options.columnFirst = true;
    update();
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (submit.disabled || pending) return;
    pending = dialog.inert = true;
    try {
      if (layers) {
        if (await createLayers(cells)) dialog.close();
      } else if (await createFrames(cells.map(({ canvas }) => canvas))) dialog.close();
    } finally {
      pending = dialog.inert = false;
    }
  };
  dialog.oncancel = (event) => {
    if (pending) event.preventDefault();
  };
  dialog.onclose = () => {
    observer.disconnect();
    release();
    releaseCanvas(canvas);
    dialog.remove();
  };
  host.append(dialog);
  dialog.showModal();
  update();
  observer.observe(stage);
  return dialog;
}
