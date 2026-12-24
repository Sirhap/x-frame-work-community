const clampUnit = (value) => Math.max(0, Math.min(1, value));
const clampByte = (value) => Math.max(0, Math.min(255, Math.round(value)));

const srgbToLinear = Float32Array.from({ length: 256 }, (_, index) => {
  const srgb = index / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
});
const linearToSrgb = Uint8Array.from({ length: 256 }, (_, index) => {
  const linear = index / 255;
  const srgb = linear <= 0.0031308 ? 12.92 * linear : 1.055 * Math.pow(linear, 1 / 2.4) - 0.055;
  return clampByte(srgb * 255);
});

function applyColorLut({ data }, mask, lut) {
  for (let offset = 0, pixel = 0; offset < data.length; offset += 4, pixel++) {
    if (data[offset + 3] === 0 || (mask != null && mask[pixel] !== 255)) continue;
    data[offset] = lut[data[offset]];
    data[offset + 1] = lut[data[offset + 1]];
    data[offset + 2] = lut[data[offset + 2]];
  }
}

export function applyBrightnessContrast(imageData, brightness, contrast, mask) {
  if (brightness === 0 && contrast === 0) return;
  const offset = (brightness / 100) * 0.5;
  const factor = (contrast + 100) / 100;
  const lookup = Uint8Array.from(srgbToLinear, (linear) => {
    const adjusted = clampUnit((linear - 0.5) * factor + 0.5 + offset);
    return linearToSrgb[Math.round(255 * adjusted)];
  });
  applyColorLut(imageData, mask, lookup);
}

function hslHueToRgb(p, q, t) {
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + 6 * (q - p) * t;
  if (t < 0.5) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function rgbToHsl(red, green, blue) {
  const r = red / 255;
  const g = green / 255;
  const b = blue / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lightness = (max + min) / 2;
  if (max === min) return [0, 0, lightness];

  const delta = max - min;
  const saturation = lightness > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let hue;
  if (max === r) hue = (g - b) / delta + (g < b ? 6 : 0);
  else if (max === g) hue = (b - r) / delta + 2;
  else hue = (r - g) / delta + 4;
  return [hue / 6, saturation, lightness];
}

export function applyHueSaturation({ data }, hue, saturation, lightness, mask) {
  if (hue === 0 && saturation === 0 && lightness === 0) return;
  const hueShift = hue / 360;
  const satShift = saturation / 100;
  const lightShift = lightness / 100;
  for (let offset = 0, pixel = 0; offset < data.length; offset += 4, pixel++) {
    if (data[offset + 3] === 0 || (mask != null && mask[pixel] !== 255)) continue;
    const [h, s, l] = rgbToHsl(data[offset], data[offset + 1], data[offset + 2]);
    const adjustedHue = h + hueShift - Math.floor(h + hueShift);
    const adjustedSat = clampUnit(s + satShift);
    const adjustedLight = clampUnit(l + lightShift);
    if (adjustedSat === 0) {
      data[offset] = data[offset + 1] = data[offset + 2] = Math.round(255 * adjustedLight);
      continue;
    }
    const q =
      adjustedLight < 0.5
        ? adjustedLight * (1 + adjustedSat)
        : adjustedLight + adjustedSat - adjustedLight * adjustedSat;
    const p = 2 * adjustedLight - q;
    data[offset] = Math.round(255 * hslHueToRgb(p, q, adjustedHue + 1 / 3));
    data[offset + 1] = Math.round(255 * hslHueToRgb(p, q, adjustedHue));
    data[offset + 2] = Math.round(255 * hslHueToRgb(p, q, adjustedHue - 1 / 3));
  }
}

export function applyLevels(imageData, inBlack, inWhite, gamma, outBlack, outWhite, mask) {
  if (inBlack === 0 && inWhite === 255 && gamma === 1 && outBlack === 0 && outWhite === 255) return;
  const upper = inWhite > inBlack ? inWhite : inBlack + 1;
  const inputSpan = upper - inBlack;
  const outputSpan = outWhite - outBlack;
  const exponent = 1 / gamma;
  const lookup = Uint8Array.from({ length: 256 }, (_, channel) => {
    if (channel <= inBlack) return clampByte(outBlack);
    if (channel >= upper) return clampByte(outWhite);
    return clampByte(outBlack + Math.pow((channel - inBlack) / inputSpan, exponent) * outputSpan);
  });
  applyColorLut(imageData, mask, lookup);
}

function catmullRom(t, previous, start, end, next) {
  const squared = t * t;
  return (
    0.5 *
    (2 * start +
      (-previous + end) * t +
      (2 * previous - 5 * start + 4 * end - next) * squared +
      (3 * start - previous - 3 * end + next) * (squared * t))
  );
}

/** Build the same RGB/alpha curve table for the editor and saved operations. */
export function buildCurveLut(points) {
  if (points == null || points.length < 2) return null;
  const lut = new Uint8Array(256);
  for (let index = 0; index < points.length - 1; index++) {
    const previous = points[Math.max(0, index - 1)];
    const start = points[index];
    const end = points[index + 1];
    const next = points[Math.min(points.length - 1, index + 2)];
    const span = end.x - start.x;
    for (let x = Math.round(start.x); x <= Math.round(end.x); x++) {
      const t = span !== 0 ? (x - start.x) / span : 0;
      lut[x] = clampByte(
        points.length === 2
          ? start.y + t * (end.y - start.y)
          : catmullRom(t, previous.y, start.y, end.y, next.y),
      );
    }
  }
  return lut;
}

function applyLumaCurve(data, offset, table) {
  const luma = (0.299 * data[offset] + 0.587 * data[offset + 1] + 0.114 * data[offset + 2] + 0.5) | 0;
  const delta = table[luma] - luma;
  if (delta === 0) return;
  data[offset] = clampByte(data[offset] + delta);
  data[offset + 1] = clampByte(data[offset + 1] + delta);
  data[offset + 2] = clampByte(data[offset + 2] + delta);
}

export function applyCurves({ data }, rgb, red, green, blue, alpha, luma, mask) {
  if (rgb == null && red == null && green == null && blue == null && alpha == null && luma == null) return;
  const common = buildCurveLut(rgb);
  const channels = [red, green, blue].map(buildCurveLut);
  const alphaTable = buildCurveLut(alpha);
  const lumaTable = buildCurveLut(luma);
  if (common == null && channels.every((table) => table == null) && alphaTable == null && lumaTable == null)
    return;

  for (let offset = 0, pixel = 0; offset < data.length; offset += 4, pixel++) {
    if (mask != null && mask[pixel] !== 255) continue;
    const opacity = data[offset + 3];
    if (opacity !== 0) {
      for (let channel = 0; channel < 3; channel++) {
        const index = offset + channel;
        const input = common ? common[data[index]] : data[index];
        data[index] = channels[channel] ? channels[channel][input] : input;
      }
      if (lumaTable) applyLumaCurve(data, offset, lumaTable);
    }
    if (alphaTable) data[offset + 3] = alphaTable[opacity];
  }
}
