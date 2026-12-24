import { bindNumberScrub } from "./number-scrub.mjs";
import { applyEditorFloodFill } from "../../../runtime/runtime/editor-project-replay.mjs";

const tips = {
  tolerance: "数值越大，匹配的颜色范围越广",
  edgeRestoreRadius: "在指定半径内恢复边缘颜色，0 表示关闭",
};

function field(label, name, max = 100, value = 0, min = 0) {
  const tip = tips[name] ? `<small title="${tips[name]}">?</small>` : "";
  const unit = max === 600 ? "px" : "";
  return `<label class="sample-row"><span>${label}: ${tip}</span>
    <span class="fp-drag-input-hint" data-min="${min}" data-max="${max}" data-step="1">
      <input type="number" aria-label="${label}" name="${name}" min="${min}" max="${max}" value="${value}" required>
    </span>${unit ? `<span class="sample-unit">${unit}</span>` : ""}</label>`;
}

const edgeMode = `<label class="sample-row">边缘去污模式:
  <select name="edgeRestoreMode"><option value="1">通用模式</option><option value="0">混合模式</option><option value="2">褪色模式</option></select>
  </label>`;

const fillControls = `${field("容差", "tolerance", 100, 15)}
  ${field("边缘去污半径", "edgeRestoreRadius", 600)}
  ${edgeMode}
  <label class="sample-row" title="开启后，可点击画面更换填充起始点"><span>重设采样点: <small>?</small></span><input name="resetSeed" type="checkbox" role="switch"></label>`;

/**
 * Keep a temporary surface directly above the active layer. The editor, smart batch anchor
 * and undo history all continue to read the untouched source until explicit confirmation.
 */
