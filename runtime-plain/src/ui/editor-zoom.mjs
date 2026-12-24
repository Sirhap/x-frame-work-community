import { bindNumberScrub } from "./number-scrub.mjs";

const STEP = 0.1;
// At 1:1 and above, 100 CSS pixels move 8 percentage points (between 10 and 6).
const WHEEL_RATE = 0.0008;
const LINE_PIXELS = 16;
const clamp = (value, minimum = 0.1) => Math.max(minimum, Math.min(5, value));

/** Use scroll distance, not event count, and soften wheel movement below actual size. */
function wheelZoom(current, pixels) {
  const level = (current < 1 ? Math.log(current) : current - 1) - pixels * WHEEL_RATE;
  return level < 0 ? Math.exp(level) : 1 + level;
}

/**
 * Reconcile the same image point after CSS grid has centered or overflowed each axis.
 * Leave bounds to the scroller: an axis that still fits must stay centered.
 */
function captureAnchor(container, canvas, pointer, current, next, remainder) {
  const before = canvas.getBoundingClientRect();
  const viewport = container.getBoundingClientRect();
  const overImage =
    pointer &&
    pointer.clientX >= before.left &&
    pointer.clientX <= before.right &&
    pointer.clientY >= before.top &&
    pointer.clientY <= before.bottom;
  const x = overImage ? pointer.clientX : viewport.left + container.clientWidth / 2;
  const y = overImage ? pointer.clientY : viewport.top + container.clientHeight / 2;
  // CSS scale() can report an inexact width at fractional zoom. Use the logical
  // scale so cumulative wheel ticks do not drift by a device pixel per frame.
  const left = x - ((x - before.left) / current) * next;
  const top = y - ((y - before.top) / current) * next;
  const carryX = remainder && remainder.left === container.scrollLeft ? remainder.x : 0;
  const carryY = remainder && remainder.top === container.scrollTop ? remainder.y : 0;
  return () => {
    const after = canvas.getBoundingClientRect();
    const targetLeft = container.scrollLeft + after.left - left + carryX;
    const targetTop = container.scrollTop + after.top - top + carryY;
    container.scrollLeft = targetLeft;
    container.scrollTop = targetTop;
    if (remainder) {
      // Fractional wheel corrections round in some browsers. Carry the rounding
      // error, but not any scroll blocked at the edge of the viewport.
      remainder.left = container.scrollLeft;
      remainder.top = container.scrollTop;
      const maxLeft = container.scrollWidth - container.clientWidth;
      const maxTop = container.scrollHeight - container.clientHeight;
      remainder.x = Math.max(0, Math.min(maxLeft, targetLeft)) - remainder.left;
      remainder.y = Math.max(0, Math.min(maxTop, targetTop)) - remainder.top;
    }
  };
}

/** Bind the zoom toolbar and canvas gestures, sharing one anchor policy with editor shortcuts. */
export function bindEditorZoom(overlay, { container, canvas, zoomInput }, { read, render, adjustBrush }) {
  const [minus, plus, actual] = overlay.querySelectorAll(".zoom-btn");
  let fit = 1;
  let wheelRemainder = null;
  function sync() {
    const zoom = read();
    zoomInput.value = String(Math.round(zoom * 100));
    actual.classList.toggle("zoom-btn-active", zoom === 1);
    actual.querySelector(".zoom-btn-text").classList.toggle("zoom-btn-text-highlight", zoom === 1);
  }
  function set(next, pointer) {
    if (!pointer) wheelRemainder = null;
    if (next === read()) sync();
    else {
      const remainder = pointer ? (wheelRemainder ??= {}) : null;
      render(next, captureAnchor(container, canvas, pointer, read(), next, remainder));
    }
  }
  // Fit represents the actual available viewport, even beyond manual bounds.
  // Allow stepping back down to that fit on very large images.
  function nudge(steps, pointer) {
    set(clamp(read() + steps * STEP, Math.min(fit, 0.1)), pointer);
  }
  function shortcut(action) {
    if (action === "actual") set(1);
    else if (action === "fit") set(fit);
    else nudge(action === "zoomIn" ? 1 : -1);
  }
  minus.onclick = () => shortcut("zoomOut");
  plus.onclick = () => shortcut("zoomIn");
  actual.onclick = () => shortcut("actual");

  zoomInput.addEventListener("blur", () => {
    const percent = Number.parseInt(zoomInput.value, 10);
    if (Number.isNaN(percent)) sync();
    else set(clamp(percent / 100));
  });
  zoomInput.addEventListener("keydown", (event) => {
    if (event.isComposing || !["Enter", "Escape"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    zoomInput.blur();
  });
  bindNumberScrub(zoomInput.closest(".zoom-percent-wrap"), zoomInput, {
    read,
    // The label is integral, but an odd horizontal movement retains half a percent.
    clientX: (event) => (event.pointerType === "mouse" ? Math.floor(event.clientX) : event.clientX),
    valueAt: (base, dx) => (base * 100 + dx / 2) / 100,
    change: (value) => set(clamp(value)),
  });

  let pending = 0;
  let delta = 0;
  let pointer = null;
  function flushWheel() {
    pending = 0;
    const distance = delta;
    delta = 0;
    if (!distance || !canvas.isConnected) return;
    set(clamp(wheelZoom(read(), distance), Math.min(fit, 0.1)), pointer);
  }
  function onWheel(event) {
    if (event.target.closest(".np-params-panel")) return;
    event.preventDefault();
    // Read the mode before the amount: some browsers expose different units
    // depending on whether the listener checks deltaMode.
    const mode = event.deltaMode;
    const distance = event.deltaY * (mode === 1 ? LINE_PIXELS : mode === 2 ? container.clientHeight : 1);
    if (!distance) return;
    if (
      event.altKey &&
      !event.target.closest(".editor-object-preview") &&
      adjustBrush(distance < 0 ? "larger" : "smaller")
    )
      return;
    // Trackpads can send many small events before a paint. Keep the latest location.
    delta += distance;
    if (pointer?.clientX !== event.clientX || pointer?.clientY !== event.clientY) wheelRemainder = null;
    pointer = { clientX: event.clientX, clientY: event.clientY };
    if (!pending) pending = requestAnimationFrame(flushWheel);
  }
  // The transform dialog sits above (not inside) the scroll container. Let
  // the form scroll independently and zoom only over its on-canvas surface.
  overlay.addEventListener(
    "wheel",
    (event) => {
      if (
        container.contains(event.target) ||
        (event.target.closest("dialog.editor-object-preview") && !event.target.closest("form"))
      )
        onWheel(event);
    },
    { passive: false },
  );

  return {
    sync,
    shortcut,
    updateFit(value) {
      if (value === fit || !Number.isFinite(value) || value <= 0) return;
      const fitted = read() === fit;
      fit = value;
      if (fitted) set(fit);
    },
    // Navigation changes the target for Ctrl+0, not the area being inspected.
    // Reusing the same inner geometry also preserves the scroll position.
    setFrameFit(value, { keepZoom = false } = {}) {
      wheelRemainder = null;
      fit = value > 0 && Number.isFinite(value) ? value : 1;
      render(keepZoom ? read() : fit);
    },
  };
}
