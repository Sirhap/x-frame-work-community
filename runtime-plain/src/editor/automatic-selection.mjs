import { diffuseGlobalCandidateMask } from "../../../runtime/runtime/candidate-mask.mjs";
import { closeAutomaticSpecks, fillSelectionHoles } from "./selection-holes.mjs";
import { automaticEdges, interiorSeed, recoverEdges } from "./automatic-edges.mjs";

/**
 * Pick an object from the active layer. A local per-channel limit permits gradual
 * changes, while a second limit against the seed prevents runaway color drift.
 */
export function autoSelectionMask(image, point, tolerance = 15, fillHoles = true) {
  const { data, width, height } = image;
  const x = Math.floor(point.x),
    y = Math.floor(point.y);
  if (x < 0 || y < 0 || x >= width || y >= height) return null;
  const clicked = y * width + x;
  // Alpha 8 is traversable, but not strong enough for a direct pick.
  if (data[clicked * 4 + 3] <= 8) return null;
  const level = Math.round(Math.max(0, Math.min(100, tolerance)));
  const edges = automaticEdges(image, level);
  const seed = interiorSeed(clicked, width, height, edges);
  const local = Math.round(8 + 0.6 * level);
  const drift = Math.round(24 + 1.2 * level);
  const mask = new Uint8Array(width * height);
  const queue = new Uint32Array(mask.length);
  function acceptsEdge(candidate, source) {
    const k = 4 * candidate;
    if (data[k + 3] < 8 || edges.gradient[candidate] > edges.threshold) return false;
    for (let channel = 0; channel < 3; channel++) {
      const value = data[k + channel];
      if (
        Math.abs(value - data[source * 4 + channel]) > local ||
        Math.abs(value - data[seed * 4 + channel]) > drift
      )
        return false;
    }
    return true;
  }
  grow(seed, width, mask, queue, edges.scratch, acceptsEdge);
  recoverEdges(mask, width, height, edges);
  closeAutomaticSpecks(mask, width, height, queue);
  if (!mask[clicked]) {
    // The gradient minimum can land beside a fine stroke. Fall back to a
    // connected wand anchored to the actual pixel, never its rounded neighbor.
    const color = data.subarray(4 * clicked, 4 * clicked + 4);
    const matches = diffuseGlobalCandidateMask(data, color, level, width, height);
    if (!matches) return null;
    mask.fill(0);
    grow(clicked, width, mask, queue, edges.scratch, (i) => matches[i] && data[4 * i + 3] >= 8);
  }
  return fillHoles ? fillSelectionHoles(mask, width, height) : mask;
}

/** Reuse one 4-connected work queue for edge-aware growth and a possible wand fallback. */
function grow(seed, width, mask, queue, visited, accepts) {
  visited.fill(0);
  visited[seed] = 1;
  queue[0] = seed;
  let count = 1;
  function visit(candidate, source) {
    if (visited[candidate]) return;
    visited[candidate] = 1;
    if (accepts(candidate, source)) queue[count++] = candidate;
  }
  for (let j = 0; j < count; j++) {
    const i = queue[j],
      col = i % width;
    mask[i] = 1;
    if (col > 0) visit(i - 1, i);
    if (col + 1 < width) visit(i + 1, i);
    if (i >= width) visit(i - width, i);
    if (i + width < mask.length) visit(i + width, i);
  }
}
