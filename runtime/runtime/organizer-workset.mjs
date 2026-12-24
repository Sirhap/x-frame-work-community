export function clampFrameIndex(index, count) {
  const total = Math.floor(Number(count));
  const max = Number.isFinite(total) && total > 0 ? total - 1 : 0;
  const value = Math.floor(Number(index));
  return Number.isFinite(value) ? Math.min(Math.max(value, 0), max) : 0;
}

/** Plan a range change from the highlighted state. The export workset is independent. */
export function resolveRangeSelection(frames, anchorUid, targetUid) {
  const single = { mode: "single", uid: targetUid };
  if (!Array.isArray(frames) || frames.length === 0 || anchorUid == null || anchorUid === targetUid)
    return single;

  let anchor = -1;
  let target = -1;
  for (const [index, frame] of frames.entries()) {
    if (frame == null) continue;
    if (frame.uid === anchorUid) anchor = index;
    if (frame.uid === targetUid) target = index;
    if (anchor >= 0 && target >= 0) break;
  }
  if (anchor < 0 || target < 0 || anchor === target) return single;

  const lo = Math.min(anchor, target);
  const hi = Math.max(anchor, target);
  for (let index = lo; index <= hi; index++) {
    if (!frames[index]?.highlighted) return { mode: "range", target: true, lo, hi };
  }
  return { mode: "range", target: false, lo, hi };
}

/** Update the highlights in displayed order and return the range anchor. */
export function activateFrameHighlight(frames, anchorUid, targetUid, { shiftKey, ctrlKey, metaKey } = {}) {
  const frame = frames.find((item) => item?.uid === targetUid);
  if (!frame) return anchorUid;

  if (shiftKey) {
    const range = resolveRangeSelection(frames, anchorUid, targetUid);
    if (range.mode === "range") {
      for (let index = range.lo; index <= range.hi; index++) {
        if (frames[index]) frames[index].highlighted = range.target;
      }
      return anchorUid;
    }
  } else if (ctrlKey || metaKey) {
    frame.highlighted = !frame.highlighted;
    return targetUid;
  }
  clearHighlightedFrames(frames);
  frame.highlighted = true;
  return targetUid;
}

export function resolveWorksetToggleAction(frames) {
  if (!Array.isArray(frames)) return { action: "noop", count: 0 };
  let count = 0;
  let selected = 0;
  for (const frame of frames) {
    if (!frame?.highlighted) continue;
    count++;
    if (frame.selected) selected++;
  }
  if (count === 0) return { action: "noop", count };
  return { action: selected === count ? "remove" : "add", count };
}

/** Return the removed frames in their original order for undo and export. */
export function pickFramesToRemove(frames, groupSize, keepCount, keepEdge) {
  if (
    !Array.isArray(frames) ||
    frames.length === 0 ||
    groupSize < 2 ||
    keepCount < 1 ||
    keepCount >= groupSize
  )
    return [];
  const removed = [];
  const keepFirst = keepEdge === "first";
  const removeCount = groupSize - keepCount;
  for (let start = 0; start < frames.length; start += groupSize) {
    const end = Math.min(start + groupSize, frames.length);
    const length = end - start;
    if (length < groupSize) {
      // A trailing partial group has no complete end-aligned sample.
      const from = keepFirst ? start + Math.min(keepCount, length) : start;
      for (let index = from; index < end; index++) removed.push(frames[index]);
    } else if (keepFirst) {
      for (let index = end - removeCount; index < end; index++) removed.push(frames[index]);
    } else {
      for (let index = start; index < start + removeCount; index++) removed.push(frames[index]);
    }
  }
  return removed;
}

export function clearHighlightedFrames(frames) {
  for (const frame of frames) {
    if (frame?.highlighted) frame.highlighted = false;
  }
  return null;
}

export function filterSelectedFrames(frames, onlyHighlighted) {
  return frames.filter((frame) => frame?.selected && (!onlyHighlighted || frame.highlighted));
}

/** Keep one order for the organizer, the saved project, and file exports. */
export function orderWorksetFrames(frames, sortMode) {
  if (sortMode !== "name") return frames;
  return [...frames].sort((left, right) => String(left.name ?? "").localeCompare(String(right.name ?? "")));
}
