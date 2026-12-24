import { atlasCells, atlasGrid } from "../../../runtime/runtime/atlas-grid-intake.mjs";

/** A display-resolution overlay, so guides never alter the sheet or scale its label font. */
export function attachAtlasPreview(preview, atlas, settings, select) {
  const overlay = document.createElement("canvas");
  overlay.className = "sheet-split-preview-slot";
  overlay.setAttribute("aria-hidden", "true");
  preview.querySelector(".step1-confirm-canvas-preview").append(overlay);
  const switcher = document.createElement("div");
  switcher.className = "seg-control split-preview-mode-switch";
  for (const [label, result] of [["原图", false], ["切割结果", true]]) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "seg-item seg-item-text";
    button.textContent = label;
    button.onclick = () => select(result);
    switcher.append(button);
  }
  preview.after(switcher);
  const card = document.createElement("div");
  card.className = "split-result-dirty-card";
  card.innerHTML = '<span role="status"></span><button type="button" aria-label="刷新">刷新</button>';
  preview.append(card);
  const refresh = card.querySelector("button");
  refresh.onclick = () => {
    select(true);
    if (card.hidden) switcher.lastChild.focus({ preventScroll: true });
  };
  let current, sourceIndex;
  function draw() {
    if (overlay.hidden || !current) return;
    const { width, height } = overlay.getBoundingClientRect();
    if (!width || !height) return;
    const ratio = window.devicePixelRatio || 1;
    overlay.width = Math.round(width * ratio);
    overlay.height = Math.round(height * ratio);
    const ctx = overlay.getContext("2d");
    ctx.scale(ratio, ratio);
    ctx.font = "bold 13px sans-serif";
    ctx.textBaseline = "middle";
    const grid = atlasGrid(atlas.sources[0], settings);
    const sx = width / current.width;
    const sy = height / current.height;
    const w = grid.cellWidth * sx;
    const h = grid.cellHeight * sy;
    // Shade the excluded border strips without sampling or touching source pixels.
    const { borderTop, borderBottom, borderLeft, borderRight } = settings;
    const strips = [
      [0, 0, width, borderTop * sy],
      [0, height - borderBottom * sy, width, borderBottom * sy],
      [0, 0, borderLeft * sx, height],
      [width - borderRight * sx, 0, borderRight * sx, height],
    ];
    for (const [left, top, stripW, stripH] of strips) {
      if (!stripW || !stripH) continue;
      ctx.save();
      ctx.beginPath();
      ctx.rect(left, top, stripW, stripH);
      ctx.clip();
      ctx.strokeStyle = "rgba(120,120,120,.25)";
      ctx.beginPath();
      for (let x = -height; x < width; x += 6 * sx) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x + height, height);
      }
      ctx.stroke();
      ctx.restore();
    }
    for (const { index, cellX, cellY } of atlasCells(grid, settings)) {
      const x = cellX * sx, y = cellY * sy;
      ctx.setLineDash([9, 6]);
      ctx.strokeStyle = "rgba(0,0,0,.4)";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x + 1.5, y + 1.5, Math.max(w - 3, 0), Math.max(h - 3, 0));
      const order = atlas.numbers.get(sourceIndex * grid.rows * grid.cols + index);
      const partial = cellX < 0 || cellY < 0 ||
        cellX + grid.cellWidth > current.width || cellY + grid.cellHeight > current.height;
      if (!order || partial) {
        ctx.fillStyle = order ? "rgba(234,179,8,.15)" : "rgba(239,68,68,.15)";
        ctx.fillRect(x, y, w, h);
        if (!order) continue;
      }
      const label = "#" + String(order).padStart(2, "0");
      const labelWidth = Math.ceil(ctx.measureText(label).width) + 12;
      if (w < labelWidth + 6 || h < 26) continue;
      ctx.fillStyle = "rgba(0,0,0,.83)";
      ctx.beginPath();
      ctx.roundRect(x + 3, y + 3, labelWidth, 20, 4);
      ctx.fill();
      ctx.fillStyle = "white";
      ctx.fillText(label, x + 9, y + 13.5);
    }
  }
  new ResizeObserver(draw).observe(overlay);
  return (active, result, canvas, index) => {
    sourceIndex = index;
    current = canvas;
    preview.classList.toggle("atlas-active", active);
    switcher.hidden = !active;
    overlay.hidden = !active || result;
    card.hidden = !result || (!atlas.dirty && !atlas.empty);
    preview.classList.toggle("atlas-pending", !card.hidden);
    card.firstChild.textContent = atlas.empty ? "切分结果为空（所有帧被丢弃）" : "参数已更改，请点击刷新查看结果";
    for (const button of switcher.children) {
      const selected = (button === switcher.lastChild) === result;
      button.setAttribute("aria-pressed", String(selected));
      button.classList.toggle("seg-item-active", selected);
      button.classList.toggle("seg-item-text-active", selected);
    }
    draw();
  };
}
