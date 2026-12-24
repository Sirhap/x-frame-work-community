function clampIndex(index, size) {
  return Math.min(size - 1, Math.max(0, index));
}

function* blurRows(source, target, width, height, radius, diameter) {
  for (let y = 0; y < height; y++) {
    const offset = y * width;
    let sum = 0;
    for (let dx = -radius; dx <= radius; dx++) {
      sum += source[offset + clampIndex(dx, width)];
    }
    for (let x = 0; x < width; x++) {
      target[offset + x] = Math.floor((sum + radius) / diameter);
      sum -= source[offset + clampIndex(x - radius, width)];
      sum += source[offset + clampIndex(x + radius + 1, width)];
    }
    if ((y + 1) % 8 === 0) yield;
  }
}

function* blurColumns(source, target, width, height, radius, diameter) {
  const sums = new Int32Array(width);
  for (let dy = -radius; dy <= radius; dy++) {
    const offset = clampIndex(dy, height) * width;
    for (let x = 0; x < width; x++) sums[x] += source[offset + x];
  }
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      target[row + x] = Math.floor((sums[x] + radius) / diameter);
    }
    const outgoing = clampIndex(y - radius, height) * width;
    const incoming = clampIndex(y + radius + 1, height) * width;
    for (let x = 0; x < width; x++) {
      sums[x] -= source[outgoing + x];
      sums[x] += source[incoming + x];
    }
    if ((y + 1) % 8 === 0) yield;
  }
}

/** Blur an alpha plane in place using a three-pass box filter. */
export function* softenAlpha(alpha, width, height, blur) {
  if (!Number.isFinite(blur) || blur <= 0) return alpha;
  const radius = Math.min(
    Math.max(1, Math.round((Math.sqrt(blur * blur + 1) - 1) / 2)),
    Math.max(width, height),
  );
  const diameter = 2 * radius + 1;
  const scratch = new Uint8Array(width * height);
  for (let pass = 0; pass < 3; pass++) {
    yield* blurRows(alpha, scratch, width, height, radius, diameter);
    yield* blurColumns(scratch, alpha, width, height, radius, diameter);
  }
  return alpha;
}

/** Crop an alpha plane, optionally keeping a separately softened copy for projection. */
export function* cropShadowAlpha(rgba, width, height, alphaLookup, bounds, labels, blur, soften = true) {
  const padding = bounds ? (soften ? Math.ceil(blur) + 2 : 2) : 0;
  const x0 = bounds ? Math.max(0, bounds.minX - padding) : 0;
  const y0 = bounds ? Math.max(0, bounds.minY - padding) : 0;
  const w = (bounds ? Math.min(width - 1, bounds.maxX + padding) : width - 1) - x0 + 1;
  const h = (bounds ? Math.min(height - 1, bounds.maxY + padding) : height - 1) - y0 + 1;
  if (!(w > 0 && h > 0)) return null;

  const alpha = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = (y0 + y) * width + x0;
    for (let x = 0; x < w; x++) {
      const index = row + x;
      if (!bounds || labels[index] === bounds.id) alpha[y * w + x] = alphaLookup[rgba[4 * index + 3]];
    }
    if ((y + 1) % 8 === 0) yield;
  }

  const soft = soften ? yield* softenAlpha(alpha.slice(), w, h, blur) : alpha;
  return { alpha, soft, x0, y0, w, h };
}

function alphaAt(alpha, width, height, column, row) {
  return column >= 0 && column < width && row >= 0 && row < height ? alpha[row * width + column] : 0;
}

/** Bilinearly sample an alpha plane, treating coordinates outside the image as transparent. */
export function sampleAlpha(alpha, width, height, x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return 0;
  const left = Math.floor(x);
  const top = Math.floor(y);
  const right = left + 1;
  const bottom = top + 1;
  const tx = x - left;
  const ty = y - top;

  const topLeft = alphaAt(alpha, width, height, left, top);
  const topRight = alphaAt(alpha, width, height, right, top);
  const bottomLeft = alphaAt(alpha, width, height, left, bottom);
  const bottomRight = alphaAt(alpha, width, height, right, bottom);
  const topValue = topLeft + (topRight - topLeft) * tx;
  return topValue + (bottomLeft + (bottomRight - bottomLeft) * tx - topValue) * ty;
}

