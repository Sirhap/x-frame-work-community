import {
  LIGHT_DEFAULTS,
  LIGHT_VERSION,
  NY_BOUNDS,
  PARAM_BOUNDS,
  clamp,
  finiteOr,
  normalizeRgb,
  normalizeVec3,
  quantize255,
  validateImageData,
  validateMask,
} from "./shadow-geometry.js";

function gaussianKernel(sigma) {
  const radius = Math.max(1, Math.ceil(3 * sigma));
  const variance = 2 * sigma * sigma;
  const weights = new Float32Array(2 * radius + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i++) {
    const weight = Math.exp((-i * i) / variance);
    weights[i + radius] = weight;
    sum += weight;
  }
  for (let i = 0; i < weights.length; i++) weights[i] /= sum;
  return { weights, radius };
}

function* buildHeightMap(rgba, width, height, weights, radius) {
  const map = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      const offset = 4 * index;
      const alpha = rgba[offset + 3];
      if (alpha === 0) continue;
      const luminance = (0.2126 * rgba[offset] + 0.7152 * rgba[offset + 1] + 0.0722 * rgba[offset + 2]) / 255;
      map[index] = (alpha / 255) * (0.65 * luminance + 0.35);
    }
    if ((y + 1) % 8 === 0) yield;
  }

  const row = new Float32Array(width);
  for (let y = 0; y < height; y++) {
    const offset = y * width;
    row.set(map.subarray(offset, offset + width));
    for (let x = 0; x < width; x++) {
      let value = 0;
      for (let k = 0; k < weights.length; k++) {
        value += row[clamp(x + k - radius, 0, width - 1)] * weights[k];
      }
      map[offset + x] = value;
    }
    if ((y + 1) % 8 === 0) yield;
  }
  return map;
}

function verticalRows(map, width, height, weights, radius) {
  const rows = new Float32Array(3 * width);
  const cachedRows = new Int32Array(3).fill(-1);
  return {
    rows,
    offsetFor(y) {
      const slot = y % 3;
      const offset = slot * width;
      if (cachedRows[slot] === y) return offset;
      rows.fill(0, offset, offset + width);
      for (let k = 0; k < weights.length; k++) {
        const source = clamp(y + k - radius, 0, height - 1) * width;
        // Round to Float32 after each tap of the vertical pass.
        for (let x = 0; x < width; x++) rows[offset + x] += map[source + x] * weights[k];
      }
      cachedRows[slot] = y;
      return offset;
    },
  };
}

function prepareLights(input, width, height, diagonal, ps, strengthScale) {
  const lights = [];
  const [minPosition, maxPosition] = ps ? NY_BOUNDS : [0, 1];
  for (const light of input) {
    const color = normalizeRgb(light?.color, LIGHT_DEFAULTS.lightColor);
    const brightness = (color[0] + color[1] + color[2]) / 3;
    if (brightness < 1) continue;
    const radius = finiteOr(light?.radius, 0.75);
    const strength =
      (clamp(finiteOr(light?.intensity, LIGHT_DEFAULTS.intensity), 0, 100) / 100) * strengthScale;
    lights.push({
      x: clamp(finiteOr(light?.nx, LIGHT_DEFAULTS.nx), minPosition, maxPosition) * width,
      y: clamp(finiteOr(light?.ny, LIGHT_DEFAULTS.ny), minPosition, maxPosition) * height,
      z: (clamp(finiteOr(light?.height, LIGHT_DEFAULTS.height), 0, 100) / 100) * diagonal * 0.6,
      radius: (radius > 0 ? radius : 0.75) * diagonal,
      strength,
      color: color.map((channel) => channel / (ps ? 255 : brightness)),
    });
  }
  return lights;
}

/**
 * Apply the LEGACY or PS lighting operation to straight-alpha ImageData.
 * Only opaque mask entries participate. The generator yields after every eight rows of each pass.
 */
