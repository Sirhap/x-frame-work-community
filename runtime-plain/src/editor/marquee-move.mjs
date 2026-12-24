/** Move a selection from its immutable baseline. Clipping in a preview never discards off-canvas pixels. */
export function createMarqueeMove(selection, width, height, render) {
  const baseline = selection.getMask();
  const shifted = new Uint8Array(baseline.length);
  let x = 0,
    y = 0;
  let drag = null;

  function preview(dx, dy) {
    shifted.fill(0);
    const start = Math.max(0, -dx);
    const end = Math.min(width, width - dx);
    if (start < end) {
      for (let row = Math.max(0, -dy); row < Math.min(height, height - dy); row++) {
        const offset = row * width;
        shifted.set(baseline.subarray(offset + start, offset + end), offset + start + dx + dy * width);
      }
    }
    selection.combine(shifted, "replace");
    render(dx !== 0 || dy !== 0);
  }

  return {
    begin(point, id) {
      drag = { ...point, id };
    },
    update(point, id, finish = false) {
      if (drag?.id !== id || !point) return;
      const dx = x + Math.round(point.x - drag.x);
      const dy = y + Math.round(point.y - drag.y);
      if (finish) {
        x = dx;
        y = dy;
        drag = null;
      }
      preview(dx, dy);
    },
    cancel(id) {
      if (drag?.id !== id) return;
      drag = null;
      preview(x, y);
    },
    nudge(event) {
      if (event.altKey || event.ctrlKey || event.metaKey || drag) return false;
      const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[
        event.key
      ];
      if (!delta) return false;
      const step = event.shiftKey ? 10 : 1;
      x += delta[0] * step;
      y += delta[1] * step;
      preview(x, y);
      return true;
    },
  };
}

/** Use the already traced mask rather than rescanning or copying a full image. */
export function selectionSpan(outline) {
  let left = Infinity,
    top = Infinity,
    right = 0,
    bottom = 0;
  for (const path of outline) {
    for (const { x, y } of path) {
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }
  return `${right - left}×${bottom - top}`;
}
