import { cycleDialogFocus } from "./editor-shortcuts.mjs";
import { createCurveControls } from "./editor-curve-controls.mjs";
import { applyAdjustmentPixels, describeAdjustment } from "../editor/adjustments.mjs";

function queuedAdjustmentPreview(source, mask, onResult) {
  let worker = null;
  let latest = null;
  let queued = null;
  let running = null;
  let fallback;
  let closed = false;

  function pump(immediate = false) {
    clearTimeout(fallback);
    if (closed || !queued || running) return;
    if (worker) {
      running = queued;
      queued = null;
      const { mask: _mask, ...operation } = running;
      worker.postMessage({ type: "preview", operation });
      return;
    }
    // Keep the editor usable when workers are unavailable. Debounce slow previews,
    // but never make Apply wait for the debounce.
    fallback = setTimeout(() => {
      const operation = queued;
      queued = null;
      try {
        const pixels = new ImageData(source.data.slice(), source.width, source.height);
        applyAdjustmentPixels(pixels, operation, mask);
        onResult(operation, { pixels });
      } catch (cause) {
        onResult(operation, { error: cause.message });
      }
    }, immediate ? 0 : 90);
  }

  function fallBack() {
    if (closed) return;
    worker?.terminate();
    worker = null;
    queued = latest;
    running = null;
    pump();
  }

  if (typeof Worker === "function") {
    try {
      worker = new Worker(new URL("./editor-adjustment-worker.mjs", import.meta.url), { type: "module" });
      worker.onmessage = ({ data }) => {
        const operation = running;
        running = null;
        if (closed || !operation) return;
        if (!queued) {
          onResult(operation, data.error
            ? { error: data.error }
            : { pixels: new ImageData(data.data, source.width, source.height) });
        }
        pump();
      };
      worker.onerror = (event) => { event.preventDefault(); fallBack(); };
      worker.onmessageerror = fallBack;
      const data = source.data.slice();
      const copy = mask?.slice();
      worker.postMessage({ type: "source", source: { width: source.width, height: source.height, data }, mask: copy },
        copy ? [data.buffer, copy.buffer] : [data.buffer]);
    } catch {
      fallBack();
    }
  }

  return {
    request(operation) {
      latest = queued = operation;
      pump();
    },
    flush() { pump(true); },
    dispose() {
      if (closed) return;
      closed = true;
      clearTimeout(fallback);
      latest = queued = running = null;
      worker?.terminate();
    },
  };
}

