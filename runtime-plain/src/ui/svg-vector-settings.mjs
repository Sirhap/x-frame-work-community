import { keyIndices, traceVectorFrames, vectorSettings } from "../../../runtime/runtime/svg-trace.mjs";
import { releaseCanvas } from "../../../runtime/runtime/canvas-resize.mjs";

const MAX_PREVIEW_PIXELS = 2_000_000;
const MAX_PREVIEW_FRAMES = 120;

const choices = [["无损像素", "pixel"], ["简洁", "simple"], ["标准", "standard"], ["精细", "fine"], ["自定义", "custom"]];

function editKeys(panel, frames, options, apply) {
  const dialog = document.createElement("dialog");
  dialog.className = "fp-svg-keys";
  dialog.setAttribute("aria-label", "设置关键帧");
  dialog.innerHTML = `
    <strong>设置关键帧</strong>
    <div><span role="status"></span><button type="button">全选</button><button type="button">反选</button></div>
    <section aria-label="帧列表"></section>
    <footer><button type="button">取消</button><button type="button">自动选择</button>
      <button type="button" class="btn-primary">应用并关闭</button></footer>`;
  panel.append(dialog);
  let automatic = !options.keyFrameUids && !options.keys;
  const selected = new Set(keyIndices(frames, options));
  const [all, invert, cancel, auto, save] = dialog.querySelectorAll("button");
  const list = dialog.querySelector("section");
  const update = () => {
    dialog.querySelector("[role=status]").textContent = "关键帧 " + selected.size + "　过渡帧 " + (frames.length - selected.size);
    for (const [i, item] of [...list.children].entries()) {
      item.setAttribute("aria-pressed", String(selected.has(i + 1)));
      item.lastChild.textContent = String(i + 1) + (item.disabled ? " 固定" : automatic && selected.has(i + 1) ? " 自动" : "");
    }
  };
  for (const [i, frame] of frames.entries()) {
    const item = document.createElement("button");
    item.type = "button";
    item.setAttribute("aria-label", "第 " + (i + 1) + " 帧");
    item.disabled = i === 0 || i === frames.length - 1;
    const preview = document.createElement("canvas");
    preview.width = preview.height = 72;
    const { canvas } = frame;
    const ratio = Math.min(72 / canvas.width, 72 / canvas.height);
    const w = canvas.width * ratio, h = canvas.height * ratio;
    preview.getContext("2d").drawImage(canvas, (72 - w) / 2, (72 - h) / 2, w, h);
    item.append(preview, document.createElement("span"));
    item.onclick = () => {
      automatic = false;
      if (!selected.delete(i + 1)) selected.add(i + 1);
      update();
    };
    list.append(item);
  }
  all.onclick = invert.onclick = event => {
    automatic = false;
    for (let n = 2; n < frames.length; n++) {
      if (event.currentTarget === all || !selected.delete(n)) selected.add(n);
    }
    update();
  };
  auto.onclick = () => {
    automatic = true;
    selected.clear();
    for (const n of keyIndices(frames, {})) selected.add(n);
    update();
  };
  cancel.onclick = () => dialog.close();
  save.onclick = () => {
    const editable = new Set(frames.slice(1, -1).map(({ uid }) => uid));
    // Editing this workset should not remove pins on excluded frames or locked endpoints.
    const otherPins = (options.keyFrameUids ?? []).filter(uid => !editable.has(uid));
    const pins = frames.slice(1, -1).filter((_, i) => selected.has(i + 2)).map(({ uid }) => uid);
    apply(automatic ? null : [...pins, ...otherPins]);
    dialog.close();
  };
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  update();
  dialog.showModal();
}