/** Project the source mask onto the ground plane, merging overlapping shadows by maximum alpha. */
export function* projectShadowAlpha(mask, bounds, geometry, options, width, height, destination) {
  const { base, subjectH, cx, lx, ly, lz, mu, tMax } = geometry;
  const blur = Number.isFinite(options?.blurPx) ? Math.max(0, options.blurPx) : 0;
  const anchorX = cx + lx;
  const projectX = (x, scale) => anchorX + (x - anchorX) * scale;
  const projectY = (scale) => base + mu * lz * (scale - 1);
  const projectedX = [
    projectX(bounds.minX, 1),
    projectX(bounds.maxX, 1),
    projectX(bounds.minX, tMax),
    projectX(bounds.maxX, tMax),
  ];
  const nearY = projectY(1);
  const farY = projectY(tMax);
  const xPadding = blur * tMax + 2;
  const yPadding = (blur * (Math.abs(mu * lz) * tMax * tMax)) / Math.max(ly, 1) + 2;
  const minX = Math.max(0, Math.floor(Math.min(...projectedX) - xPadding));
  const maxX = Math.min(width - 1, Math.ceil(Math.max(...projectedX) + xPadding));
  const minY = Math.max(0, Math.floor(Math.min(nearY, farY) - yPadding));
  const maxY = Math.min(height - 1, Math.ceil(Math.max(nearY, farY) + yPadding));
  if (minX > maxX || minY > maxY) return destination;

  const output = destination ?? new Uint8Array(width * height);
  const invHeight = 1 / subjectH;
  const invMu = 1 / mu;
  const invLz = 1 / lz;

  for (let y = minY; y <= maxY; y++) {
    const scale = 1 - (base - y) * invMu * invLz;
    if (!(scale > 0)) continue;
    const heightAboveBase = (ly * (scale - 1)) / scale;
    if (!(heightAboveBase >= 0) || heightAboveBase > subjectH + blur) continue;

    const fraction = Math.min(1, heightAboveBase * invHeight);
    const blend = fraction * fraction * (3 - 2 * fraction);
    const fade = 1 - 0.35 * fraction;
    const sourceY = base - heightAboveBase - mask.y0;
    const invScale = 1 / scale;
    const sourceXOffset = anchorX * (1 - invScale) - mask.x0;

    for (let x = minX; x <= maxX; x++) {
      const sourceX = sourceXOffset + x * invScale;
      const sharp = sampleAlpha(mask.alpha, mask.w, mask.h, sourceX, sourceY);
      const soft = sampleAlpha(mask.soft, mask.w, mask.h, sourceX, sourceY);
      const alpha = (sharp * (1 - blend) + soft * blend) * fade;
      if (alpha < 0.5) continue;

      const index = y * width + x;
      const byte = Math.min(255, Math.round(alpha));
      if (byte > output[index]) output[index] = byte;
    }
    if ((y + 1) % 8 === 0) yield;
  }
  return output;
}

/** Place a shadow behind straight-alpha RGBA pixels and report whether a byte changed. */
export function* compositeShadowAlpha(rgba, width, height, mask, offsetX, offsetY, opacity, color) {
  let changed = false;
  for (let y = 0; y < height; y++) {
    const sourceY = y - offsetY;
    if (sourceY >= 0 && sourceY < height) {
      for (let x = 0; x < width; x++) {
        const sourceX = x - offsetX;
        if (sourceX < 0 || sourceX >= width) continue;
        const shadowAlpha = Math.round(mask[sourceY * width + sourceX] * opacity);
        const index = (y * width + x) * 4;
        const foregroundAlpha = rgba[index + 3];
        if (!shadowAlpha || foregroundAlpha === 255) continue;

        const contribution = shadowAlpha * (255 - foregroundAlpha);
        const alpha = foregroundAlpha + Math.round(contribution / 255);
        const denominator = alpha * 255;
        for (let channel = 0; channel < 3; channel++) {
          const current = rgba[index + channel];
          const composite = Math.round(
            (current * foregroundAlpha * 255 + color[channel] * contribution) / denominator,
          );
          if (composite !== current) {
            rgba[index + channel] = composite;
            changed = true;
          }
        }
        if (alpha !== foregroundAlpha) {
          rgba[index + 3] = alpha;
          changed = true;
        }
      }
    }
    if ((y + 1) % 8 === 0) yield;
  }
  return changed;
}
