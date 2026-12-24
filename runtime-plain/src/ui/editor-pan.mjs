// Temporary viewport gesture: it never switches tools or starts a canvas edit.
export function bindEditorPan(container, { canStartSpace, onMode }) {
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  const editor = container.closest(".editor-overlay");
  const interactive = "button, summary, a[href], [role=button], [role=menuitem]";
  let spaceHeld = false;
  let pointerFocused = null;
  let gesture = null;
  let mode = null;

  function sync() {
    const next = gesture ? "grabbing" : spaceHeld ? "grab" : null;
    if (next !== mode) {
      mode = next;
      onMode(mode);
    }
  }

  function end() {
    const id = gesture?.id;
    gesture = null;
    if (id != null && container.hasPointerCapture(id)) container.releasePointerCapture(id);
    sync();
  }

  function reset() {
    spaceHeld = false;
    end();
  }

  function blocked(target) {
    if (
      target?.isContentEditable ||
      target?.closest?.("input, textarea, select, dialog[open]") ||
      document.querySelector("dialog:modal")
    )
      return true;
    const control = target?.closest?.(interactive);
    // A mouse click on an editor tool may leave it focused. It must not turn
    // the next Space+drag into another click, while Tab focus still activates it.
    return control && (!editor?.contains(control) || control !== pointerFocused);
  }

  function isSpace(event) {
    return event.code === "Space" || event.key === " ";
  }

  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Tab") pointerFocused = null;
      if (!isSpace(event)) return;
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.shiftKey ||
        blocked(event.target) ||
        !canStartSpace() ||
        (event.repeat && !spaceHeld)
      )
        return;
      event.preventDefault();
      if (event.target?.closest?.(interactive)) event.stopPropagation();
      spaceHeld = true;
      sync();
    },
    options,
  );

  window.addEventListener(
    "keyup",
    (event) => {
      if (!isSpace(event) || !spaceHeld) return;
      spaceHeld = false;
      if (gesture?.button === 0) end();
      else sync();
    },
    options,
  );

  document.addEventListener(
    "pointerdown",
    (event) => {
      if (spaceHeld && container.contains(event.target)) return;
      pointerFocused = event.target?.closest?.(interactive) ?? null;
    },
    options,
  );
  document.addEventListener(
    "focusin",
    (event) => {
      const control = event.target?.closest?.(interactive);
      if (control !== pointerFocused) pointerFocused = null;
      if (spaceHeld && (blocked(event.target) || control)) reset();
    },
    options,
  );
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.hidden) reset();
    },
    options,
  );
  window.addEventListener(
    "blur",
    (event) => {
      if (event.target === window) reset();
    },
    options,
  );

  container.addEventListener(
    "pointerdown",
    (event) => {
      if (gesture || event.defaultPrevented) return;
      const button = event.button;
      if (button === 0) {
        if (
          !spaceHeld ||
          !event.isPrimary ||
          event.pointerType !== "mouse" ||
          blocked(document.activeElement) ||
          !canStartSpace()
        )
          return;
      } else if (button !== 1 && button !== 2) return;

      event.preventDefault();
      event.stopPropagation();
      gesture = {
        id: event.pointerId,
        button,
        x: event.clientX,
        y: event.clientY,
        left: container.scrollLeft,
        top: container.scrollTop,
      };
      container.setPointerCapture(event.pointerId);
      sync();
    },
    options,
  );

  window.addEventListener(
    "pointermove",
    (event) => {
      if (gesture?.id !== event.pointerId) return;
      event.preventDefault();
      event.stopPropagation();
      const requiredButton = [1, 4, 2][gesture.button];
      if (!(event.buttons & requiredButton)) return end();
      container.scrollLeft = gesture.left - (event.clientX - gesture.x);
      container.scrollTop = gesture.top - (event.clientY - gesture.y);
    },
    options,
  );

  function release(event) {
    if (gesture?.id !== event.pointerId) return;
    if (event.type === "pointercancel") reset();
    else end();
  }
  window.addEventListener("pointerup", release, options);
  window.addEventListener("pointercancel", release, options);
  container.addEventListener("lostpointercapture", release, options);

  return () => {
    controller.abort();
    reset();
  };
}