export function buildSvgControls(settings, frames, onChange) {
  const panel = document.createElement("div");
  panel.className = "fp-svg-controls";
  panel.innerHTML = `
    <div class="fp-svg-smooth"><label><input type="checkbox"> 平滑过渡</label>
      <button type="button">设置关键帧</button></div>
    <div role="group" aria-label="画面质量"><span>画面质量</span></div>
    <details><summary>⚙ 高级参数</summary>
      <div><span>最大颜色数</span><input type="range" aria-label="最大颜色数" min="2" max="256">
        <input type="number" aria-label="最大颜色数" min="2" max="256"></div>
      <div><span>轮廓简化</span><input type="range" aria-label="轮廓简化" min="0" max="8" step="0.1">
        <input type="number" aria-label="轮廓简化" min="0" max="8" step="0.1"></div>
      <label><input type="checkbox"> 曲线平滑</label>
    </details>
    <p class="fp-svg-hint" role="status"></p>`;
  const quality = panel.querySelector("[role=group]");
  const details = panel.querySelector("details");
  const [smooth, colors, colorValue, tolerance, toleranceValue, curves] = panel.querySelectorAll("input");
  const keys = panel.querySelector("button");
  const hint = panel.querySelector("[role=status]");
  let mode = "bitmap";
  let value = vectorSettings(settings.svgVector, frames.length);
  let preview = null;
  let animation = null;

  function reset() {
    preview?.abort();
    preview = null;
    animation = null;
  }
  function update() {
    reset();
    const pixel = value.preset === "pixel";
    panel.hidden = mode === "bitmap";
    smooth.parentElement.parentElement.hidden = mode !== "vector" || frames.length < 3;
    smooth.checked = value.smooth && !pixel;
    keys.hidden = !smooth.checked;
    keys.textContent = "设置关键帧" + ((value.keyFrameUids || value.keys) ? " (" + keyIndices(frames, value).length + ")" : "");
    for (const button of quality.querySelectorAll("button"))
      button.setAttribute("aria-pressed", String(button.dataset.preset === value.preset));
    colors.value = colorValue.value = value.colors;
    tolerance.value = toleranceValue.value = value.tolerance;
    curves.checked = !pixel && value.curves;
    updateHint();
  }
  function updateHint() {
    hint.textContent = value.preset === "pixel" ? "保留像素轮廓与原色。调整高级参数可切换到自定义描摹。"
      : mode === "vector" && value.smooth ? "保留首尾和选定的关键帧，在相邻关键帧之间平滑轮廓。复杂画面回退到逐帧描摹。"
      : "矢量描摹适合图标与插画。颜色越少、简化程度越高，细节越少。";
  }
  function change(patch) {
    value = vectorSettings({ ...value, ...patch }, frames.length);
    settings.svgVector = value;
    update();
    onChange();
  }
  for (const [label, preset] of choices) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.dataset.preset = preset;
    button.onclick = () => {
      if (preset === "custom") details.open = true;
      change({ preset, smooth: preset !== "pixel" && value.smooth });
    };
    quality.append(button);
  }
  for (const [range, number, name] of [[colors, colorValue, "colors"], [tolerance, toleranceValue, "tolerance"]]) {
    range.oninput = number.onchange = event => {
      const v = event.currentTarget.valueAsNumber;
      change({ preset: "custom", [name]: Number.isFinite(v) ? v : value[name] });
    };
  }
  curves.onchange = () => change({ preset: "custom", curves: curves.checked });
  smooth.onchange = () => change({ smooth: smooth.checked, preset: value.preset === "pixel" ? "fine" : value.preset });
  keys.onclick = () => editKeys(panel, frames, value, keyFrameUids => change({ keys: null, keyFrameUids }));

  // Only render vector markup generated from local canvas pixels. Never parse, mount
  // or execute imported markup. Bound preview cost separately from export budgets.
  function paint(canvas, index, prepareRaster, geometry) {
    if (mode === "bitmap" || value.preset === "pixel") return;
    const id = JSON.stringify(geometry);
    if (animation?.id !== id) reset();
    const pixels = geometry ? geometry.width * geometry.height * frames.length
      : frames.reduce((total, { canvas }) => total + canvas.width * canvas.height, 0);
    if (frames.length > MAX_PREVIEW_FRAMES || pixels > MAX_PREVIEW_PIXELS) {
      hint.textContent = "素材较大，预览显示原图；下载时按所选参数描摹。";
      return;
    }
    if (!preview) {
      updateHint();
      preview = new AbortController();
      const { signal } = preview;
      const cache = animation = { id, images: [], index };
      const options = { ...value, smooth: mode === "vector" && value.smooth };
      const animate = mode === "vector";
      const render = async () => {
        if (signal.aborted || !panel.isConnected) return;
        const sources = [];
        try {
          for (const frame of frames) sources.push(prepareRaster(frame, geometry));
          const width = Math.max(...sources.map(({ canvas }) => canvas.width));
          const height = Math.max(...sources.map(({ canvas }) => canvas.height));
          for await (const paths of traceVectorFrames(sources, options, signal)) {
            if (signal.aborted || !panel.isConnected) return;
            const source = sources[cache.images.length].canvas;
            const w = animate ? width : source.width;
            const h = animate ? height : source.height;
            const image = new Image();
            const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '">' + paths + '</svg>';
            image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
            await image.decode();
            if (signal.aborted || !panel.isConnected) return;
            cache.images.push(image);
            if (cache.index === cache.images.length - 1) draw(image);
          }
        } finally {
          for (const [i, { canvas }] of sources.entries())
            if (canvas !== frames[i].canvas) releaseCanvas(canvas);
        }
      };
      setTimeout(() => render().catch(() => {
        if (!signal.aborted && panel.isConnected) hint.textContent = "矢量预览不可用，当前预览显示原图。";
      }), 80);
    }
    function draw(image) {
      const ctx = canvas.getContext("2d");
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    }
    animation.index = index;
    if (animation.images[index]) draw(animation.images[index]);
  }
  return { panel, paint, reset, sync(next) { mode = next; update(); } };
}
