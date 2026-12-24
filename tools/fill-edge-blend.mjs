const MAX_EDGE_RESTORE_RADIUS = 600;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const referenceSrgbToLinear = (value) => {
  const c = value / 255;
  return Math.fround(c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
};
const referenceLinearToSrgb = (value) => {
  if (value <= 0) return 0;
  if (value >= 1) return 255;
  return clamp(
    Math.trunc((value <= 0.0031308 ? value * 12.92 : value ** (1 / 2.4) * 1.055 - 0.055) * 255 + 0.5),
    0,
    255,
  );
};
const rgbToReferenceYcbcr = (r, g, b) => ({
  y: r * 0.299 + g * 0.587 + b * 0.114,
  cb: r * -0.168736 + g * -0.331264 + b * 0.5 + 128,
  cr: r * 0.5 + g * -0.418688 + b * -0.081312 + 128,
});
const referenceYcbcrToRgb = (y, cb, cr) => ({
  r: clamp(Math.round(y + (cr - 128) * 1.402), 0, 255),
  g: clamp(Math.round(y - (cb - 128) * 0.344136 - (cr - 128) * 0.714136), 0, 255),
  b: clamp(Math.round(y + (cb - 128) * 1.772), 0, 255),
});
const normalizeReferenceMode = (mode) => (mode === 2 ? 2 : 1);

function applyReferenceEdgeRestore(
  data,
  source,
  width,
  height,
  selectedMask,
  operationMask,
  protectedMask,
  referenceColor,
  replacementColor,
  radius,
  mode,
  selectionThresholdSquared,
) {
  const safeRadius = Math.max(0, Math.min(MAX_EDGE_RESTORE_RADIUS, Math.trunc(radius || 0)));
  if (!safeRadius) return;
  const pixelCount = width * height;
  const edgeSource = new Uint8ClampedArray(data);
  const visited = new Uint8Array(pixelCount);
  const queued = new Uint8Array(pixelCount);
  // 使用紧凑前沿下标列表，避免大半径下每层重复全图扫描 O(radius * W * H)
  let frontier = [];

  for (let pixel = 0; pixel < pixelCount; pixel += 1) {
    if (!selectedMask[pixel]) continue;
    if (operationMask && !operationMask[pixel]) continue;
    const x = pixel % width;
    const y = Math.floor(pixel / width);
    if (
      (x > 0 && !selectedMask[pixel - 1]) ||
      (x + 1 < width && !selectedMask[pixel + 1]) ||
      (y > 0 && !selectedMask[pixel - width]) ||
      (y + 1 < height && !selectedMask[pixel + width])
    ) {
      frontier.push(pixel);
    }
  }

  const referenceLinear = [
    referenceSrgbToLinear(referenceColor.r),
    referenceSrgbToLinear(referenceColor.g),
    referenceSrgbToLinear(referenceColor.b),
  ];
  const replacementLinear = [
    referenceSrgbToLinear(replacementColor.r),
    referenceSrgbToLinear(replacementColor.g),
    referenceSrgbToLinear(replacementColor.b),
  ];
  const linearAxis = referenceLinear.map((channel, index) => channel - replacementLinear[index]);
  const linearAxisLengthSquared = linearAxis.reduce((sum, channel) => sum + channel * channel, 0);
  const halfLinearAxisLengthSquared = linearAxisLengthSquared * 0.5;
  const replacementYcbcr = rgbToReferenceYcbcr(replacementColor.r, replacementColor.g, replacementColor.b);
  let minimumAlpha = replacementColor.a;
  let maximumAlpha = replacementColor.a;
  const alphaDelta = replacementColor.a - referenceColor.a;

  const maximumVisitedNeighborAlpha = (pixel) => {
    const x = pixel % width;
    const y = Math.floor(pixel / width);
    let maximum = 0;
    for (let offsetY = -1; offsetY <= 1; offsetY += 1) {
      for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
        if (!offsetX && !offsetY) continue;
        const neighborX = x + offsetX;
        const neighborY = y + offsetY;
        if (neighborX < 0 || neighborX >= width || neighborY < 0 || neighborY >= height) continue;
        const neighbor = neighborY * width + neighborX;
        if (!visited[neighbor]) continue;
        const alpha = data[neighbor * 4 + 3];
        if (alpha > maximum) maximum = alpha;
      }
    }
    return maximum;
  };

  const constrainLayerAlpha = (pixel, candidate, layer) => {
    let alpha = clamp(Math.trunc(candidate + 0.5), 0, 255);
    if (alphaDelta > 0) alpha = Math.min(alpha, maximumAlpha);
    else if (alphaDelta < 0) {
      alpha = Math.max(alpha, minimumAlpha);
      const neighborAlpha = maximumVisitedNeighborAlpha(pixel);
      if (neighborAlpha >= 241) {
        const recovered = Math.trunc((layer / safeRadius) * (255 - neighborAlpha) + neighborAlpha + 0.5);
        alpha = Math.max(alpha, recovered);
      }
    }
    return alpha;
  };

  const modeNumber = normalizeReferenceMode(mode);
  const threshold = Math.max(0, Math.trunc(selectionThresholdSquared || 0));
  const expandedThreshold = Math.min(260100, threshold * 4);
  const thresholdRange = expandedThreshold - threshold;
  if (modeNumber === 0 && thresholdRange <= 0) return;
  if (modeNumber !== 0 && referenceColor.a === replacementColor.a && linearAxisLengthSquared < 0.0001) {
    return;
  }

  for (let layer = 1; layer <= safeRadius; layer += 1) {
    const next = [];
    for (let i = 0; i < frontier.length; i += 1) {
      const pixel = frontier[i];
      const x = pixel % width;
      const y = Math.floor(pixel / width);
      const tryPush = (neighbor) => {
        if (operationMask && !operationMask[neighbor]) return;
        if (!selectedMask[neighbor] && !visited[neighbor] && !queued[neighbor]) {
          queued[neighbor] = 1;
          next.push(neighbor);
        }
      };
      if (x > 0) tryPush(pixel - 1);
      if (x + 1 < width) tryPush(pixel + 1);
      if (y > 0) tryPush(pixel - width);
      if (y + 1 < height) tryPush(pixel + width);
    }
    if (!next.length) break;
    // f57 scans the candidate bitmap from index 0 each layer. Processing
    // order affects the minimum alpha among already visited neighbors.
    next.sort((a, b) => a - b);
    const layerWeight = 1 - (layer - 1) / safeRadius;
    let layerChanged = false;
    let alphaTotal = 0;
    let alphaCount = 0;

    for (let i = 0; i < next.length; i += 1) {
      const pixel = next[i];
      visited[pixel] = 1;
      if (protectedMask?.[pixel]) continue;
      const offset = pixel * 4;
      if (modeNumber === 0) {
        const redDelta = edgeSource[offset] - referenceColor.r;
        const greenDelta = edgeSource[offset + 1] - referenceColor.g;
        const blueDelta = edgeSource[offset + 2] - referenceColor.b;
        const distanceSquared = redDelta * redDelta + greenDelta * greenDelta + blueDelta * blueDelta;
        if (distanceSquared > expandedThreshold) {
          if (edgeSource[offset + 3] !== 255) layerChanged = true;
          continue;
        }
        const toleranceWeight =
          distanceSquared > threshold ? 1 - (distanceSquared - threshold) / thresholdRange : 1;
        const influence = toleranceWeight * (1 - (layer - 0.5) / safeRadius) * toleranceWeight;
        data[offset] = clamp(
          Math.trunc(edgeSource[offset] + (replacementColor.r - referenceColor.r) * influence + 0.5),
          0,
          255,
        );
        data[offset + 1] = clamp(
          Math.trunc(edgeSource[offset + 1] + (replacementColor.g - referenceColor.g) * influence + 0.5),
          0,
          255,
        );
        data[offset + 2] = clamp(
          Math.trunc(edgeSource[offset + 2] + (replacementColor.b - referenceColor.b) * influence + 0.5),
          0,
          255,
        );
        data[offset + 3] = clamp(Math.trunc(edgeSource[offset + 3] + alphaDelta * influence + 0.5), 0, 255);
        layerChanged = true;
        continue;
      }
      if (linearAxisLengthSquared < 0.0001) {
        data[offset + 3] = constrainLayerAlpha(
          pixel,
          edgeSource[offset + 3] + layerWeight * alphaDelta,
          layer,
        );
        layerChanged = true;
        alphaTotal += data[offset + 3];
        alphaCount += 1;
        continue;
      }
      const pixelLinear = [
        referenceSrgbToLinear(edgeSource[offset]),
        referenceSrgbToLinear(edgeSource[offset + 1]),
        referenceSrgbToLinear(edgeSource[offset + 2]),
      ];
      const relative = pixelLinear.map((channel, index) => channel - replacementLinear[index]);
      const projection =
        relative.reduce((sum, channel, index) => sum + channel * linearAxis[index], 0) /
        linearAxisLengthSquared;
      let confidence = 0;
      if (projection > 0.01) {
        if (modeNumber === 2) confidence = 1;
        else {
          const residual = relative.map((channel, index) => channel - projection * linearAxis[index]);
          const residualSquared = residual.reduce((sum, channel) => sum + channel * channel, 0);
          if (residualSquared < halfLinearAxisLengthSquared) {
            confidence = 1 - residualSquared / halfLinearAxisLengthSquared;
          }
        }
      }
      if (projection <= 0.01 || confidence <= 0) {
        alphaTotal += data[offset + 3];
        alphaCount += 1;
        continue;
      }
      const magnitude = Math.min(1, projection) * confidence;
      if (modeNumber === 2) {
        const colorInfluence = layerWeight * Math.sqrt(Math.min(1, projection));
        const converted = rgbToReferenceYcbcr(
          edgeSource[offset],
          edgeSource[offset + 1],
          edgeSource[offset + 2],
        );
        const recovered = referenceYcbcrToRgb(
          converted.y,
          colorInfluence * (replacementYcbcr.cb - converted.cb) + converted.cb,
          colorInfluence * (replacementYcbcr.cr - converted.cr) + converted.cr,
        );
        data[offset] = recovered.r;
        data[offset + 1] = recovered.g;
        data[offset + 2] = recovered.b;
        const alphaCandidate = projection < 0.3 ? 255 : edgeSource[offset + 3] + colorInfluence * alphaDelta;
        data[offset + 3] = constrainLayerAlpha(pixel, alphaCandidate, layer);
      } else {
        let taper = 1;
        if (linearAxisLengthSquared >= 0.0001 && safeRadius > 2 && layer > safeRadius * 0.7) {
          taper = Math.max(0.2, Math.min(1, (safeRadius - layer) / (safeRadius * 0.3)));
        }
        const colorScale = magnitude * -taper;
        for (let channel = 0; channel < 3; channel += 1) {
          data[offset + channel] = referenceLinearToSrgb(
            clamp(pixelLinear[channel] + colorScale * linearAxis[channel], 0, 1),
          );
        }
        data[offset + 3] = constrainLayerAlpha(
          pixel,
          edgeSource[offset + 3] + layerWeight * magnitude * alphaDelta,
          layer,
        );
      }
      layerChanged = true;
      alphaTotal += data[offset + 3];
      alphaCount += 1;
    }

    if (modeNumber !== 0 && alphaCount > 0) {
      const averageAlpha = Math.trunc(alphaTotal / alphaCount);
      if (alphaDelta > 0) {
        const blendedMaximum = Math.trunc((maximumAlpha * 2 + averageAlpha) / 3);
        maximumAlpha = Math.min(maximumAlpha, blendedMaximum);
      } else if (alphaDelta < 0) {
        const blendedMinimum = Math.trunc((minimumAlpha * 2 + averageAlpha) / 3);
        minimumAlpha = Math.max(minimumAlpha, blendedMinimum);
      }
    }
    frontier = next;
    if (!layerChanged) break;
  }

  if (operationMask) {
    for (let pixel = 0; pixel < pixelCount; pixel += 1) {
      if (operationMask[pixel]) continue;
      const offset = pixel * 4;
      data[offset] = source[offset];
      data[offset + 1] = source[offset + 1];
      data[offset + 2] = source[offset + 2];
      data[offset + 3] = source[offset + 3];
    }
  }
}

/** Work-in-progress adapter. Inputs are arrays of four RGBA bytes. */
export function restoreBlendEdges(pixels, width, height, selected, reference, replacement, radius, mode) {
  if (![1, 2].includes(mode)) throw new RangeError("Expected mode 1 or 2");
  if (pixels.length !== width * height * 4 || selected.length !== width * height)
    throw new RangeError("Invalid buffer size");
  const output = Uint8ClampedArray.from(pixels);
  const color = ([r, g, b, a]) => ({ r, g, b, a });
  applyReferenceEdgeRestore(
    output,
    pixels,
    width,
    height,
    selected,
    null,
    null,
    color(reference),
    color(replacement),
    radius,
    mode,
    0,
  );
  return output;
}
