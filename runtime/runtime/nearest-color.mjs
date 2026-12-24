function imageDimensions(imageData) {
  if (!imageData?.data || typeof imageData.width !== "number" || typeof imageData.height !== "number") {
    throw new Error("[pixels] invalid imageData");
  }
  const width = imageData.width | 0;
  const height = imageData.height | 0;
  if (width <= 0 || height <= 0) {
    throw new Error(`[pixels] non-positive image dimensions: ${width}x${height}`);
  }
  const byteLength = width * height * 4;
  if (imageData.data.length !== byteLength) {
    throw new Error(`[pixels] imageData.data.length ${imageData.data.length} != ${byteLength}`);
  }
  return { width, height };
}

/**
 * Chooses the closest RGB(A) color within a circular neighborhood. Color ties
 * favor the closest position and then the first pixel in row-major order.
 * @param {ImageData} imageData Source RGBA pixels.
 * @param {number[]} seedColor Target RGB or RGBA. Alpha participates for translucent targets.
 * @param {number} centerX Horizontal search center in pixels.
 * @param {number} centerY Vertical search center in pixels.
 * @param {number} radius Search radius in pixels.
 * @returns {{x: number, y: number, dist: number, newSeedColor: number[]} | null}
 */
export function findNearestColorInRadius(imageData, seedColor, centerX, centerY, radius) {
  if (!Number.isFinite(radius) || radius < 0) return null;
  if (!Number.isFinite(centerX) || !Number.isFinite(centerY)) return null;
  const { width, height } = imageDimensions(imageData);
  const pixels = imageData.data;
  const searchRadius = radius | 0;
  if (searchRadius < 0) return null;
  const x = Math.round(centerX) | 0;
  const y = Math.round(centerY) | 0;
  const red = seedColor[0] & 255;
  const green = seedColor[1] & 255;
  const blue = seedColor[2] & 255;
  const useAlpha = seedColor.length >= 4 && seedColor[3] < 255;
  const alpha = useAlpha ? seedColor[3] & 255 : 0;

  function colorDistanceSquared(offset) {
    const dr = (pixels[offset] & 255) - red;
    const dg = (pixels[offset + 1] & 255) - green;
    const db = (pixels[offset + 2] & 255) - blue;
    const da = useAlpha ? (pixels[offset + 3] & 255) - alpha : 0;
    return dr * dr + dg * dg + db * db + da * da;
  }

  function match(pixelX, pixelY, distanceSquared) {
    const offset = (pixelY * width + pixelX) * 4;
    return {
      x: pixelX,
      y: pixelY,
      dist: Math.sqrt(distanceSquared),
      newSeedColor: [
        pixels[offset] & 255,
        pixels[offset + 1] & 255,
        pixels[offset + 2] & 255,
        pixels[offset + 3] & 255,
      ],
    };
  }
  if (x >= 0 && x < width && y >= 0 && y < height && colorDistanceSquared((y * width + x) * 4) === 0) {
    return match(x, y, 0);
  }

  // Keep the saved-operation coordinates and squared radii on their 32-bit grid.
  const minimumX = Math.max(0, (x - searchRadius) | 0);
  const maximumX = Math.min(width - 1, (x + searchRadius) | 0);
  const minimumY = Math.max(0, (y - searchRadius) | 0);
  const maximumY = Math.min(height - 1, (y + searchRadius) | 0);
  const radiusSquared = Math.imul(searchRadius, searchRadius) >>> 0;
  let bestX = -1;
  let bestY = -1;
  let bestColorDistance = Infinity;
  let bestPixelDistance = Infinity;
  for (let pixelY = minimumY; pixelY <= maximumY; pixelY += 1) {
    const dy = pixelY - y;
    const verticalDistance = Math.imul(dy, dy) >>> 0;
    if (verticalDistance > radiusSquared) continue;
    for (let pixelX = minimumX; pixelX <= maximumX; pixelX += 1) {
      const dx = pixelX - x;
      const pixelDistance = (Math.imul(dx, dx) + verticalDistance) >>> 0;
      if (pixelDistance > radiusSquared) continue;
      const colorDistance = colorDistanceSquared((pixelY * width + pixelX) * 4);
      if (colorDistance > bestColorDistance) continue;
      if (colorDistance === bestColorDistance && pixelDistance >= bestPixelDistance) continue;
      bestX = pixelX;
      bestY = pixelY;
      bestColorDistance = colorDistance;
      bestPixelDistance = pixelDistance;
    }
  }

  return bestX >= 0 ? match(bestX, bestY, bestColorDistance) : null;
}
