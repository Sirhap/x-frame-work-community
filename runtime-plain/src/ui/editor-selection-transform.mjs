import { attachAutomaticTransform } from "./automatic-transform.mjs";
import {
  DEFAULT_TRANSFORM_FILL_MODE,
  composeSelectionMove,
  computeMaskBounds,
  moveSelectionRegion,
} from "../../../runtime/runtime/editor-selection-transform.mjs";
import { releaseCanvas } from "../../../runtime/runtime/canvas-resize.mjs";
import { replayProjectFrame } from "../../../runtime/runtime/editor-project-replay.mjs";
import { archiveOptions, canvasFromProjectImage, editableArchive } from "../utils/project-edit.mjs";

/** Use normal archive replay to recover the correct layer origin, including newly placed images. */
async function previewOriginalFill(state, operation) {
  const { frame, layerId, journal, placementResources, source } = state;
  const { width, height } = source;
  const archive = editableArchive(frame);
  if (!archive) return null;
  const { resources, registry, sessionBoundarySeqs } = archiveOptions(archive);
  const blobs = { ...resources.blobs };
  const operations = [...archive.operations];
  let seq = archive.context.nextSeq;
  for (const edit of [...journal, operation]) {
    if (placementResources.has(edit)) blobs[edit.ref] = placementResources.get(edit);
    operations.push({ ...edit, layerId, seq: seq++ });
  }
  const boundaries = [...sessionBoundarySeqs];
  if (journal.some((edit) => edit.restoreTarget === "saved") && archive.operations.length) {
    boundaries.push(archive.operations.at(-1).seq);
  }
  const base = await canvasFromProjectImage(archive.originalBlob ?? frame.blob, width, height);
  try {
    const [surface] = await replayProjectFrame(base, operations, {
      registry,
      resources: { ...resources, blobs },
      sessionBoundarySeqs: boundaries,
      layerGroups: [[layerId]],
    });
    try {
      return surface.getContext("2d").getImageData(0, 0, width, height);
    } finally {
      releaseCanvas(surface);
    }
  } finally {
    releaseCanvas(base);
  }
}

