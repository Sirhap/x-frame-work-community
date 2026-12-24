const UNREACHED_DISTANCE = 32767;
const ORTHOGONAL_COST = 3;
const DIAGONAL_COST = 4;
const CONNECTIVITY_LIMIT = 10;

/** Compute the saturated Chamfer distance from each pixel to the closest nonzero mask pixel. */
export function computeMaskDistance(mask, width, height) {
  width |= 0;
  height |= 0;
  const pixelCount = width * height;
  const distance = new Int16Array(Math.max(0, pixelCount));
  distance.fill(UNREACHED_DISTANCE);
  if (width <= 0 || height <= 0 || mask?.length !== pixelCount) return distance;
  for (let index = 0; index < pixelCount; index++) {
    if (mask[index] & 255) distance[index] = 0;
  }

  // The second pass mirrors the first to account for seeds below and to the right.
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      let best = distance[index];
      if (best === 0) continue;
      if (x > 0) best = Math.min(best, distance[index - 1] + ORTHOGONAL_COST);
      if (y > 0) {
        const above = index - width;
        best = Math.min(best, distance[above] + ORTHOGONAL_COST);
        if (x > 0) best = Math.min(best, distance[above - 1] + DIAGONAL_COST);
        if (x + 1 < width) best = Math.min(best, distance[above + 1] + DIAGONAL_COST);
      }
      distance[index] = best;
    }
  }
  for (let y = height - 1; y >= 0; y--) {
    for (let x = width - 1; x >= 0; x--) {
      const index = y * width + x;
      let best = distance[index];
      if (best === 0) continue;
      if (x + 1 < width) best = Math.min(best, distance[index + 1] + ORTHOGONAL_COST);
      if (y + 1 < height) {
        const below = index + width;
        best = Math.min(best, distance[below] + ORTHOGONAL_COST);
        if (x > 0) best = Math.min(best, distance[below - 1] + DIAGONAL_COST);
        if (x + 1 < width) best = Math.min(best, distance[below + 1] + DIAGONAL_COST);
      }
      distance[index] = best;
    }
  }
  return distance;
}

/** Test whether any masked pixel lies within the selection propagation threshold. */
export function masksWithinConnectivityTolerance(mask, distance, width, height) {
  width |= 0;
  height |= 0;
  const pixelCount = width * height;
  if (width <= 0 || height <= 0 || mask?.length !== pixelCount || distance?.length !== pixelCount)
    return false;
  for (let index = 0; index < pixelCount; index++) {
    if ((mask[index] & 255) !== 0 && (distance[index] << 16) >> 16 < CONNECTIVITY_LIMIT) return true;
  }
  return false;
}
