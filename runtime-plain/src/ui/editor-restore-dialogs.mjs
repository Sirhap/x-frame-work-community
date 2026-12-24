import { areColorsDistinguishable } from "../../../runtime/runtime/black-edge-recovery.mjs";
import {
  renderEditorBlackEdge,
  renderEditorEdgeRestore,
} from "../../../runtime/runtime/editor-project-replay.mjs";

function hexBytes(value) {
  return [1, 3, 5].map((offset) => Number.parseInt(value.slice(offset, offset + 2), 16));
}

/** 把预览上的点击换算成源图像素坐标，并取出该点颜色。 */
function samplePoint(preview, source, event) {
  const bounds = preview.getBoundingClientRect();
  const x = Math.min(
    source.width - 1,
    Math.max(0, Math.floor(((event.clientX - bounds.left) * source.width) / bounds.width)),
  );
  const y = Math.min(
    source.height - 1,
    Math.max(0, Math.floor(((event.clientY - bounds.top) * source.height) / bounds.height)),
  );
  const offset = (y * source.width + x) * 4;
  return {
    point: { nx: x / source.width, ny: y / source.height },
    hex:
      "#" +
      Array.from(source.data.subarray(offset, offset + 3), (byte) => byte.toString(16).padStart(2, "0")).join(""),
  };
}


function mountRestoreDialog(host, config) {
  const dialog = document.createElement("dialog");
  dialog.className = "fp-editor-dialog fp-sampling-dialog";
  dialog.setAttribute("aria-label", config.title);
  dialog.innerHTML = config.template;
  const form = dialog.querySelector("form");
  const preview = form.querySelector("canvas");
  const submit = form.querySelector('[type="submit"]');
  const error = form.querySelector('[role="alert"]');
  const pickers = [...form.querySelectorAll("[data-pick]")];
  preview.width = config.source.width;
  preview.height = config.source.height;
  const ctx = preview.getContext("2d");
  ctx.putImageData(config.source, 0, 0);
  let revision = 0;
  let pending;
  const points = new Map();
  const edited = new Set();
  let mode = null;

  function syncPickers() {
    for (const picker of pickers) {
      picker.setAttribute("aria-pressed", String(picker.dataset.pick === mode));
    }
  }

  function operation() {
    const values = Object.fromEntries(new FormData(form).entries());
    const samples = ["F", "B"].every((role) => points.has(role))
      ? [
          { role: "F", ...points.get("F") },
          { role: "B", ...points.get("B") },
        ]
      : null;
    return config.operation(values, samples);
  }

  function validationError(op) {
    if (config.validate) return config.validate(op);
    return null;
  }

  async function render() {
    const request = ++revision;
    pending = null;
    submit.disabled = true;
    error.hidden = true;
    if (!form.checkValidity()) return;
    if (!points.has("B") && !edited.has("B")) {
      error.textContent = config.sampleHint;
      error.hidden = false;
      return;
    }
    const candidate = operation();
    const invalid = validationError(candidate);
    if (invalid) {
      error.textContent = invalid;
      error.hidden = false;
      return;
    }
    try {
      const pixels = await config.render(candidate, config.source);
      if (request !== revision || !dialog.open) return;
      ctx.putImageData(pixels, 0, 0);
      pending = { operation: candidate, pixels };
      submit.disabled = false;
    } catch (cause) {
      if (request !== revision || !dialog.open) return;
      error.textContent = `${config.title}失败：${cause.message}`;
      error.hidden = false;
    }
  }

  for (const picker of pickers) {
    picker.onclick = () => {
      mode = mode === picker.dataset.pick ? null : picker.dataset.pick;
      syncPickers();
    };
  }
  preview.onclick = (event) => {
    const role = mode ?? "B";
    const sampled = samplePoint(preview, config.source, event);
    form.elements[config.roles[role]].value = sampled.hex;
    points.set(role, sampled.point);
    mode = null;
    syncPickers();
    void render();
  };
  for (const [role, name] of Object.entries(config.roles)) {
    form.elements[name].addEventListener("input", () => {
      points.delete(role);
      edited.add(role);
    });
  }
  form.addEventListener("input", render);
  dialog.addEventListener("keydown", (event) => event.stopPropagation());
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!pending) return;
    config.applyOperation(pending.operation, pending.pixels);
    dialog.close();
  });
  form.querySelector("[data-cancel]").onclick = () => dialog.close();
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  host.append(dialog);
  dialog.showModal();
  void render();
  return dialog;
}

