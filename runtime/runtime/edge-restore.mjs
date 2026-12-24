const linearRgb = Float32Array.from({ length: 256 }, (_, channel) => {
  const srgb = channel / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
});

function expandMaskLine(source, output, start, stride, length, radius) {
  let count = 0;
  let next = 0;
  for (let position = 0; position < length; position++) {
    const end = Math.min(length - 1, position + radius);
    while (next <= end) {
      count += source[start + next * stride];
      next++;
    }
    const previous = position - radius - 1;
    if (previous >= 0) count -= source[start + previous * stride];
    output[start + position * stride] = Number(count > 0);
  }
}

function buildEdgeMask(data, width, height, radius, backgroundRadius, colors) {
  const { target, spill, axis, axisLengthSquared } = colors;
  const seedMask = new Uint8Array(width * height);
  const colorDistanceLimit = ((backgroundRadius / 255) * 1.2) ** 2;
  // Background samples can lie outside the selection being corrected.
  for (let pixel = 0; pixel < seedMask.length; pixel++) {
    const offset = pixel * 4;
    if (!data[offset + 3]) continue;
    const red = linearRgb[data[offset]];
    const green = linearRgb[data[offset + 1]];
    const blue = linearRgb[data[offset + 2]];
    const distance = (red - spill[0]) ** 2 + (green - spill[1]) ** 2 + (blue - spill[2]) ** 2;
    if (distance >= colorDistanceLimit) continue;
    const projection =
      ((red - target[0]) * axis[0] + (green - target[1]) * axis[1] + (blue - target[2]) * axis[2]) /
      axisLengthSquared;
    if (projection >= 0.7) seedMask[pixel] = 1;
  }

  // Two sliding windows produce square dilation in time linear in the canvas size.
  const horizontal = new Uint8Array(seedMask.length);
  for (let row = 0; row < height; row++) {
    expandMaskLine(seedMask, horizontal, row * width, 1, width, radius);
  }
  for (let column = 0; column < width; column++) {
    expandMaskLine(horizontal, seedMask, column, width, height, radius);
  }
  return seedMask;
}

/**
 * Remove colors along the foreground-to-background axis while preserving source alpha.
 * @param {ImageData|{width: number, height: number, data: Uint8ClampedArray}} imageData Source RGBA.
 * @param {ArrayLike<number>} targetColor Intended foreground RGB.
 * @param {ArrayLike<number>} spillColor Sampled background RGB.
 * @param {number} tolerance Maximum distance from the color axis in thousandths.
 * @param {{edgeRadius?: number, backgroundRadius?: number, mask?: ArrayLike<number>}} [options]
 * @returns {ImageData|{width: number, height: number, data: Uint8ClampedArray}} A new pixel buffer.
 */
export function restoreEdgeColors(imageData, targetColor, spillColor, tolerance, options) {
  if (!imageData?.data || typeof imageData.width !== "number" || typeof imageData.height !== "number") {
    throw new Error("[pixels] invalid imageData");
  }
  const width = imageData.width | 0;
  const height = imageData.height | 0;
  if (width <= 0 || height <= 0) {
    throw new Error(`[pixels] non-positive image dimensions: ${width}x${height}`);
  }
  const pixelCount = width * height;
  const byteLength = pixelCount * 4;
  if (imageData.data.length !== byteLength) {
    throw new Error(`[pixels] imageData.data.length ${imageData.data.length} != ${byteLength}`);
  }

  const residualLimit = ((tolerance | 0) / 1000) ** 2;
  const radius = (options?.edgeRadius ?? 0) | 0;
  const backgroundRadius = (options?.backgroundRadius ?? 30) | 0;
  const selection = options?.mask;
  const targetBytes = [targetColor[0] & 255, targetColor[1] & 255, targetColor[2] & 255];
  const spillBytes = [spillColor[0] & 255, spillColor[1] & 255, spillColor[2] & 255];
  if (selection && selection.length !== pixelCount) {
    throw new Error(`[pixels] edgeColorRestore mask size mismatch: ${selection.length} vs ${pixelCount}`);
  }

  const target = targetBytes.map((channel) => linearRgb[channel]);
  const spill = spillBytes.map((channel) => linearRgb[channel]);
  const axis = spill.map((channel, index) => channel - target[index]);
  const axisLengthSquared = axis[0] ** 2 + axis[1] ** 2 + axis[2] ** 2;
  if (axisLengthSquared < 0.0001) {
    throw new Error(
      "[edge-color-restore] ||F-B||²_linear too small (refusing to execute; F 与 B 过于接近，无法区分)",
    );
  }

  const data = new Uint8ClampedArray(byteLength);
  new Uint8Array(data.buffer).set(imageData.data);
  const edgeMask =
    radius > 0
      ? buildEdgeMask(data, width, height, radius, backgroundRadius, {
          target,
          spill,
          axis,
          axisLengthSquared,
        })
      : null;
  for (let pixel = 0; pixel < pixelCount; pixel++) {
    if ((selection && !(selection[pixel] & 255)) || (edgeMask && !edgeMask[pixel])) continue;
    const offset = pixel * 4;
    if (!data[offset + 3]) continue;
    const red = linearRgb[data[offset]] - target[0];
    const green = linearRgb[data[offset + 1]] - target[1];
    const blue = linearRgb[data[offset + 2]] - target[2];
    const projection = (red * axis[0] + green * axis[1] + blue * axis[2]) / axisLengthSquared;
    if (projection < 0 || projection >= 0.85) continue;
    const residual =
      (red - projection * axis[0]) ** 2 +
      (green - projection * axis[1]) ** 2 +
      (blue - projection * axis[2]) ** 2;
    if (residual >= residualLimit) continue;

    // Gradually retain more of the source color on the background side of the axis.
    const targetWeight = projection <= 0.5 ? 1 : (0.9 - projection) / 0.4;
    const sourceWeight = 1 - targetWeight;
    for (let channel = 0; channel < 3; channel++) {
      data[offset + channel] = Math.round(
        data[offset + channel] * sourceWeight + targetBytes[channel] * targetWeight,
      );
    }
  }

  return typeof ImageData === "function" ? new ImageData(data, width, height) : { width, height, data };
}
