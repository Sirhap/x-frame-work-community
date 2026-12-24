/** Wire the editor's existing scroll tracks to actual canvas overflow, including touch drags. */
export function bindEditorScrollbars(overlay, { container, inner }) {
  function axis(vertical) {
    const track = overlay.querySelector(vertical ? ".fp-custom-scrollbar-v" : ".fp-custom-scrollbar-h");
    const thumb = track.firstElementChild;
    const property = vertical ? "scrollTop" : "scrollLeft";
    const dimension = vertical ? "height" : "width";
    const translate = vertical ? "translateY" : "translateX";
    thumb.style.touchAction = "none";

    function metrics() {
      const visible = vertical ? container.clientHeight : container.clientWidth;
      const extent = vertical ? container.scrollHeight : container.scrollWidth;
      const length = visible - 4; // Two pixels of inset at either end.
      const size = Math.max(24, Math.round((length * visible) / extent));
      return { max: extent - visible, size, travel: length - size };
    }
    thumb.addEventListener("pointerdown", (event) => {
      if (!event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      thumb.setPointerCapture(event.pointerId);
    });
    thumb.addEventListener("pointermove", (event) => {
      if (!thumb.hasPointerCapture(event.pointerId)) return;
      const { max, size, travel } = metrics();
      if (max <= 0 || travel <= 0) return;
      const box = track.getBoundingClientRect();
      const position = vertical ? event.clientY - box.top : event.clientX - box.left;
      // The handle tracks the pointer at its center, including after an off-center grab.
      container[property] = Math.round(((position - 2 - size / 2) / travel) * max);
    });

    return () => {
      const { max, size, travel } = metrics();
      track.style.display = thumb.style.display = max > 0 ? "block" : "none";
      if (max <= 0) return;
      const offset = 2 + Math.round((travel * container[property]) / max);
      thumb.style[dimension] = size + "px";
      thumb.style.transform = translate + "(" + offset + "px)";
    };
  }
  const horizontal = axis(false);
  const vertical = axis(true);
  function sync() {
    horizontal();
    vertical();
  }
  const observer = new ResizeObserver(sync);
  observer.observe(inner);
  observer.observe(container);
  container.addEventListener("scroll", sync);
  return () => {
    observer.disconnect();
    container.removeEventListener("scroll", sync);
  };
}