export function* applyLighting(imageData, options, width, height, mask, log = () => {}) {
  const rgba = validateImageData(imageData, width, height);
  const selection = validateMask(mask, width, height, log);
  const input = options?.lights;
  if (!Array.isArray(input) || input.length === 0) return false;

  const ps = options.version === LIGHT_VERSION.PS;
  const ambient = clamp(finiteOr(options?.ambient, ps ? LIGHT_DEFAULTS.ambient : 30), 0, 100) / 100;
  const exposure =
    1 + clamp(finiteOr(options?.exposure, LIGHT_DEFAULTS.exposure), ...PARAM_BOUNDS.exposure) / 100;
  const diagonal = Math.sqrt(width * width + height * height);
  const lights = prepareLights(input, width, height, diagonal, ps, ps ? exposure : 1 - ambient);
  if (!ps && !lights.some(({ strength }) => strength > 0)) return false;

  const sigma = Math.max(1, Math.round(Math.min(width, height) / 512));
  const relief = (2 * clamp(finiteOr(options?.relief, LIGHT_DEFAULTS.relief), 0, 100)) / 100;
  const heightScale = sigma * relief;
  const { weights, radius } = gaussianKernel(sigma);
  const map = yield* buildHeightMap(rgba, width, height, weights, radius);
  const { rows, offsetFor } = verticalRows(map, width, height, weights, radius);
  const normal = [0, 0, 1];
  const direction = [0, 0, 1];
  const channels = [0, 0, 0];
  const base = ps ? ambient * exposure : 1;
  let changed = false;

  for (let y = 0; y < height; y++) {
    const center = offsetFor(y);
    const above = offsetFor(Math.max(0, y - 1));
    const below = offsetFor(Math.min(height - 1, y + 1));
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      const rgbaOffset = 4 * index;
      if ((selection && selection[index] !== 255) || rgba[rgbaOffset + 3] === 0) continue;
      const left = Math.max(0, x - 1);
      const right = Math.min(width - 1, x + 1);
      const dx =
        0.125 *
        (rows[above + right] +
          2 * rows[center + right] +
          rows[below + right] -
          rows[above + left] -
          2 * rows[center + left] -
          rows[below + left]);
      const dy =
        0.125 *
        (rows[below + left] +
          2 * rows[below + x] +
          rows[below + right] -
          rows[above + left] -
          2 * rows[above + x] -
          rows[above + right]);
      normalizeVec3(-dx * heightScale, -dy * heightScale, 1, 0, 0, 1, normal);
      channels.fill(base);

      for (const light of lights) {
        if (!ps && light.strength <= 0) continue;
        const lx = light.x - x;
        const ly = light.y - y;
        const lz = light.z;
        const distance = Math.sqrt(lx * lx + ly * ly + lz * lz);
        normalizeVec3(lx, ly, lz, 0, 0, 1, direction);
        const dot = normal[0] * direction[0] + normal[1] * direction[1] + normal[2] * direction[2];
        const facing = dot < 0 ? 0 : dot;
        const ratio = distance / light.radius;

        if (ps) {
          if (facing === 0) continue;
          const gain = light.strength * (facing / (1 + ratio * ratio));
          for (let c = 0; c < 3; c++) channels[c] += gain * light.color[c];
        } else {
          const falloff = facing * (1 / (1 + ratio * ratio));
          const shade = 1 - light.strength * (1 - falloff);
          const gain = 1 + 0.25 * light.strength * falloff;
          const tint = 0.6 * light.strength * falloff;
          for (let c = 0; c < 3; c++) channels[c] *= shade * gain * (1 + (light.color[c] - 1) * tint);
        }
      }

      for (let c = 0; c < 3; c++) {
        const original = rgba[rgbaOffset + c];
        const lit = quantize255(original * channels[c]);
        if (lit !== original) {
          rgba[rgbaOffset + c] = lit;
          changed = true;
        }
      }
    }
    if ((y + 1) % 8 === 0) yield;
  }
  return changed;
}
