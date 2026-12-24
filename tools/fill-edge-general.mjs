export function restoreGeneralEdges(
  pixels,
  width,
  height,
  selected,
  reference,
  replacement,
  radius,
  threshold,
) {
  const count = width * height;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    pixels.length !== count * 4 ||
    selected.length !== count ||
    reference.length !== 4 ||
    replacement.length !== 4
  ) {
    throw new RangeError("Invalid edge restoration buffers or dimensions");
  }
  const output = Uint8ClampedArray.from(pixels);
  const layers = Math.max(0, Math.min(600, Math.trunc(radius)));
  const expanded = Math.min(260100, threshold * 4);
  const range = expanded - threshold;
  if (layers === 0 || range <= 0) return output;

  // f56 selects filled pixels adjacent to an unfilled in-bounds pixel.
  let frontier = new Uint8Array(count);
  const visited = new Uint8Array(count);
  for (let p = 0; p < count; p++) {
    if (selected[p] !== 1) continue;
    const x = p % width;
    if (
      (x > 0 && !selected[p - 1]) ||
      (x + 1 < width && !selected[p + 1]) ||
      (p >= width && !selected[p - width]) ||
      (p + width < count && !selected[p + width])
    ) {
      frontier[p] = 1;
    }
  }
  const delta = replacement.map((v, i) => v - reference[i]);
  for (let layer = 1; layer <= layers; layer++) {
    const next = new Uint8Array(count);
    for (let p = 0; p < count; p++) {
      if (frontier[p] !== 1) continue;
      const x = p % width;
      if (x > 0) next[p - 1] = 1;
      if (x + 1 < width) next[p + 1] = 1;
      if (p >= width) next[p - width] = 1;
      if (p + width < count) next[p + width] = 1;
    }
    let changed = false;
    for (let p = 0; p < count; p++) {
      if (!next[p] || selected[p] || visited[p]) {
        next[p] = 0;
        continue;
      }
      const offset = p * 4;
      const dr = output[offset] - reference[0];
      const dg = output[offset + 1] - reference[1];
      const db = output[offset + 2] - reference[2];
      const distance = dr * dr + dg * dg + db * db;
      if (distance > expanded) {
        if (output[offset + 3] !== 255) changed = true;
      } else {
        const weight = distance > threshold ? 1 - (distance - threshold) / range : 1;
        const influence = weight * weight * (1 - (layer - 0.5) / layers);
        for (let c = 0; c < 4; c++) {
          output[offset + c] = Math.min(
            255,
            Math.max(0, Math.trunc(output[offset + c] + delta[c] * influence + 0.5)),
          );
        }
        changed = true;
      }
      visited[p] = 1;
    }
    if (!changed) break;
    frontier = next;
  }
  return output;
}
