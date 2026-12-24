const handles = [
  ["nw", "左上", -1, -1],
  ["n", "上边", 0, -1],
  ["ne", "右上", 1, -1],
  ["w", "左边", -1, 0],
  ["e", "右边", 1, 0],
  ["sw", "左下", -1, 1],
  ["s", "下边", 0, 1],
  ["se", "右下", 1, 1],
  ["rotate", "旋转", 0, -1],
];
// A tiny box may put several grips under the pointer. Resolve corners
// clockwise from the top left before considering the side midpoints.
const firstDragOrder = ["nw", "ne", "se", "sw", "n", "e", "s", "w", "rotate"].map((key) =>
  handles.find(([name]) => name === key),
);
const radians = Math.PI / 180;
const limit = (v) => Math.sign(v || 1) * Math.max(0.001, Math.min(50, Math.abs(v)));

// Work in the initial box's local axes. The opposite edge stays fixed even
// when the box is rotated, reflected or partly outside the image.
function resize(start, point, pivot, box, centered) {
  const { x, y, sx, sy, dx, dy, angle } = start;
  const c = Math.cos(angle * radians),
    s = Math.sin(angle * radians);
  const px = point.x - pivot.x - dx,
    py = point.y - pivot.y + dy;
  const u = box.x - pivot.x,
    v = box.y - pivot.y;
  function axis(direction, size, middle, previous, target) {
    if (!direction) return [previous, 0];
    const edge = middle + (direction * size) / 2;
    const fixed = centered ? 0 : middle - (direction * size) / 2;
    if (edge === fixed) return [previous, 0];
    const next = limit((target - previous * fixed) / (edge - fixed));
    return [next, (previous - next) * fixed];
  }
  const [scaleX, tx] = axis(x, box.width, u, sx, c * px + s * py);
  const [scaleY, ty] = axis(y, box.height, v, sy, c * py - s * px);
  return { sx: scaleX, sy: scaleY, dx: dx + c * tx - s * ty, dy: dy - s * tx - c * ty, angle };
}

function makeButton(name, label, x, y) {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.grip = name;
  button.title = name === "rotate" ? "拖动旋转" : label + "缩放，按 Alt 固定枢轴";
  button.setAttribute("aria-label", name === "rotate" ? "旋转手柄" : label + "缩放手柄");
  button.style.left = (1 + x) * 50 + "%";
  button.style.top = (1 + y) * 50 + "%";
  if (name !== "rotate") button.style.cursor = name + "-resize";

  return button;
}

/** Object mode exposes grips before the first drag. The wrapper is clipped to
 * the viewport so uncut image bounds cannot enlarge the scrollable canvas. */
export function mountPlacedHandles({ canvas, container }, start, show) {
  const layer = document.createElement("div");
  layer.className = "placed-selection-overlay";
  const frame = document.createElement("div");
  frame.className = "placed-selection-box";
  frame.setAttribute("role", "group");
  frame.setAttribute("aria-label", "置入对象变换手柄");
  for (const [name, label, x, y] of handles) {
    const button = makeButton(name, label, x, y);
    button.onpointerdown = (event) => start(event, name);
    button.onclick = (event) => {
      if (!event.detail) show(button);
    };
    frame.append(button);
  }
  layer.append(frame);
  let bounds;
  function position() {
    if (!bounds) return;
    const area = container.getBoundingClientRect();
    const box = canvas.getBoundingClientRect();
    const zoom = box.width / canvas.width;
    const left = box.left - area.left + bounds.minX * zoom,
      top = box.top - area.top + bounds.minY * zoom;
    const right = box.left - area.left + (bounds.maxX + 1) * zoom,
      bottom = box.top - area.top + (bounds.maxY + 1) * zoom;
    Object.assign(layer.style, { width: area.width + "px", height: area.height + "px" });
    // Rotating a placed sheet can put its corners beyond the visible area.
    // Keep grips at the viewport edge, not on an unreachable off-screen box.
    for (const [index, [name, , x, y]] of handles.entries()) {
      const button = frame.children[index];
      const lift = name === "rotate" ? 26 : 0;
      const u = (left + right + x * (right - left)) / 2;
      const v = (top + bottom + y * (bottom - top)) / 2 - lift;
      button.style.left = Math.max(0, Math.min(area.width, u)) - left + "px";
      button.style.top = Math.max(0, Math.min(area.height, v)) - top + lift + "px";
    }
    Object.assign(frame.style, {
      left: left + "px",
      top: top + "px",
      width: right - left + "px",
      height: bottom - top + "px",
    });
  }
  const observer = new ResizeObserver(position);
  container.addEventListener("scroll", position);
  return {
    sync(next) {
      bounds = next;
      if (!bounds) {
        observer.disconnect();
        layer.remove();
        return;
      }
      if (!layer.isConnected) {
        container.after(layer);
        observer.observe(container);
      }
      position();
    },
    dispose() {
      observer.disconnect();
      container.removeEventListener("scroll", position);
    },
  };
}

