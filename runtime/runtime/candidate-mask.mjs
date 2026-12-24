function createColorMatcher(pixels, color, tolerance) {
  const red = color[0] & 255;
  const green = color[1] & 255;
  const blue = color[2] & 255;
  const alpha = color.length > 3 ? color[3] & 255 : 255;
  // The legacy recipe stores an integer percentage. Squaring the converted
  // radius gives equal thresholds for positive and negative values.
  const radius = ((tolerance | 0) / 100) * 2 * 255;
  const threshold = radius * radius;
  return (index) => {
    const offset = index * 4;
    const dr = (pixels[offset] & 255) - red;
    const dg = (pixels[offset + 1] & 255) - green;
    const db = (pixels[offset + 2] & 255) - blue;
    const da = (pixels[offset + 3] & 255) - alpha;
    return dr * dr + dg * dg + db * db + da * da <= threshold;
  };
}

/**
 * Returns a 0/255 mask for every pixel matching the reference RGBA.
 * @param {Uint8Array|Uint8ClampedArray} pixels Source RGBA.
 * @param {number[]} color Reference RGB or RGBA.
 * @param {number} tolerance Color radius as a percentage.
 * @param {number} width Image width.
 * @param {number} height Image height.
 * @returns {Uint8Array|null} Mask, or null if there are no matching pixels.
 */
export function diffuseGlobalCandidateMask(pixels, color, tolerance, width, height) {
  const imageWidth = width | 0;
  const imageHeight = height | 0;
  const pixelCount = imageWidth * imageHeight;
  if (imageWidth <= 0 || imageHeight <= 0 || pixels?.length !== pixelCount * 4) return null;

  const matches = createColorMatcher(pixels, color, tolerance);
  const mask = new Uint8Array(pixelCount);
  let found = false;
  for (let index = 0; index < pixelCount; index += 1) {
    if (!matches(index)) continue;
    mask[index] = 255;
    found = true;
  }
  return found ? mask : null;
}

/**
 * Returns the four-connected matching region containing the seed pixel.
 * @param {Uint8Array|Uint8ClampedArray} pixels Source RGBA.
 * @param {number} seedX Seed x coordinate before rounding.
 * @param {number} seedY Seed y coordinate before rounding.
 * @param {number[]} color Reference RGB or RGBA.
 * @param {number} tolerance Color radius as a percentage.
 * @param {number} width Image width.
 * @param {number} height Image height.
 * @param {number} areaLimit Positive maximum area, or zero for unlimited.
 * @returns {Uint8Array|null} Mask, or null if the seed fails or the region is too large.
 */
export function diffuseToCandidateMask(pixels, seedX, seedY, color, tolerance, width, height, areaLimit) {
  const imageWidth = width | 0;
  const imageHeight = height | 0;
  const pixelCount = imageWidth * imageHeight;
  if (imageWidth <= 0 || imageHeight <= 0 || pixels?.length !== pixelCount * 4) return null;
  if (!Number.isFinite(seedX) || !Number.isFinite(seedY)) return null;
  const x = Math.round(seedX) | 0;
  const y = Math.round(seedY) | 0;
  if (x < 0 || x >= imageWidth || y < 0 || y >= imageHeight) return null;

  const matches = createColorMatcher(pixels, color, tolerance);
  const seed = y * imageWidth + x;
  if (!matches(seed)) return null;
  const limit = Number.isFinite(areaLimit) && areaLimit > 0 ? areaLimit | 0 : 0;
  const mask = new Uint8Array(pixelCount);
  const queue = new Int32Array(limit > 0 ? Math.min(pixelCount, limit + 1) : pixelCount);
  let count = 0;

  function enqueue(index) {
    if (mask[index] || !matches(index)) return;
    mask[index] = 255;
    if (count < queue.length) queue[count] = index;
    count += 1;
  }

  enqueue(seed);
  for (let current = 0; current < count; current += 1) {
    if (limit > 0 && count > limit) return null;
    const index = queue[current];
    const column = index % imageWidth;
    if (column > 0) enqueue(index - 1);
    if (column + 1 < imageWidth) enqueue(index + 1);
    if (index >= imageWidth) enqueue(index - imageWidth);
    if (index + imageWidth < pixelCount) enqueue(index + imageWidth);
  }
  return mask;
}
