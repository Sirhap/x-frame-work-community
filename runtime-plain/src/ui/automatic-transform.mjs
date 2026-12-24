import { mountTransformFields } from "./transform-fields.mjs";
import { mountTransformHandles } from "./transform-handles.mjs";
import { releaseCanvas } from "../../../runtime/runtime/canvas-resize.mjs";

/** Use image coordinates. The transform panel's Y axis is positive upwards. */
function dragOffset(start, point, lock) {
  let x = point.x - start.x;
  let y = start.y - point.y;
  if (lock) {
    if (Math.abs(x) >= Math.abs(y)) y = 0;
    else x = 0;
  }
  return { x, y };
}

/** Retain fractional image coordinates and unclipped offsets when captured outside the canvas.
 * Mouse positions use the same absolute CSS pixel grid as ordinary mouse events.
 */
export function transformPoint(canvas, event) {
  const rect = canvas.getBoundingClientRect();
  const coordinate = event.pointerType === "mouse" ? Math.floor : Number;
  return {
    x: ((coordinate(event.clientX) - rect.left) * canvas.width) / rect.width,
    y: ((coordinate(event.clientY) - rect.top) * canvas.height) / rect.height,
  };
}

/** Compare the transformed, *unclipped* box to the canvas edges and center at a screen-space tolerance. */
function snapAxis(min, end, size, zoom, scale, pivot, offset) {
  let best = null;
  for (const source of [min, (min + end) / 2, end]) {
    const position = pivot + (source - pivot) * scale;
    for (const target of [0, size / 2, size]) {
      const aligned = target - position;
      const distance = Math.abs(aligned - offset) * zoom;
      if (distance <= 6 && (!best || distance < best.distance)) best = { aligned, target, distance };
    }
  }
  return best;
}

/** P + t + A(x-P) must not move when the user changes P after a rotation/scale. */
function createPivot(controls, bounds, render) {
  const { dx, dy, scaleX, scaleY, rotation } = controls;
  const { minX, minY, maxX, maxY } = bounds;
  const point = (index) => ({
    x: minX + ((index % 3) * (maxX + 1 - minX)) / 2,
    y: minY + (Math.floor(index / 3) * (maxY + 1 - minY)) / 2,
  });
  const pivot = point(4);
  const row = document.createElement("div");
  row.className = "selection-pivot-row";
  row.textContent = "枢轴";
  const grid = document.createElement("div");
  grid.className = "ppp-pivot-grid";
  grid.setAttribute("role", "group");
  grid.setAttribute("aria-label", "枢轴");
  const names = ["左上", "上中", "右上", "左中", "中心", "右中", "左下", "下中", "右下"];
  names.forEach((name, index) => {
    const button = document.createElement("button");
    button.className = "ppp-pivot-cell";
    button.type = "button";
    button.title = name;
    button.setAttribute("aria-label", name);
    button.setAttribute("aria-pressed", String(index === 4));
    button.onclick = () => {
      if (button.getAttribute("aria-pressed") === "true" || !button.form.reportValidity()) return;
      const next = point(index);
      const vx = pivot.x - next.x;
      const vy = pivot.y - next.y;
      const angle = (rotation.valueAsNumber * Math.PI) / 180;
      const cs = Math.cos(angle),
        sn = Math.sin(angle);
      const u = vx * scaleX.valueAsNumber;
      const v = vy * scaleY.valueAsNumber;
      dx.valueAsNumber += vx - (cs * u - sn * v);
      dy.valueAsNumber -= vy - (sn * u + cs * v);
      Object.assign(pivot, next);
      grid.querySelector('[aria-pressed="true"]').setAttribute("aria-pressed", "false");
      button.setAttribute("aria-pressed", "true");
      void render();
    };
    grid.append(button);
  });
  row.append(grid);
  scaleY.closest("p").after(row);
  return pivot;
}

