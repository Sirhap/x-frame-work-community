import { restoreGeneralEdges } from "./fill-edge-general.mjs";
import { restoreBlendEdges } from "./fill-edge-blend.mjs";

/** Independent local implementation of the editor fill and edge restoration. */
export function localFloodFillSync(image, x, y, tolerance, color, width, height, options) {
  const opts = options || {};
  // The original kernel forces the effective radius to zero for blend modes
  // other than replace and whenever either output channel is locked.
  const channels = opts.channelMask || { rgb: true, alpha: true };
  const mode = ["overlay", "add", "subtract"].includes(opts.blendMode) ? opts.blendMode : "replace";
  if (image.width !== width || image.height !== height) {
    throw new Error(`floodFill canvas dim mismatch: ${width}x${height} vs ${image.width}x${image.height}`);
  }
  const count = width * height;
  if (opts.mask && opts.mask.length !== count) throw new Error("floodFill mask size mismatch");
  const result = new Uint8ClampedArray(image.data);
  const seedX = Math.round(x) | 0;
  const seedY = Math.round(y) | 0;
  const makeImage = () => new ImageData(result, width, height);
  if (seedX < 0 || seedY < 0 || seedX >= width || seedY >= height) return makeImage();
  const seed = seedY * width + seedX;
  const reference = opts.referenceColor || Array.from(image.data.subarray(seed * 4, seed * 4 + 4));
  const fill = [color[0] & 255, color[1] & 255, color[2] & 255, (color.length > 3 ? color[3] : 255) & 255];
  if (fill.every((channel, i) => channel === (reference[i] ?? (i === 3 ? 255 : 0)))) return makeImage();

  const limit = Math.trunc(((tolerance | 0) * 5.1) ** 2 + 0.5);
  const visited = new Uint8Array(count);
  const queue = new Uint32Array(count);
  let head = 0;
  let tail = 0;
  const mask = opts.mask;
  function enqueue(index) {
    if (visited[index]) return;
    visited[index] = 1;
    if (mask && mask[index] !== 255) return;
    const offset = index * 4;
    let distance = 0;
    for (let c = 0; c < 4; c++) {
      const delta = image.data[offset + c] - (reference[c] ?? (c === 3 ? 255 : 0));
      distance += delta * delta;
    }
    if (distance <= limit) queue[tail++] = index;
  }
  enqueue(seed);
  while (head < tail) {
    const index = queue[head++];
    const px = index % width;
    const py = Math.floor(index / width);
    if (px > 0) enqueue(index - 1);
    if (px + 1 < width) enqueue(index + 1);
    if (py > 0) enqueue(index - width);
    if (py + 1 < height) enqueue(index + width);
    const offset = index * 4;
    const originalAlpha = image.data[offset + 3];
    if ((!channels.rgb || !channels.alpha) && originalAlpha === 0) continue;
    const outAlpha = fill[3] + Math.floor((originalAlpha * (255 - fill[3]) + 127) / 255);
    for (let c = 0; c < 4; c++) {
      if (c === 3 ? !channels.alpha : !channels.rgb) continue;
      const old = image.data[offset + c];
      if (mode === "add") result[offset + c] = Math.min(255, old + fill[c]);
      else if (mode === "subtract") result[offset + c] = Math.max(0, old - fill[c]);
      else if (mode === "overlay") {
        result[offset + c] =
          c === 3
            ? outAlpha
            : outAlpha === 0
              ? 0
              : Math.min(
                  255,
                  Math.floor(
                    (Math.floor((old * originalAlpha * (255 - fill[3]) + 127) / 255) +
                      fill[c] * fill[3] +
                      Math.floor(outAlpha / 2)) /
                      outAlpha,
                  ),
                );
      } else result[offset + c] = fill[c];
    }
  }
  const radius = mode === "replace" && channels.rgb && channels.alpha ? opts.edgeRestoreRadius | 0 : 0;
  if (radius > 0) {
    const selected = new Uint8Array(count);
    for (let i = 0; i < tail; i++) selected[queue[i]] = 1;
    const edgeMode = opts.edgeRestoreMode | 0;
    const restored =
      edgeMode === 1 || edgeMode === 2
        ? restoreBlendEdges(result, width, height, selected, reference, fill, radius, edgeMode)
        : restoreGeneralEdges(result, width, height, selected, reference, fill, radius, limit);
    return new ImageData(restored, width, height);
  }
  return makeImage();
}

/** Preserve the asynchronous entry point used by ordinary editor actions. */
export async function localFloodFill(image, x, y, tolerance, color, width, height, options) {
  return localFloodFillSync(image, x, y, tolerance, color, width, height, options);
}
