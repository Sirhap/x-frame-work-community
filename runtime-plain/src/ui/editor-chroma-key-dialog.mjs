import { renderEditorChromaKey } from "../../../runtime/runtime/editor-project-replay.mjs";

/** Adjust a color-key cleanup against the original layer pixels before committing it. */
export function openChromaKeyDialog(host, source, mask, applyOperation) {
  const dialog = document.createElement("dialog");
  dialog.className = "fp-editor-dialog fp-sampling-dialog";
  dialog.setAttribute("aria-label", "色键清理");
  dialog.innerHTML = `
    <form method="dialog">
      <h3>色键清理</h3>
      <div class="fp-sample-content">
        <div class="fp-sample-stage">
          <canvas aria-label="色键清理预览"></canvas>
        </div>
        <div class="fp-editor-dialog-body" tabindex="0" aria-label="色键清理参数">
            <p><label>背景色 <input name="key" type="color" value="#00ff00"></label>
            <button type="button" data-pick aria-pressed="false">从画布取背景色</button></p>
            <p><label>透明填充 <input name="transparent" type="checkbox" checked></label>
            <label>填充色 <input name="fill" type="color" disabled></label></p>
            <p><label>清理强度 <input name="strength" type="number" min="0" max="100" required value="40"></label></p>
            <p><label>边缘柔化 <input name="softness" type="number" min="0" max="100" required value="30"></label></p>
            <p><label>去溢色强度 <input name="despill" type="number" min="0" max="100" required value="70"></label></p>
            <p role="alert" hidden></p>
        </div>
      </div>
      <footer><button type="button" data-cancel>取消</button> <button type="submit">应用色键清理</button></footer>
    </form>`;
  const form = dialog.querySelector("form");
  const preview = form.querySelector("canvas");
  const submit = form.querySelector('[type="submit"]');
  const error = form.querySelector('[role="alert"]');
  const { key, transparent, fill, strength, softness, despill } = form.elements;
  preview.width = source.width;
  preview.height = source.height;
  const ctx = preview.getContext("2d");
  ctx.putImageData(source, 0, 0);
  let revision = 0;
  let pending;
  // 从画布取色时记录取样点，智能批量据此在每个目标帧重新取背景色。
  let sample = null;

  async function render() {
    const request = ++revision;
    pending = null;
    submit.disabled = true;
    error.hidden = true;
    fill.disabled = transparent.checked;
    if (!form.checkValidity()) return;
    const operation = {
      type: "chromaKeyClean",
      keyColor: [1, 3, 5].map((offset) => Number.parseInt(key.value.slice(offset, offset + 2), 16)),
      fillColor: transparent.checked ? "transparent" : fill.value,
      cleanStrength: strength.valueAsNumber,
      edgeSoftness: softness.valueAsNumber,
      despillStrength: despill.valueAsNumber,
      ...(mask && { mask }),
      ...(sample && { samples: [sample] }),
    };
    try {
      const cleaned = await renderEditorChromaKey(source, operation);
      if (request !== revision || !dialog.open) return;
      ctx.putImageData(cleaned, 0, 0);
      pending = { operation, cleaned };
      submit.disabled = false;
    } catch (cause) {
      if (request !== revision || !dialog.open) return;
      error.textContent = `色键清理失败：${cause.message}`;
      error.hidden = false;
    }
  }

  const picker = form.querySelector("[data-pick]");
  picker.onclick = () =>
    picker.setAttribute("aria-pressed", String(picker.getAttribute("aria-pressed") !== "true"));
  preview.onclick = (event) => {
    if (picker.getAttribute("aria-pressed") !== "true") return;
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
    sample = { nx: x / source.width, ny: y / source.height };
    key.value =
      "#" +
      Array.from(source.data.subarray(offset, offset + 3), (byte) => byte.toString(16).padStart(2, "0")).join(
        "",
      );
    picker.setAttribute("aria-pressed", "false");
    void render();
  };
  // 手动改背景色后旧取样点不再对应该颜色，丢弃取样点避免智能批量取错参考色。
  key.addEventListener("input", () => {
    sample = null;
  });
  form.addEventListener("input", render);
  dialog.addEventListener("keydown", (event) => event.stopPropagation());
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!pending) return;
    applyOperation(pending.operation, pending.cleaned);
    dialog.close();
  });
  form.querySelector("[data-cancel]").onclick = () => dialog.close();
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  host.append(dialog);
  dialog.showModal();
  void render();
  return dialog;
}