/** Grips use uncut geometry, never the clipped destination mask. All changes remain in the preview form. */
export function mountTransformHandles(
  dialog,
  controls,
  bounds,
  pivot,
  { canvas, container },
  toPoint,
  render,
) {
  const width = bounds.maxX + 1 - bounds.minX,
    height = bounds.maxY + 1 - bounds.minY;
  const box = { x: bounds.minX + width / 2, y: bounds.minY + height / 2, width, height };
  const frame = document.createElement("div");
  frame.className = "selection-transform-box";
  frame.setAttribute("role", "group");
  frame.setAttribute("aria-label", "画布变换手柄");
  const viewport = document.createElement("div");
  viewport.className = "selection-transform-viewport";
  viewport.append(frame);
  dialog.append(viewport);
  const uncut = new Map();
  const { scaleX, scaleY, rotation, dx, dy } = controls;
  for (const field of [scaleX, scaleY, rotation]) field.step = "any";
  rotation.min = "-360";
  let gesture = null;
  const read = () => ({
    dx: dx.valueAsNumber,
    dy: dy.valueAsNumber,
    sx: scaleX.valueAsNumber,
    sy: scaleY.valueAsNumber,
    angle: rotation.valueAsNumber,
  });
  function write(values) {
    dx.valueAsNumber = values.dx;
    dy.valueAsNumber = values.dy;
    scaleX.valueAsNumber = values.sx;
    scaleY.valueAsNumber = values.sy;
    rotation.valueAsNumber = values.angle;
  }
  function set(values) {
    write(values);
    void render();
  }
  function layout() {
    const { sx, sy, angle, dx, dy } = read();
    const rect = canvas.getBoundingClientRect();
    const zoom = rect.width / canvas.width;
    const c = Math.cos(angle * radians),
      s = Math.sin(angle * radians);
    const u = (box.x - pivot.x) * sx,
      v = (box.y - pivot.y) * sy;
    const area = container.getBoundingClientRect();
    const cx = rect.left + (pivot.x + dx + c * u - s * v) * zoom;
    const cy = rect.top + (pivot.y - dy + s * u + c * v) * zoom;
    Object.assign(frame.style, {
      left: cx - area.left + "px",
      top: cy - area.top + "px",
      width: width * zoom * Math.abs(sx) + "px",
      height: height * zoom * Math.abs(sy) + "px",
      transform: `translate(-50%,-50%) rotate(${angle}deg) scale(${Math.sign(sx)},${Math.sign(sy)})`,
    });
    frame.style.setProperty(
      "--grip-upright",
      `scale(${Math.sign(sx)},${Math.sign(sy)}) rotate(${-angle}deg)`,
    );
    // Keep the uncut box for rendering and keyboard nudges. Project each
    // visible grip onto the viewport, then undo the box rotation/reflection
    // when expressing that screen-space displacement in the button's axes.
    for (const [i, grip] of handles.entries()) {
      const [name, , x, y] = grip;
      const button = frame.children[i];
      const a = (x * width * zoom * sx) / 2;
      const b = (y * height * zoom * sy) / 2 - (name === "rotate" ? 26 * Math.sign(sy) : 0);
      const px = cx + c * a - s * b;
      const py = cy + s * a + c * b;
      uncut.set(button, { x: px, y: py });
      const tx = Math.max(area.left, Math.min(area.right, px)) - px;
      const ty = Math.max(area.top, Math.min(area.bottom, py)) - py;
      button.style.translate =
        tx || ty ? Math.sign(sx) * (c * tx + s * ty) + "px " + Math.sign(sy) * (c * ty - s * tx) + "px" : "";
      button.style.zIndex = tx || ty ? String(-firstDragOrder.indexOf(grip)) : "";
    }
    frame.dataset.angle = Math.round(angle) + "°";
    frame.classList.toggle("rotated", angle !== 0);
  }
  // The original rotation gesture measures angular displacement about the
  // unshifted pivot. Offsets are applied separately by the raster compositor.
  const angleAt = (point) => Math.atan2(point.y - pivot.y, point.x - pivot.x) / radians;
  function move(event) {
    if (event.pointerId !== gesture?.id) return;
    if (gesture.clientX === event.clientX && gesture.clientY === event.clientY) return;
    gesture.clientX = event.clientX;
    gesture.clientY = event.clientY;
    const point = toPoint(canvas, event);
    if (gesture.rotate) {
      const delta = angleAt(point) - angleAt(gesture);
      set({ ...gesture, angle: (gesture.angle + (((delta + 540) % 360) - 180)) % 360 });
    } else set(resize(gesture, point, pivot, box, gesture.centered));
  }
  function end(event) {
    if (event.pointerId !== gesture?.id) return;
    if (event.type === "pointerup") {
      if (event.clientX !== gesture.clientX || event.clientY !== gesture.clientY) move(event);
    } else set(gesture);
    gesture = null;
  }
  for (const [name, label, x, y] of handles) {
    const button = makeButton(name, label, x, y);
    button.onpointerdown = (event) => {
      if (gesture || event.button !== 0 || !event.isPrimary || !dx.form.reportValidity()) return;
      event.preventDefault();
      button.setPointerCapture(event.pointerId);
      gesture = {
        ...read(),
        x,
        y,
        id: event.pointerId,
        centered: event.altKey,
        rotate: name === "rotate",
        clientX: event.clientX,
        clientY: event.clientY,
      };
      if (gesture.rotate) Object.assign(gesture, toPoint(canvas, event));
    };
    button.onpointermove = move;
    button.onpointerup = button.onpointercancel = button.onlostpointercapture = end;
    button.onkeydown = (event) => {
      const direction = { ArrowUp: -1, ArrowLeft: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
      if (!direction || !dx.form.reportValidity()) return;
      event.preventDefault();
      const step = direction * (event.shiftKey ? 10 : 1);
      const start = read();
      if (name === "rotate") set({ ...start, angle: (start.angle + step) % 360 });
      else {
        const center = uncut.get(button);
        const horizontal = event.key === "ArrowLeft" || event.key === "ArrowRight";
        const point = toPoint(canvas, {
          clientX: center.x + (horizontal ? step : 0),
          clientY: center.y + (horizontal ? 0 : step),
        });
        set(resize({ ...start, x, y }, point, pivot, box, event.altKey));
      }
    };
    frame.append(button);
  }
  // The first mouse drag can catch a grip before the dialog is visible.
  // Hit test once in the original canvas coordinates, then use the very
  // same resize geometry as an explicit handle drag in the preview.
  function initialGrip(name, origin, centered) {
    const [, , x, y] = handles.find(([grip]) => grip === name);
    const start = { ...read(), x, y };
    if (name === "rotate") {
      const initial = angleAt(origin);
      return (point) => write({ ...start, angle: ((angleAt(point) - initial + 540) % 360) - 180 });
    }
    return (point) => write(resize(start, point, pivot, box, centered));
  }
  // Project the grip, not the selection, onto the viewport before the toolbar
  // changes its height. The original uncut bounds still define the fixed edge.
  function hitInitialGrip(origin) {
    const rect = canvas.getBoundingClientRect();
    const area = container.getBoundingClientRect();
    const zoom = rect.width / canvas.width;
    const px = rect.left + origin.x * zoom;
    const py = rect.top + origin.y * zoom;
    for (const [name, , x, y] of firstDragOrder) {
      const rotate = name === "rotate";
      if (!rotate && (!x || !y) && Math.min(width, height) * zoom < 48) continue;
      const u = rect.left + (box.x + (x * width) / 2) * zoom;
      const v = rect.top + (box.y + (y * height) / 2) * zoom - (rotate ? 26 : 0);
      const deltaX = px - Math.max(area.left, Math.min(area.right, u));
      const deltaY = py - Math.max(area.top, Math.min(area.bottom, v));
      if (Math.hypot(deltaX, deltaY) <= (rotate ? 14 : 10) + 1e-8) {
        return initialGrip(name, origin, false);
      }
    }
    return null;
  }
  return { layout, hitInitialGrip, initialGrip };
}