export function mountSampledPreview({ overlay, el, getSettings, commit }) {
  const hint = document.createElement("div");
  hint.className = "sample-hint";
  hint.hidden = true;
  hint.innerHTML = `<div data-fill>🪣 请在画面中点击要填充的起始点，之后会进入预览
      <small>点击后可调整参数，达到理想效果后点击应用</small></div>`;
  el.toolbar.after(hint);

  const panel = document.createElement("form");
  panel.className = "preview-params-panel";
  panel.hidden = true;
  el.container.after(panel);
  const preview = document.createElement("canvas");
  preview.className = "sample-preview-canvas";
  preview.setAttribute("aria-label", "效果预览画布");
  const ctx = preview.getContext("2d", { willReadFrequently: true });
  let previewTimer = null;
  let activeTool;
  let session = null;

  function syncTool(tool) {
    activeTool = tool;
    const sampling = tool === "fill";
    overlay.classList.toggle("editor-sampling", sampling || !!session);
    overlay.classList.toggle("editor-sample-preview", !!session);
    hint.hidden = !sampling || !!session;
    hint.querySelector("[data-fill]").hidden = tool !== "fill";
    panel.hidden = !session;
  }

  // Whole-frame color and edge passes can take several display frames. Leave the
  // number and marker responsive during continuous motion; Apply flushes the latest input.
  function schedulePreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(update, 80);
  }

  function flushPreview() {
    if (previewTimer !== null) update();
  }

  function update() {
    clearTimeout(previewTimer);
    previewTimer = null;
    if (!session) return;
    const { seed } = session;
    const fields = panel.elements;
    const settings = getSettings();
    fields.edgeRestoreRadius.disabled = fields.edgeRestoreMode.disabled =
      settings.blendMode !== "replace" || !!settings.channelMask;
    const operation = { ...seed, ...settings };
    const apply = panel.querySelector("[data-apply]");
    apply.disabled = !panel.checkValidity() || !settings.blendMode;
    if (apply.disabled) return;
    for (const input of panel.querySelectorAll("input[type=number],select")) {
      if (!input.disabled) operation[input.name] = Number(input.value);
    }
    // Never sample a prior preview: changing a tolerance or blend repeatedly must be reversible.
    ctx.clearRect(0, 0, preview.width, preview.height);
    ctx.drawImage(el.canvas, 0, 0);
    applyEditorFloodFill(ctx, operation);
    session.operation = operation;
  }

  function finish(apply) {
    if (!session) return false;
    if (apply) {
      flushPreview();
      if (panel.querySelector("[data-apply]").disabled) return false;
      commit(session.operation, preview);
    }
    clearTimeout(previewTimer);
    previewTimer = null;
    session = null;
    preview.remove();
    preview.width = preview.height = 0;
    panel.replaceChildren();
    syncTool(activeTool);
    return true;
  }

  function begin(seed) {
    if (session) {
      if (panel.elements.resetSeed.checked) {
        session.seed = seed;
        update();
      }
      return;
    }
    // Avoid a subsequent Enter key re-invoking the previously focused toolbar button.
    if (el.toolbar.contains(document.activeElement))
      document.activeElement.blur();
    session = { seed };
    panel.innerHTML = `<details open>
      <summary>🪣 填充预览中</summary>
      <div class="sample-controls">${fillControls}</div>
      <footer><button type="button" data-cancel>退出预览</button><button type="button" data-apply>应用效果</button></footer>
      </details>`;
    panel.querySelector("[data-apply]").onclick = () => finish(true);
    panel.querySelector("[data-cancel]").onclick = () => finish(false);
    panel.elements.tolerance.value = String(seed.tolerance);
    for (const wrapper of panel.querySelectorAll(".fp-drag-input-hint")) {
      const input = wrapper.querySelector("input");
      let previous;
      wrapper.addEventListener("click", (event) => {
        if (event.target === wrapper) event.preventDefault();
      });
      bindNumberScrub(wrapper, input, {
        read: () => (previous = Number(input.value)),
        change(value) {
          if (value === previous) return;
          previous = value;
          schedulePreview();
        },
        commit() {
          flushPreview();
          input.blur();
        },
      });
    }
    preview.width = el.canvas.width;
    preview.height = el.canvas.height;
    el.canvas.after(preview);
    syncTool(activeTool);
    update();
  }

  function confirmBefore(next) {
    if (!session) return next();
    flushPreview();
    const dialog = document.createElement("dialog");
    dialog.className = "sample-preview-confirm";
    dialog.setAttribute("aria-labelledby", "sample-preview-confirm-title");
    dialog.setAttribute(
      "aria-describedby",
      "sample-preview-confirm-description",
    );
    dialog.innerHTML = `<form method="dialog">
      <header class="sample-preview-confirm-header">
        <span class="sample-preview-confirm-mark" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 3l9 5-9 5-9-5 9-5Z M3 12l9 5 9-5 M3 16l9 5 9-5"/>
          </svg>
        </span>
        <div>
          <h2 id="sample-preview-confirm-title">确认预览效果</h2>
          <p id="sample-preview-confirm-description">填充还未应用。离开预览前，要保留这次效果吗？</p>
        </div>
      </header>
      <footer class="sample-preview-confirm-actions">
        <button type="submit" value="discard">不应用</button>
        <button type="submit" value="cancel" autofocus>取消</button>
        <button type="submit" value="apply">应用</button>
      </footer>
    </form>`;
    dialog.querySelector('[value="apply"]').disabled =
      panel.querySelector("[data-apply]").disabled;
    dialog.onclose = () => {
      dialog.remove();
      const result = dialog.returnValue;
      if (
        (result === "apply" || result === "discard") &&
        finish(result === "apply")
      )
        next();
    };
    overlay.append(dialog);
    dialog.showModal();
  }

  overlay.addEventListener(
    "keydown",
    (event) => {
      if (
        !session ||
        !event.target.closest(".tool-btn-dropdown") ||
        !["Enter", " ", "ArrowDown"].includes(event.key)
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) confirmBefore(() => event.target.click());
    },
    true,
  );
  panel.oninput = update;
  panel.onsubmit = (event) => event.preventDefault();
  overlay.addEventListener(
    "click",
    (event) => {
      if (!session || event.target.closest("dialog")) return;
      const target = event.target.closest(
        ".tool-buttons > :not(a), .editor-actions-bar > *, .editor-bottom-bar > *, .frame-nav-btn, .editor-frame-tile:not([aria-current=true]), .editor-close-btn",
      );
      if (!target) return;
      event.stopImmediatePropagation();
      event.preventDefault();
      confirmBefore(() => event.target.click());
    },
    true,
  );

  return {
    syncTool,
    begin,
    update,
    confirmBefore,
    get surface() {
      return session ? preview : null;
    },
    handleKey(event) {
      if (!session) return false;
      if (event.key === "Escape") {
        // The close button owns the apply/discard/cancel prompt and any subsequent save.
        if (!event.repeat) el.close.click();
      } else if (
        event.key === "Tab" &&
        activeTool === "fill" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.target.closest(
          "button, [role=button], input, textarea, select, summary, [contenteditable=true]",
        )
      ) {
        const choices = [
          ...overlay.querySelectorAll(
            ".fill-blend-mode-row .eraser-restore-seg-btn",
          ),
        ];
        const current = choices.findIndex((choice) =>
          choice.classList.contains("eraser-restore-seg-btn-active"),
        );
        const step = event.shiftKey ? -1 : 1;
        choices[(current + step + choices.length) % choices.length]?.click();
      } else return false;
      event.preventDefault();
      return true;
    },
  };
}
