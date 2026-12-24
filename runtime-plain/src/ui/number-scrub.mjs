function steppedValue(base, delta, { min, max, step }) {
  const increment = Number(step);
  const rounded = Math.round(base / increment + delta) * increment;
  return Math.max(Number(min), Math.min(Number(max), rounded));
}

/**
 * Scrub an unfocused numeric input horizontally, using its configured units per pixel.
 * Supply valueAt(base, deltaX, range) for non-linear or cyclic fields.
 * Override clientX for controls which measure movement in whole CSS pixels.
 * Pointer capture keeps the gesture active outside the field; a click still focuses the input.
 */
export function bindNumberScrub(
  wrapper,
  input,
  { read, change, commit, range = () => wrapper.dataset, valueAt = steppedValue, clientX = (event) => event.clientX },
) {
  let gesture = null;

  wrapper.addEventListener("pointerdown", (event) => {
    if (gesture || !event.isPrimary || event.button !== 0 || input.disabled || document.activeElement === input) return;
    event.preventDefault();
    wrapper.setPointerCapture(event.pointerId);
    gesture = { id: event.pointerId, x: clientX(event), value: read(), scrubbed: false };
  });

  wrapper.addEventListener("pointermove", (event) => {
    if (gesture?.id !== event.pointerId) return;
    const delta = clientX(event) - gesture.x;
    if (!gesture.scrubbed && Math.abs(delta) < 3) return;
    gesture.scrubbed = true;
    wrapper.dataset.scrubbing = "true";
    const value = valueAt(gesture.value, delta, range());
    input.value = String(value);
    change(value);
  });

  function finish(event) {
    if (gesture?.id !== event.pointerId) return;
    const { scrubbed } = gesture;
    gesture = null;
    delete wrapper.dataset.scrubbing;
    if (scrubbed) commit?.();
    else if (event.type === "pointerup") {
      input.focus();
      input.select();
    }
  }
  wrapper.addEventListener("pointerup", finish);
  wrapper.addEventListener("pointercancel", finish);
  wrapper.addEventListener("lostpointercapture", finish);
}
