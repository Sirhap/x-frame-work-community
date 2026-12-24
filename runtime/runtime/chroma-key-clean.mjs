const srgbToLinear = Float32Array.from({ length: 256 }, (_, channel) => {
  const srgb = channel / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
});

function toOklab(red, green, blue) {
  const r = srgbToLinear[red];
  const g = srgbToLinear[green];
  const b = srgbToLinear[blue];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const axisB = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return {
    lightness: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    chroma: Math.sqrt(a * a + axisB * axisB),
    hue: Math.atan2(axisB, a),
  };
}

function toChroma(red, green, blue) {
  return {
    cb: red * -0.168736 + green * -0.331264 + blue * 0.5 + 128,
    cr: red * 0.5 + green * -0.418688 + blue * -0.081312 + 128,
  };
}

function falloff(position) {
  const t = Math.min(1, Math.max(0, position));
  return 1 - t * t * (3 - 2 * t);
}

function keyColorWeight(pixel, key, maximumChroma) {
  if (pixel.lightness < 0.22 || pixel.chroma < 0.03 || pixel.chroma >= maximumChroma) return 0;
  const hueDifference = Math.abs(pixel.hue - key.hue);
  const hueDistance = Math.min(hueDifference, 2 * Math.PI - hueDifference);
  const hueFalloffStart = Math.PI / 12;
  const hueWeight = falloff((hueDistance - hueFalloffStart) / hueFalloffStart);
  const chromaWeight =
    pixel.chroma <= key.chroma
      ? pixel.chroma / key.chroma
      : falloff((pixel.chroma - key.chroma) / (maximumChroma - key.chroma));
  return hueWeight * chromaWeight;
}

function clampByte(value) {
  return Math.min(255, Math.max(0, Math.round(value)));
}

/**
 * Replace the keyed color and feather its edges in YCbCr, using OKLab to protect other hues.
 * @param {ImageData|{width: number, height: number, data: Uint8ClampedArray}} imageData Source RGBA.
 * @param {ArrayLike<number>} keyColor Background RGB.
 * @param {ArrayLike<number>} fillColor Replacement RGBA.
 * @param {number} cleanStrength Width of the fully replaced band.
 * @param {number} edgeSoftness Width of the surrounding feathered band.
 * @param {{mask?: ArrayLike<number>}} [options] Optional selection coverage.
 * @returns {ImageData|{width: number, height: number, data: Uint8ClampedArray}} A new pixel buffer.
 */
export function cleanChromaKey(imageData, keyColor, fillColor, cleanStrength, edgeSoftness, options) {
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
  const selection = options?.mask;
  if (selection && selection.length !== pixelCount) {
    throw new Error(`[pixels] chromaKeyClean mask size mismatch: ${selection.length} vs ${pixelCount}`);
  }
  const key = [keyColor[0] & 255, keyColor[1] & 255, keyColor[2] & 255];
  const fill = [fillColor[0] & 255, fillColor[1] & 255, fillColor[2] & 255, fillColor[3] & 255];
  const keyLab = toOklab(...key);
  const keyChroma = toChroma(...key);
  const chromatic = keyLab.chroma >= 0.02;
  const maximumChroma = 1.5 * keyLab.chroma;
  const cleanupBand = (cleanStrength | 0) * 0.6;
  const featherWidth = (edgeSoftness | 0) * 0.3;
  const outerBand = cleanupBand + featherWidth;
  const data = new Uint8ClampedArray(byteLength);
  new Uint8Array(data.buffer).set(imageData.data);

  for (let pixel = 0; pixel < pixelCount; pixel++) {
    const offset = pixel * 4;
    const alpha = data[offset + 3];
    if (!alpha || (selection && !(selection[pixel] & 255))) continue;
    const red = data[offset];
    const green = data[offset + 1];
    const blue = data[offset + 2];
    let innerBand = cleanupBand;
    if (chromatic) {
      const weight = keyColorWeight(toOklab(red, green, blue), keyLab, maximumChroma);
      if (weight === 0) continue;
      innerBand *= weight;
    }

    const { cb, cr } = toChroma(red, green, blue);
    const deltaCb = cb - keyChroma.cb;
    const deltaCr = cr - keyChroma.cr;
    const distance = Math.sqrt(deltaCb * deltaCb + deltaCr * deltaCr);
    if (distance <= innerBand) {
      data.set(fill, offset);
      continue;
    }
    if (featherWidth <= 0 || distance > outerBand) continue;

    const sourceWeight = (distance - innerBand) / (outerBand - innerBand);
    if (!fill[3]) {
      data[offset + 3] = Math.round(alpha * sourceWeight);
      continue;
    }
    // Feathered pixels move toward the key chroma before blending the replacement.
    const fillWeight = 1 - sourceWeight;
    const correctedCb = cb - fillWeight * deltaCb - 128;
    const correctedCr = cr - fillWeight * deltaCr - 128;
    const luma = red * 0.299 + green * 0.587 + blue * 0.114;
    const correctedRed = clampByte(luma + correctedCr * 1.402);
    const correctedGreen = clampByte(luma - correctedCb * 0.344136 - correctedCr * 0.714136);
    const correctedBlue = clampByte(luma + correctedCb * 1.772);
    data[offset] = Math.round(correctedRed * sourceWeight + fill[0] * fillWeight);
    data[offset + 1] = Math.round(correctedGreen * sourceWeight + fill[1] * fillWeight);
    data[offset + 2] = Math.round(correctedBlue * sourceWeight + fill[2] * fillWeight);
    data[offset + 3] = Math.round(alpha * sourceWeight + fill[3] * fillWeight);
  }

  return typeof ImageData === "function" ? new ImageData(data, width, height) : { width, height, data };
}
