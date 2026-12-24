export function createAutomaticOptions() {
  const panel = document.createElement("section");
  panel.className = "editor-rectangle-options editor-automatic-options";
  panel.setAttribute("aria-label", "自动选区参数");
  panel.hidden = true;
  panel.innerHTML = `
    <div class="editor-rectangle-hint">⌨ Shift 加选 · Alt 减选</div>
    <details>
      <summary>✨ 自动选择</summary>
      <p>点击当前图层中的对象进行选择，拖拽可圈选多个对象</p>
      <label>容差:
        <span class="fp-drag-input-hint" data-min="0" data-max="100" data-step="1">
          <input type="number" aria-label="自动选区容差" min="0" max="100" value="15" class="ppp-input">
        </span>
      </label>
      <label title="补齐选区内部的小孔洞，不会连接透明区域两侧的对象。">
        <span>填充孔洞: <span aria-hidden="true">ⓘ</span></span>
        <input type="checkbox" aria-label="自动选区填充孔洞" checked>
      </label>
      <label data-axis hidden>轴向锁定:
        <input type="checkbox" aria-label="自动选区轴向锁定">
      </label>
    </details>`;
  panel.querySelector("details").open = matchMedia("(min-width: 1001px)").matches;
  const tolerance = panel.querySelector('input[type="number"]');
  const holes = panel.querySelector('input[type="checkbox"]');
  const value = () => Math.min(100, Math.max(0, Math.round(tolerance.valueAsNumber || 0)));
  return { panel, input: tolerance, holes, get tolerance() { return value(); }, get fillHoles() { return holes.checked; } };
}
