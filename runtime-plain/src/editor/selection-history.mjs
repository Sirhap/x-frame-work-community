// Selection changes are relative to a raster revision, not pixel edits themselves.
// Keep a separate budget so repeated picks cannot evict paint history or alter replay.
const MAX_SELECTION_STEPS = 30;

export function createSelectionHistory(getRevision, snapshot) {
  const past = [];
  const future = [];
  const current = (entry) => entry.revision === getRevision();
  const source = (direction) => direction === "undo" ? past : future;

  function push(stack, state) {
    stack.push({ revision: getRevision(), state });
    if (stack.length > MAX_SELECTION_STEPS) stack.shift();
  }

  return {
    clear() {
      past.length = future.length = 0;
    },
    remember(before = snapshot()) {
      push(past, before);
      for (let i = future.length - 1; i >= 0; i--) {
        if (current(future[i])) future.splice(i, 1);
      }
    },
    canStep(direction) {
      return source(direction).some(current);
    },
    step(direction) {
      const from = source(direction);
      const index = from.findLastIndex(current);
      if (index === -1) return null;
      push(from === past ? future : past, snapshot());
      return from.splice(index, 1)[0].state;
    },
  };
}
