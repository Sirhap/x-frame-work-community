/**
 * The automatic picker uses contrast relative to this frame, not a fixed
 * transparent rim. Compute the 3x3 box blur in two byte passes (quantizing
 * after each axis) and reuse the horizontal scan buffer for Sobel strengths.
 */
export function automaticEdges({ data, width, height }, tolerance) {
  const gradient = new Uint8Array(width * height);
  const row = new Uint8Array(width);
  const smooth = new Uint8Array(gradient.length);
  for (let y = 0; y < height; y++) {
    const start = width * y;
    for (let x = 0; x < width; x++) {
      const i = 4 * (start + x);
      row[x] = Math.round((299 * data[i] + 587 * data[i + 1] + 114 * data[i + 2]) / 1000);
    }
    for (let x = 0; x < width; x++) {
      gradient[start + x] = ((row[x - 1] ?? row[x]) + row[x] + (row[x + 1] ?? row[x])) / 3;
    }
  }
  for (let i = 0; i < smooth.length; i++) {
    smooth[i] =
      ((gradient[i - width] ?? gradient[i]) + gradient[i] + (gradient[i + width] ?? gradient[i])) / 3;
  }

  const histogram = new Uint32Array(256);
  for (let y = 0; y < height; y++) {
    const row = width * y;
    const top = Math.max(0, y - 1) * width,
      bottom = Math.min(height - 1, y + 1) * width;
    for (let x = 0; x < width; x++) {
      const left = Math.max(0, x - 1),
        right = Math.min(width - 1, x + 1);
      const diagonal = smooth[bottom + right] - smooth[top + left];
      const other = smooth[top + right] - smooth[bottom + left];
      const gx = diagonal + other + 2 * (smooth[row + right] - smooth[row + left]);
      const gy = diagonal - other + 2 * (smooth[bottom + x] - smooth[top + x]);
      const strength = Math.min(255, Math.abs(gx) + Math.abs(gy));
      gradient[row + x] = strength;
      histogram[strength]++;
    }
  }
  const bias = Math.round((tolerance - 15) * 1.5);
  const threshold = Math.max(8, Math.min(255, otsu(histogram, gradient.length) + bias));
  return { gradient, threshold, scratch: smooth };
}

/** Otsu's maximum between-class variance, with ties going to the first split. */
function otsu(histogram, count) {
  let total = 0;
  for (let tone = 1; tone < histogram.length; tone++) total += tone * histogram[tone];
  let weight = 0,
    sum = 0,
    best = -1,
    cut = 0;
  for (let tone = 0; tone < histogram.length; tone++) {
    if (!histogram[tone]) continue;
    weight += histogram[tone];
    const rest = count - weight;
    if (!rest) break;
    sum += tone * histogram[tone];
    const distance = sum / weight - (total - sum) / rest;
    const variance = weight * rest * distance * distance;
    if (variance > best) {
      best = variance;
      cut = tone;
    }
  }
  return cut;
}

/** Avoid starting flood fill on a silhouette. Preserve row order on equal strengths. */
export function interiorSeed(seed, width, height, { gradient, threshold }) {
  if (gradient[seed] <= threshold) return seed;
  const x = seed % width,
    y = Math.floor(seed / width);
  let best = seed;
  for (let row = Math.max(0, y - 2); row <= Math.min(y + 2, height - 1); row++) {
    for (let col = Math.max(0, x - 2); col <= Math.min(x + 2, width - 1); col++) {
      const i = row * width + col;
      if (gradient[i] < gradient[best]) best = i;
    }
  }
  return best;
}

/** Square dilation or erosion on 0/1 data. Outside the canvas is neutral. */
function morph(source, target, width, height, dilate) {
  const hit = dilate ? 1 : 0;
  for (let y = 0; y < height; y++) {
    const first = Math.max(0, y - 1) * width,
      last = Math.min(height - 1, y + 1) * width;
    for (let x = 0; x < width; x++) {
      let value = 1 - hit;
      for (let i = first + x; i <= last + x; i += width) {
        if (source[i] === hit || (x && source[i - 1] === hit) || (x + 1 < width && source[i + 1] === hit)) {
          value = hit;
          break;
        }
      }
      target[y * width + x] = value;
    }
  }
}

/** Close thin breaks, then include just one ring of neighboring edge pixels. */
export function recoverEdges(mask, width, height, { gradient, threshold, scratch }) {
  morph(mask, scratch, width, height, true);
  morph(scratch, mask, width, height, false);
  morph(mask, scratch, width, height, true);
  for (let i = 0; i < mask.length; i++) if (gradient[i] > threshold && scratch[i]) mask[i] = 1;
}
