import { setupPolygonCard } from "./polygon-options.mjs";
import { bindNumberScrub } from "./number-scrub.mjs";

const clamp = (number) => Math.max(0, Math.min(100, Math.round(number || 0)));

/** A numeric field can be scrubbed until focused; typing preserves intermediate empty values. */
export function bindSelectionTolerance(input, change) {
  input.addEventListener("input", () => change(clamp(input.valueAsNumber)));
  input.addEventListener("change", () => { input.value = String(clamp(input.valueAsNumber)); });
  bindNumberScrub(input.parentNode, input, { read: () => clamp(input.valueAsNumber), change });
}

export function createSelectionCard(name, title, controls = "") {
  const panel = document.createElement("section");
  panel.className = "editor-rectangle-options editor-automatic-options editor-selection-card";
  panel.setAttribute("aria-label", name + "参数");
  panel.hidden = true;
  panel.innerHTML = `
    <div class="editor-rectangle-hint">⌨ Shift 加选 · Alt 减选</div>
    <details>
      <summary>${title}</summary>
      ${controls}
      <label title="新建或加选时补齐内部封闭的小孔；留有缺口、贴边或过大的空白不填充。">
        <span>填充孔洞: <small>?</small></span>
        <input type="checkbox" aria-label="${name}填充孔洞" checked data-fill>
      </label>
    </details>`;
  panel.querySelector("details").open = matchMedia("(min-width: 1001px)").matches;
  return panel;
}

/** Selection tools share the hole switch and seed tolerance. Flood fill has its own settings. */
export function mountSelectionCards(container, automatic, rectangle, actions) {
  const lasso = createSelectionCard("套索", "套索");
  const wand = createSelectionCard("魔棒", "🪄 魔棒", `
    <label>容差:
      <span class="fp-drag-input-hint" data-min="0" data-max="100" data-step="1">
        <input type="number" class="ppp-input" aria-label="魔棒容差" min="0" max="100" value="15">
      </span>
    </label>
    <label title="勾选后只选取相连的相近颜色；取消则匹配整张图。">
      <span>连续: <small>?</small></span>
      <input type="checkbox" aria-label="连续" checked>
    </label>`);
  const polygon = createSelectionCard("多边形套索", "多边形套索", `
    <p>点击画布落点，点首顶点闭合</p>
    <label title="吸附到最近的倍角方向；按 &#96; 循环切换。">
      <span>角度吸附: <small>?</small></span>
      <button type="button" data-snap aria-expanded="false" aria-label="多边形角度吸附"></button>
    </label>`);
  const vertices = setupPolygonCard(polygon, actions);
  container.after(wand, lasso, polygon);
  const contiguous = wand.querySelector("input[type=checkbox]");
  const tolerance = wand.querySelector("input[type=number]");
  bindSelectionTolerance(tolerance, (value) => { automatic.input.value = String(value); });
  bindSelectionTolerance(automatic.input, (value) => { tolerance.value = String(value); });

  const holes = [rectangle.fill, automatic.holes, ...[wand, lasso, polygon].map((card) => card.querySelector("[data-fill]"))];
  for (const toggle of holes) {
    toggle.addEventListener("change", () => {
      for (const other of holes) other.checked = toggle.checked;
    });
  }
  return {
    contiguous, vertices,
    setTolerance(value) { tolerance.value = automatic.input.value = String(clamp(value)); },
    show(mode) {
      vertices.closeChooser();
      polygon.hidden = mode !== "polygon";
      wand.hidden = mode !== "wand";
      lasso.hidden = mode !== "lasso";
    },
  };
}
