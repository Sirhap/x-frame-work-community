const sampleRadius = 3;
const maximumColorSpread = 0.03;

const srgbToLinear = Float32Array.from({ length: 256 }, (_, channel) => {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
});

function toOklab(red, green, blue) {
  const r = srgbToLinear[red];
  const g = srgbToLinear[green];
  const b = srgbToLinear[blue];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return {
    lightness: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

function median(values) {
  const sorted = values.slice().sort((left, right) => left - right);
  const middle = sorted.length >>> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) * 0.5;
}

function standardDeviation(values) {
  let mean = 0;
  let sumSquaredDifferences = 0;
  for (let index = 0; index < values.length; index++) {
    const value = values[index];
    const delta = value - mean;
    mean += delta / (index + 1);
    sumSquaredDifferences += delta * (value - mean);
  }
  return Math.sqrt(sumSquaredDifferences / (values.length - 1));
}

/**
 * Pick an RGB sample from the 7×7 neighborhood of the rounded image coordinates.
 * Returns null for an empty neighborhood or one with too much color variation.
 * @param {{data: ArrayLike<number>, width: number, height: number}} imageData
 * @param {number} x
 * @param {number} y
 * @returns {[number, number, number] | null}
 */
export function pickReferenceColor(imageData, x, y) {
  if (!imageData?.data || typeof imageData.width !== "number" || typeof imageData.height !== "number") {
    throw new Error("[pixels] invalid imageData");
  }
  let { data } = imageData;
  const width = imageData.width | 0;
  const height = imageData.height | 0;
  if (width <= 0 || height <= 0) {
    throw new Error(`[pixels] non-positive image dimensions: ${width}x${height}`);
  }
  const byteLength = width * height * 4;
  if (data.length !== byteLength) {
    throw new Error(`[pixels] imageData.data.length ${data.length} != ${byteLength}`);
  }
  if (!(data instanceof Uint8Array || data instanceof Uint8ClampedArray)) {
    const bytes = new Uint8Array(byteLength);
    bytes.set(data);
    data = bytes;
  }

  const centerX = Math.round(x) | 0;
  const centerY = Math.round(y) | 0;
  const offsets = [];
  const lightnessValues = [];
  const aValues = [];
  const bValues = [];
  for (let dy = -sampleRadius; dy <= sampleRadius; dy++) {
    // Replicate edge pixels and preserve the signed 32-bit coordinate arithmetic.
    const row = Math.min(height - 1, Math.max(0, (centerY + dy) | 0));
    for (let dx = -sampleRadius; dx <= sampleRadius; dx++) {
      const column = Math.min(width - 1, Math.max(0, (centerX + dx) | 0));
      const offset = (row * width + column) * 4;
      if (data[offset + 3] === 0) continue;
      const { lightness, a, b } = toOklab(data[offset], data[offset + 1], data[offset + 2]);
      offsets.push(offset);
      lightnessValues.push(lightness);
      aValues.push(a);
      bValues.push(b);
    }
  }
  if (offsets.length === 0) return null;
  if (offsets.length > 1) {
    const lightnessSpread = standardDeviation(lightnessValues);
    const aSpread = standardDeviation(aValues);
    const bSpread = standardDeviation(bValues);
    const spread = Math.sqrt(bSpread * bSpread + (lightnessSpread * lightnessSpread + aSpread * aSpread));
    if (spread > maximumColorSpread) return null;
  }

  const medianLightness = median(lightnessValues);
  const medianA = median(aValues);
  const medianB = median(bValues);
  let closestOffset = offsets[0];
  let closestDistance = Infinity;
  for (let index = 0; index < offsets.length; index++) {
    const dl = lightnessValues[index] - medianLightness;
    const da = aValues[index] - medianA;
    const db = bValues[index] - medianB;
    // This addition order preserves the selected pixel for nearly equal distances.
    const distance = db * db + (dl * dl + da * da);
    if (distance < closestDistance) {
      closestOffset = offsets[index];
      closestDistance = distance;
    }
  }
  return [data[closestOffset], data[closestOffset + 1], data[closestOffset + 2]];
}
