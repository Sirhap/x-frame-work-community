import { fillSelectionHoles } from "../editor/selection-holes.mjs";

export function mountRectangleOptions(container) {
  const panel = document.createElement("section");
  panel.className = "editor-rectangle-options";
  panel.hidden = true;
  panel.setAttribute("aria-label", "矩形选区设置");
  panel.innerHTML = `
    <div class="editor-rectangle-hint">⌨ Shift 加选 · Alt 减选</div>
    <details>
      <summary>矩形</summary>
      <label title="按拖动的长边绘制正方形，Shift 仍可用于加选。">
        <span>正方形：<span aria-hidden="true">ⓘ</span></span>
        <input type="checkbox" aria-label="正方形">
      </label>
      <label title="加选后自动补齐选区内部的小孔洞，不会填充缺口或较大的空白。">
        <span>填充孔洞：<span aria-hidden="true">ⓘ</span></span>
        <input type="checkbox" aria-label="填充孔洞" checked>
      </label>
    </details>`;
  panel.querySelector("details").open = window.innerWidth > 1000;
  const [square, fill] = panel.querySelectorAll("input");
  container.after(panel);
  return { panel, square, fill };
}

export function rectangleEnd(start, point, square) {
  if (!square) return point;
  const dx = point.x - start.x;
  const dy = point.y - start.y;
  const side = Math.max(Math.abs(dx), Math.abs(dy));
  return { x: start.x + (dx < 0 ? -side : side), y: start.y + (dy < 0 ? -side : side) };
}

// A replacement rectangle has no holes. Fill only after adding to an existing
// mask, never when subtracting: the user may have just cut the hole deliberately.
export function rectangleHoles(mask, width, height) {
  // 贴边选区不补洞。上限为根据公开样例估算的选区面积比例。
  for (let x = 0; x < width; x++) {
    if (mask[x] || mask[(height - 1) * width + x]) return null;
  }
  for (let y = 0; y < height; y++) {
    if (mask[y * width] || mask[(y + 1) * width - 1]) return null;
  }
  const extra = fillSelectionHoles(mask, width, height, 0.10);
  let changed = false;
  for (let i = 0; i < extra.length; i++) {
    if (mask[i]) extra[i] = 0;
    else if (extra[i]) changed = true;
  }
  return changed ? extra : null;
}