/** Keep the preview in the active layer's stacking position; other layers must not be flattened into it. */
export function attachAutomaticTransform(host, dialog, preview, controls, state, render, bounds) {
  const { canvas, container, lock } = state;
  const { dx, dy, rotation, scaleX, scaleY } = controls;
  state.pivot = createPivot(controls, bounds, render);
  const originalOpacity = canvas.style.opacity;
  preview.style.cssText = canvas.style.cssText;
  Object.assign(preview.style, {
    position: "absolute",
    left: canvas.offsetLeft + "px",
    top: canvas.offsetTop + "px",
    pointerEvents: "none",
  });
  canvas.after(preview);
  const handles = mountTransformHandles(dialog, controls, bounds, state.pivot, state, transformPoint, render);
  const gripFirst = state.grip
    ? handles.initialGrip(state.grip, state.origin, state.centered)
    : state.pointerType === "mouse"
      ? handles.hitInitialGrip(state.origin)
      : null;
  canvas.style.opacity = "0";
  host.classList.add("editor-transforming-object");
  dialog.classList.add("editor-object-preview");
  const heading = dialog.querySelector("h3");
  heading.innerHTML = '<button type="button" aria-expanded="true">📐 变换预览中</button>';
  const fold = heading.firstElementChild;
  fold.autofocus = true;
  const form = fold.form;
  const submit = form.querySelector("[type=submit]");
  const cancel = form.querySelector("[data-cancel]");
  const actions = document.createElement("div");
  actions.className = "transform-actions";
  actions.append(cancel, submit);
  form.append(actions);
  function setFolded(folded) {
    fold.setAttribute("aria-expanded", String(!folded));
    form.classList.toggle("is-folded", folded);
    cancel.setAttribute("aria-label", "退出预览");
    submit.setAttribute("aria-label", "应用效果");
    cancel.textContent = folded ? "✕" : "退出预览";
    submit.textContent = folded ? "✓" : "应用效果";
  }
  fold.onclick = () => setFolded(fold.getAttribute("aria-expanded") === "true");
  setFolded(container.clientWidth < 680);
  const axis = document.createElement("label");
  axis.innerHTML = '轴向锁定 <input type="checkbox">';
  const checkbox = axis.querySelector("input");
  checkbox.checked = lock.checked;
  checkbox.onchange = () => {
    lock.checked = checkbox.checked;
  };
  axis.title = "移动时只沿水平或垂直方向（按拖动的总位移判主轴）。按 Shift 可切换这个开关";
  // Only a standalone Shift belongs to the preview. A keyboard resize, typing
  // in a field or leaving the window must not change how the next drag moves.
  let shiftPending = false;
  function clearShift() {
    shiftPending = false;
  }
  dialog.addEventListener("keydown", (event) => {
    if (event.key === "Shift" && event.repeat) return;
    shiftPending =
      event.key === "Shift" &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.target.closest("input, textarea, select, [contenteditable=true]");
  });
  dialog.addEventListener("keyup", (event) => {
    if (event.key !== "Shift" || !shiftPending) return;
    clearShift();
    checkbox.checked = lock.checked = !checkbox.checked;
  });
  dialog.addEventListener("pointerdown", clearShift);
  window.addEventListener("blur", clearShift);

  const alignment = document.createElement("label");
  alignment.innerHTML = '吸附 <input type="checkbox" checked>';
  alignment.title = "未旋转时，移动到画布边缘或中线 6 个屏幕像素内自动对齐";
  const snap = alignment.querySelector("input");
  dy.closest("p").after(axis, alignment);
  const syncScale = mountTransformFields(controls, axis, alignment);
  state.drawBox = () => {
    syncScale();
    handles.layout();
  };
  const lines = ["x", "y"].map((axis) => {
    const line = document.createElement("div");
    line.className = "selection-snap-" + axis;
    line.hidden = true;
    preview.after(line);
    return line;
  });
  function hideLines() {
    for (const line of lines) line.hidden = true;
  }
  function position(offset, moving) {
    hideLines();
    const { width, height } = canvas;
    const zoom = canvas.getBoundingClientRect().width / width;
    let { x, y } = offset;
    if (bounds && snap.checked && rotation.valueAsNumber % 360 === 0) {
      const { minX, minY, maxX, maxY } = bounds;
      const sx =
        !checkbox.checked || x !== (anchor?.dx ?? 0)
          ? snapAxis(minX, maxX + 1, width, zoom, scaleX.valueAsNumber, state.pivot.x, x)
          : null;
      const sy =
        !checkbox.checked || y !== (anchor?.dy ?? 0)
          ? snapAxis(minY, maxY + 1, height, zoom, scaleY.valueAsNumber, state.pivot.y, -y)
          : null;
      if (sx) {
        x = sx.aligned;
        lines[0].style.left = canvas.offsetLeft + sx.target * zoom + "px";
        lines[0].hidden = !moving;
      }
      if (sy) {
        y = -sy.aligned;
        lines[1].style.top = canvas.offsetTop + sy.target * zoom + "px";
        lines[1].hidden = !moving;
      }
    }
    dx.value = String(x);
    dy.value = String(y);
  }

  const inspector = host.querySelector(".editor-inspector");
  function placePanel() {
    const box = container.getBoundingClientRect();
    Object.assign(dialog.style, {
      left: box.left + "px",
      top: box.top + "px",
      width: box.width + "px",
      height: box.height + "px",
    });
    // Keep the transform hit surface clipped to the canvas. Only its form is
    // docked, in the same viewport slot as the controls it temporarily replaces.
    const dock = inspector.getBoundingClientRect();
    Object.assign(form.style, {
      position: "fixed",
      left: dock.left + "px",
      top: dock.top + "px",
      width: dock.width + "px",
      maxHeight: dock.height + "px",
    });
    preview.style.transform = canvas.style.transform;
    state.drawBox();
  }
  let scheduled = 0;
  function placeFirstDrag(point, moving) {
    if (gripFirst) gripFirst(point);
    else position(dragOffset(state.origin, point, lock.checked), moving);
  }
  function requestPreview() {
    cancelAnimationFrame(scheduled);
    scheduled = requestAnimationFrame(() => void render());
  }
  function dispose() {
    cancelAnimationFrame(scheduled);
    observer.disconnect();
    window.removeEventListener("blur", clearShift);
    container.removeEventListener("scroll", state.drawBox);
    for (const line of lines) line.remove();
    host.classList.remove("editor-transforming-object");
    canvas.style.opacity = originalOpacity;
    preview.remove();
    releaseCanvas(preview);
    dialog.remove();
  }
  const observer = new ResizeObserver(placePanel);
  container.addEventListener("scroll", state.drawBox);
  observer.observe(container);
  observer.observe(inspector);
  // Zoom can resize the canvas without resizing its viewport or firing scroll.
  observer.observe(canvas.parentElement);
  dialog.addEventListener("close", dispose, { once: true });
  let anchor = null;
  dialog.onpointerdown = (event) => {
    if (event.button !== 0 || !event.isPrimary || event.target !== dialog) return;
    dialog.setPointerCapture(event.pointerId);
    anchor = {
      id: event.pointerId,
      ...transformPoint(canvas, event),
      dx: Number(dx.value),
      dy: Number(dy.value),
    };
  };
  dialog.onpointermove = (event) => {
    if (event.pointerId !== anchor?.id) return;
    const delta = dragOffset(anchor, transformPoint(canvas, event), checkbox.checked);
    position({ x: anchor.dx + delta.x, y: anchor.dy + delta.y }, true);
    requestPreview();
  };
  dialog.onlostpointercapture = () => {
    anchor = null;
    hideLines();
  };
  return {
    update(point) {
      placeFirstDrag(point, true);
      requestPreview();
    },
    confirm(point) {
      placePanel();
      dialog.showModal();
      cancelAnimationFrame(scheduled);
      if (point) placeFirstDrag(point, false);
      void render();
    },
    cancel: dispose,
  };
}