/** Preview a move or affine transform without committing intermediate pointer positions. */
export function openSelectionTransformDialog(host, state, applyOperation) {
  const { type, source, mask, fillColor } = state;
  const { width, height } = source;
  const moving = type === "selectionMove";
  if (moving && !mask) return;
  const bounds =
    state.placementBounds ??
    (mask ? computeMaskBounds(mask, width, height) : { minX: 0, minY: 0, maxX: width - 1, maxY: height - 1 });
  if (!bounds) return;
  const dialog = document.createElement("dialog");
  const label = moving ? "移动选区" : "变换";
  dialog.setAttribute("aria-label", label);
  dialog.innerHTML = `<form method="dialog">
    <h3>${label}</h3>
    <canvas aria-label="变换预览" style="display:block;max-width:min(70vw,480px);max-height:40vh;cursor:move;touch-action:none"></canvas>
    <p><label>水平偏移 <input type="number" name="dx" step="any" min="-9999" max="9999" required value="0"></label>
    <label>垂直偏移 <input type="number" name="dy" step="any" min="-9999" max="9999" required value="0"></label></p>
    ${
      moving
        ? ""
        : `<p><label>旋转角度 <input type="number" name="rotation" min="0" max="360" required value="0"></label></p>
    <p><label>水平缩放 <input type="number" name="scaleX" min="-50" max="50" step="0.01" required value="1"></label>
    <label>垂直缩放 <input type="number" name="scaleY" min="-50" max="50" step="0.01" required value="1"></label></p>`
    }
    <p><label>空白填充 <select name="fillMode">
      <option value="brush">笔刷色</option><option value="current">复制</option><option value="original">原图</option>
    </select></label></p>
    <p role="alert" hidden></p>
    <button type="button" data-cancel>取消</button> <button type="submit" disabled>应用</button>
  </form>`;
  const form = dialog.querySelector("form");
  const preview = form.querySelector("canvas");
  preview.width = width;
  preview.height = height;
  const ctx = preview.getContext("2d", { willReadFrequently: true });
  const submit = form.querySelector('[type="submit"]');
  const error = form.querySelector('[role="alert"]');
  const { dx, dy, rotation, scaleX, scaleY, fillMode } = form.elements;
  fillMode.value = DEFAULT_TRANSFORM_FILL_MODE;
  let pending = null;
  let movedMask = null;
  let revision = 0;
  let drag = null;
  ctx.putImageData(source, 0, 0);

  async function render() {
    const request = ++revision;
    pending = movedMask = null;
    submit.disabled = true;
    error.hidden = true;
    if (!form.checkValidity()) return;
    const x = dx.valueAsNumber;
    const y = dy.valueAsNumber;
    const angle = rotation?.valueAsNumber ?? 0;
    const sx = scaleX?.valueAsNumber ?? 1;
    const sy = scaleY?.valueAsNumber ?? 1;
    ctx.putImageData(source, 0, 0);
    if (Math.abs(sx) < 0.001 || Math.abs(sy) < 0.001) {
      error.textContent = "缩放绝对值不能小于 0.001";
      error.hidden = false;
      return;
    }
    state.drag?.drawBox();
    if (!x && !y && !angle && sx === 1 && sy === 1) return;

    const operation = {
      type,
      nox: x / width,
      noy: y / height,
      fillMode: fillMode.value,
      fillColor: moving || fillMode.value === "brush" ? fillColor : "transparent",
      ...(mask && { mask }),
      ...(moving
        ? { noSmartFollow: true }
        : {
            rotation: angle,
            scaleX: sx,
            scaleY: sy,
            pivotNx: state.drag ? state.drag.pivot.x / width : 0.5,
            pivotNy: state.drag ? state.drag.pivot.y / height : 0.5,
          }),
    };
    try {
      const replayed = fillMode.value === "original" ? await previewOriginalFill(state, operation) : null;
      if (request !== revision || !dialog.isConnected || (!dialog.open && !state.drag)) return;
      const original =
        fillMode.value === "original" && !replayed
          ? state.frame.canvas.getContext("2d").getImageData(0, 0, width, height)
          : null;
      if (replayed && !state.drag) ctx.putImageData(replayed, 0, 0);
      else if (moving)
        moveSelectionRegion(
          ctx,
          mask,
          bounds,
          x,
          y,
          operation.fillMode,
          operation.fillColor,
          original,
          width,
          height,
        );
      else
        movedMask = composeSelectionMove(
          ctx,
          width,
          height,
          x,
          y,
          angle,
          sx,
          sy,
          operation.pivotNx,
          operation.pivotNy,
          mask,
          operation.fillColor,
          operation.fillMode,
          original,
          Boolean(state.drag && mask),
        );
      // For original-source backfill, the project replay provides pixels, while the same marker supplies geometry.
      if (replayed && state.drag) ctx.putImageData(replayed, 0, 0);
      pending = operation;
      submit.disabled = false;
    } catch (cause) {
      if (request !== revision || !dialog.isConnected || (!dialog.open && !state.drag)) return;
      error.hidden = false;
      error.textContent = `变换失败：${cause.message}`;
    }
  }
  form.addEventListener("input", render);
  preview.onpointerdown = (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    preview.setPointerCapture(event.pointerId);
    drag = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      dx: Number(dx.value),
      dy: Number(dy.value),
    };
  };
  preview.onpointermove = (event) => {
    if (event.pointerId !== drag?.id) return;
    const rect = preview.getBoundingClientRect();
    dx.value = String(Math.round(drag.dx + ((event.clientX - drag.x) * width) / rect.width));
    dy.value = String(
      Math.round(drag.dy + (((event.clientY - drag.y) * height) / rect.height) * (moving ? 1 : -1)),
    );
    void render();
  };
  preview.onlostpointercapture = () => {
    drag = null;
  };
  form.querySelector("[data-cancel]").onclick = () => dialog.close();
  form.onsubmit = (event) => {
    event.preventDefault();
    if (!pending) return;
    applyOperation(label, pending, ctx.getImageData(0, 0, width, height), movedMask);
    dialog.close();
  };
  host.append(dialog);
  const restoreFocus = () => {
    if (state.focusTarget?.isConnected) state.focusTarget.focus({ preventScroll: true });
  };
  if (state.drag) {
    const live = attachAutomaticTransform(host, dialog, preview, form.elements, state.drag, render, bounds);
    // The live dialog's close listener removes the overlay before revealing the launcher.
    dialog.addEventListener("close", restoreFocus, { once: true });
    return live;
  }
  dialog.addEventListener("close", () => {
    dialog.remove();
    restoreFocus();
  }, { once: true });
  dialog.showModal();
}
