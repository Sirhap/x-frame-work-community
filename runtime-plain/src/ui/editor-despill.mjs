import { despillImageData, pickReferenceColor } from "../../../runtime/runtime/pixel-operations.mjs";

export function mountDespillTool({ overlay, toolbar, canvas, editor, clientToCanvas, canApply }) {
  const controls = document.createElement("div");
  controls.className = "editor-despill-controls";
  controls.hidden = true;
  controls.setAttribute("role", "group");
  controls.setAttribute("aria-label", "去色溢");
  controls.innerHTML = `
    <strong>🎨 去色溢</strong>
    <label>强度 <input type="range" aria-label="去色溢强度" min="0" max="100" step="1" value="100"><output>100%</output></label>
    <span role="status"></span>`;
  toolbar.after(controls);
  const slider = controls.querySelector("input");
  const output = controls.querySelector("output");
  const status = controls.querySelector("[role=status]");
  function showStrength() {
    output.value = slider.value + "%";
    status.textContent = "点击背景色，去除当前图层的同色溢色";
  }
  slider.addEventListener("input", showStrength);

  canvas.addEventListener("pointerdown", (event) => {
    if (controls.hidden || event.button !== 0 || !event.isPrimary || event.defaultPrevented || !canApply()) return;
    const point = clientToCanvas(event);
    if (!point) return;
    event.preventDefault();
    const strength = slider.valueAsNumber / 100;
    if (!strength) {
      status.textContent = "强度为 0，图层未改变";
      return;
    }
    const ctx = canvas.getContext("2d");
    const before = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const refColor = pickReferenceColor(before, point.x, point.y);
    if (!refColor) {
      status.textContent = "请点击颜色均匀、非透明的背景区域";
      return;
    }

    // Store the sampled RGB, not the location: project replay must use this exact reference.
    const operation = { type: "despill", refColor, strength };
    const result = new ImageData(before.data.slice(), before.width, before.height);
    despillImageData(result, operation);
    let i = 0;
    while (i < result.data.length && result.data[i] === before.data[i]) i++;
    if (i === result.data.length) {
      status.textContent = "未检测到该颜色的溢色";
      return;
    }
    ctx.putImageData(result, 0, 0);
    editor.recordHistory("去色溢", before, operation);
    status.textContent = `已去除当前图层的溢色 · 取样 RGB(${refColor.join(", ")})`;
  });

  return (active) => {
    overlay.classList.toggle("editor-despilling", active);
    controls.hidden = !active;
    if (active) {
      slider.value = "100";
      showStrength();
    }
  };
}