/** Preview each parameter change against the same layer snapshot and submit a single editable step. */
export function openAdjustmentDialog(host, definition, source, mask, commit) {
  const dialog = document.createElement("dialog");
  dialog.className = "fp-editor-dialog";
  dialog.addEventListener("keydown", cycleDialogFocus);
  dialog.setAttribute("aria-label", definition.label);
  dialog.innerHTML = `
    <form method="dialog">
      <h3></h3>
      <div class="fp-editor-dialog-body">
        <canvas aria-label="调整预览画布"></canvas>
        <div data-controls></div>
        <p role="status" data-adjustment-status hidden>正在更新预览…</p>
        <p role="alert" hidden></p>
      </div>
      <footer>
        <button type="button" data-cancel>取消</button>
        <button type="button" data-reset>重置</button>
        <button type="submit">应用</button>
      </footer>
    </form>`;
  dialog.querySelector("h3").textContent = definition.label;
  const form = dialog.querySelector("form");
  const controls = form.querySelector("[data-controls]");
  const submit = form.querySelector('[type="submit"]');
  const status = form.querySelector("[data-adjustment-status]");
  const error = form.querySelector('[role="alert"]');
  const preview = form.querySelector("canvas");
  preview.width = source.width;
  preview.height = source.height;
  const ctx = preview.getContext("2d", { willReadFrequently: true });
  const heavy = definition.id === "soften" || definition.id === "sharpen";
  const scratch = heavy ? null : ctx.createImageData(source.width, source.height);
  if (heavy) ctx.putImageData(source, 0, 0);
  const graph = definition.graph ? createCurveControls(controls, render) : null;
  const reset = form.querySelector("[data-reset]");
  let operation;
  let rendered;
  let applyWhenReady;
  const queue = heavy ? queuedAdjustmentPreview(source, mask, (candidate, result) => {
    if (candidate !== operation || !dialog.open || !dialog.isConnected) return;
    status.hidden = true;
    if (result.error) {
      error.textContent = `调整失败：${result.error}`;
      error.hidden = false;
      controls.inert = reset.disabled = false;
      applyWhenReady = null;
      submit.disabled = true;
      return;
    }
    showResult(candidate, result.pixels);
  }) : null;

  function finish(candidate, pixels) {
    commit(candidate, pixels);
    queue?.dispose();
    dialog.close();
  }

  function showResult(candidate, pixels) {
    ctx.putImageData(pixels, 0, 0);
    rendered = { candidate, pixels };
    if (applyWhenReady === candidate) finish(candidate, pixels);
  }

  function render() {
    if (applyWhenReady) return;
    submit.disabled = true;
    operation = null;
    rendered = null;
    status.hidden = true;
    error.hidden = true;
    if (!form.checkValidity()) {
      queue?.request(null);
      return;
    }
    const params =
      graph?.channels ??
      Object.fromEntries(
        definition.params.map(({ key }) => [key, form.elements.namedItem(key).valueAsNumber]),
      );
    if (definition.modes) params.mode = form.elements.namedItem("mode").value;
    try {
      const next = describeAdjustment(definition.id, params);
      if (mask) next.mask = mask;
      if (queue) {
        status.hidden = false;
        queue.request(next);
      } else {
        scratch.data.set(source.data);
        applyAdjustmentPixels(scratch, next, mask);
        showResult(next, scratch);
      }
      if (graph && !Object.keys(params).length) return;
      operation = next;
      submit.disabled = false;
    } catch (cause) {
      error.textContent = `调整失败：${cause.message}`;
      error.hidden = false;
    }
  }

  if (definition.modes) {
    const group = document.createElement("fieldset");
    group.innerHTML = "<legend>模式</legend>";
    for (const { value, label } of definition.modes) {
      const option = document.createElement("label");
      const input = document.createElement("input");
      input.type = "radio";
      input.name = "mode";
      input.value = value;
      input.defaultChecked = value === definition.modes[0].value;
      input.onchange = render;
      option.append(input, label);
      group.append(option);
    }
    controls.append(group);
  }
  if (definition.wholeLayer) {
    const hint = document.createElement("p");
    hint.textContent = "作用于整个图层，包含透明边缘，不受选区限制。";
    controls.append(hint);
  }
  for (const param of definition.params) {
    const row = document.createElement("p");
    const label = document.createElement("label");
    label.textContent = param.label;
    const number = document.createElement("input");
    number.type = "number";
    number.name = param.key;
    number.required = true;
    const range = document.createElement("input");
    range.type = "range";
    range.setAttribute("aria-label", `${param.label}滑块`);
    for (const input of [range, number]) {
      input.min = String(param.min);
      input.max = String(param.max);
      input.step = String(param.step);
      input.defaultValue = String(param.default);
    }
    range.oninput = () => {
      number.value = range.value;
      render();
    };
    number.oninput = () => {
      if (number.validity.valid) range.value = number.value;
      render();
    };
    label.append(number);
    row.append(label, range);
    controls.append(row);
  }
  reset.onclick = () => {
    form.reset();
    graph?.reset();
    render();
  };
  form.querySelector("[data-cancel]").onclick = () => dialog.close();
  form.onsubmit = (event) => {
    event.preventDefault();
    if (!operation || applyWhenReady || submit.disabled) return;
    if (rendered?.candidate === operation) {
      finish(operation, rendered.pixels);
      return;
    }
    applyWhenReady = operation;
    controls.inert = reset.disabled = submit.disabled = true;
    queue?.flush();
  };
  dialog.addEventListener("close", () => {
    queue?.dispose();
    dialog.remove();
  }, { once: true });
  host.append(dialog);
  dialog.showModal();
  render();
  return dialog;
}
