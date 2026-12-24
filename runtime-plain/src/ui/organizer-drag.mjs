import Sortable from "../../../runtime/runtime/vendor/sortable.mjs";

/**
 * Sortable moves one tile during a gesture. At drop, replace the tile with
 * the whole highlighted group, in its previous order, excluding its ghosts.
 * The data model is untouched until the gesture is committed.
 */
export function bindOrganizerDrag({ grid, cancelZone, cells, frames, selectOnly, reorder, signal }) {
  const add = grid.querySelector(".thumbnail-cell-add");
  let moving = [];
  let cancelled = false;
  const overCancel = (over) => {
    cancelled = over;
    cancelZone.classList.toggle("drag-cancel-active", over);
  };
  function acceptCancellation(event) {
    if (!moving.length) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    overCancel(true);
  }
  cancelZone.addEventListener("dragenter", acceptCancellation);
  cancelZone.addEventListener("dragover", acceptCancellation);
  cancelZone.addEventListener("dragleave", (event) => {
    if (!cancelZone.contains(event.relatedTarget)) overCancel(false);
  });
  cancelZone.addEventListener("drop", (event) => {
    if (!moving.length) return;
    event.preventDefault();
    overCancel(true);
  });
  document.addEventListener("touchmove", (event) => {
    if (!moving.length) return;
    const touch = event.touches[0];
    if (touch) overCancel(cancelZone.contains(document.elementFromPoint(touch.clientX, touch.clientY)));
  }, { signal, passive: true });
  document.addEventListener("keydown", (event) => {
    if (moving.length && event.key === "Escape") {
      event.preventDefault();
      overCancel(true);
    }
  }, { signal });

  const sortable = new Sortable(grid, {
    draggable: ".thumbnail-cell",
    // Shift is reserved for range selection, including a press with pointer drift.
    filter: (event) => grid.closest(".organize-split").dataset.shelfFilter !== "all" || event.shiftKey ||
      Boolean(event.target.closest(".frame-delete-btn, .frame-edit-btn, .check-icon, .frame-imported-marker")),
    preventOnFilter: false,
    animation: 150,
    forceFallback: navigator.maxTouchPoints > 0,
    fallbackTolerance: 6,
    onStart({ item }) {
      const index = Number(item.dataset.index);
      if (!frames[index].highlighted) selectOnly(index);
      moving = frames.filter((frame) => frame.highlighted);
      if (moving.length > 1) {
        item.dataset.multiDragSize = String(moving.length);
        cells.forEach((cell, i) => {
          if (cell !== item && frames[i].highlighted) cell.classList.add("cell-multi-drag-moving");
        });
      }
      add.remove();
      cancelZone.style.display = "";
      overCancel(false);
    },
    onEnd({ item, oldDraggableIndex: from, newDraggableIndex: to }) {
      const group = moving;
      const undo = cancelled || from === to || to == null;
      moving = [];
      cancelZone.style.display = "none";
      overCancel(false);
      delete item.dataset.multiDragSize;
      for (const cell of cells) cell.classList.remove("cell-multi-drag-moving");
      if (undo) {
        grid.append(...cells, add);
        return;
      }
      grid.append(add);
      const dragged = new Set(group);
      const stationary = frames.filter((frame) => !dragged.has(frame));
      // Only stationary tiles before the dropped anchor contribute to its final index.
      const before = frames.filter((_, index) => index !== from).slice(0, to);
      const at = before.filter((frame) => !dragged.has(frame)).length;
      reorder([...stationary.slice(0, at), ...group, ...stationary.slice(at)]);
    },
  });
  signal.addEventListener("abort", () => sortable.destroy(), { once: true });
}
