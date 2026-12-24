const referenceChromaFloor = 0.02;
const pixelChromaFloor = 0.03;
const fullHueWeight = Math.PI / 12;
const zeroHueWeight = Math.PI / 6;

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
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const axisB = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return {
    lightness: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a,
    b: axisB,
    chroma: Math.sqrt(a * a + axisB * axisB),
    hue: Math.atan2(axisB, a),
  };
}

function encodeChannel(linear) {
  const value = Math.max(0, Math.min(1, linear));
  const srgb = value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055;
  return Math.round(srgb * 255);
}

function writeRgb(data, offset, lightness, a, b) {
  const lRoot = lightness + 0.3963377774 * a + 0.2158037573 * b;
  const mRoot = lightness - 0.1055613458 * a - 0.0638541728 * b;
  const sRoot = lightness - 0.0894841775 * a - 1.291485548 * b;
  const l = lRoot * lRoot * lRoot;
  const m = mRoot * mRoot * mRoot;
  const s = sRoot * sRoot * sRoot;
  data[offset] = encodeChannel(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s);
  data[offset + 1] = encodeChannel(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s);
  data[offset + 2] = encodeChannel(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s);
}

function smoothstep(start, end, value) {
  const position = Math.max(0, Math.min(1, (value - start) / (end - start)));
  return position * position * (3 - 2 * position);
}

/** Reduce chroma near the sampled hue while preserving alpha and OKLab lightness. */
export function despillRgbaInPlace({ data, refColor, strength }) {
  if (strength === 0) return;
  const reference = toOklab(refColor[0], refColor[1], refColor[2]);
  if (reference.chroma < referenceChromaFloor) return;
  const maximumChroma = 1.5 * reference.chroma;
  for (let offset = 0; offset < data.length; offset += 4) {
    if (!data[offset + 3]) continue;
    const pixel = toOklab(data[offset], data[offset + 1], data[offset + 2]);
    if (pixel.chroma < pixelChromaFloor || pixel.chroma >= maximumChroma) continue;
    const hueDifference = Math.abs(pixel.hue - reference.hue);
    const hueDistance = Math.min(hueDifference, 2 * Math.PI - hueDifference);
    if (hueDistance >= zeroHueWeight) continue;
    const hueWeight = 1 - smoothstep(fullHueWeight, zeroHueWeight, hueDistance);
    const magnitudeWeight =
      pixel.chroma <= reference.chroma
        ? pixel.chroma / reference.chroma
        : 1 - smoothstep(reference.chroma, maximumChroma, pixel.chroma);
    const scale = 1 - strength * hueWeight * magnitudeWeight;
    writeRgb(data, offset, pixel.lightness, pixel.a * scale, pixel.b * scale);
  }
}