/** 颜色恢复：按目标边缘色与污染色重算受污染的半透明边缘。 */
export function openBlackEdgeDialog(host, source, _mask, applyOperation) {
  return mountRestoreDialog(host, {
    title: "颜色恢复",
    source,
    roles: { F: "target", B: "spill" },
    sampleHint: "请先点击预览取要去除的背景色（污染色）",
    template: `
    <form method="dialog">
      <h3>颜色恢复</h3>
      <div class="fp-sample-content">
        <div class="fp-sample-stage">
          <canvas aria-label="颜色恢复预览"></canvas>
        </div>
        <div class="fp-editor-dialog-body" tabindex="0" aria-label="颜色恢复参数">
            <p><label>目标边缘色 <input name="target" type="color" value="#000000"></label>
            <button type="button" data-pick="F" aria-pressed="false">从画面取目标色</button></p>
            <p><label>边缘污染色 <input name="spill" type="color" value="#000000"></label>
            <button type="button" data-pick="B" aria-pressed="false">从画面取污染色</button></p>
            <p><label>强度 <input name="strength" type="number" min="0" max="100" required value="85"></label></p>
            <p role="alert" hidden></p>
        </div>
      </div>
      <footer><button type="button" data-cancel>取消</button> <button type="submit">应用颜色恢复</button></footer>
    </form>`,
    operation: (values, samples) => ({
      type: "blackEdgeRecovery",
      targetColor: hexBytes(values.target),
      spillColor: hexBytes(values.spill),
      strength: Number(values.strength),
      ...(samples && { samples }),
    }),
    validate: ({ targetColor, spillColor }) =>
      areColorsDistinguishable(targetColor, spillColor) ? null : "目标边缘色与边缘污染色太接近，请重新采样",
    render: (operation) => renderEditorBlackEdge(source, operation),
    applyOperation,
  });
}

/** 边缘修复：沿目标色到污染色的方向清理边缘过渡区的背景色残留。 */
export function openEdgeRestoreDialog(host, source, mask, applyOperation) {
  return mountRestoreDialog(host, {
    title: "边缘修复",
    source,
    roles: { F: "target", B: "spill" },
    sampleHint: "请先点击预览取边缘的污染色（背景色）",
    template: `
    <form method="dialog">
      <h3>边缘修复</h3>
      <div class="fp-sample-content">
        <div class="fp-sample-stage">
          <canvas aria-label="边缘修复预览"></canvas>
        </div>
        <div class="fp-editor-dialog-body" tabindex="0" aria-label="边缘修复参数">
            <p><label>边缘污染色 <input name="spill" type="color" value="#000000"></label>
            <button type="button" data-pick="B" aria-pressed="false">从画面取污染色</button></p>
            <p><label>容差 <input name="tolerance" type="number" min="0" max="100" required value="30"></label></p>
            <p><label>目标边缘色 <input name="target" type="color" value="#000000"></label>
            <button type="button" data-pick="F" aria-pressed="false">从画面取目标色</button></p>
            <p><label>边缘半径 <input name="edgeRadius" type="number" min="0" max="8" required value="2"></label></p>
            <details><summary>高级</summary>
              <p><label>背景半径 <input name="backgroundRadius" type="number" min="10" max="80" required value="30"></label></p>
            </details>
            <p role="alert" hidden></p>
        </div>
      </div>
      <footer><button type="button" data-cancel>取消</button> <button type="submit">应用边缘修复</button></footer>
    </form>`,
    operation: (values, samples) => ({
      type: "edgeColorRestore",
      targetColor: hexBytes(values.target),
      spillColor: hexBytes(values.spill),
      tolerance: Number(values.tolerance),
      edgeRadius: Number(values.edgeRadius),
      backgroundRadius: Number(values.backgroundRadius),
      ...(mask && { mask }),
      ...(samples && { samples }),
    }),
    validate: ({ targetColor, spillColor }) =>
      areColorsDistinguishable(targetColor, spillColor) ? null : "目标边缘色与边缘污染色太接近，请重新采样",
    render: (operation) => renderEditorEdgeRestore(source, operation),
    applyOperation,
  });
}
