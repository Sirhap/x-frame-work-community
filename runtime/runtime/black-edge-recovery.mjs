const srgbToLinearTable = (function () {
  const table = new Float32Array(256);
  for (let index = 0; index < 256; index++) {
    const normalized = index / 255;
    table[index] = normalized <= 0.04045 ? normalized / 12.92 : Math.pow((normalized + 0.055) / 1.055, 2.4);
  }
  return table;
})();
function srgbToLinearFromTable(srgb8) {
  return srgbToLinearTable[0 | srgb8];
}
function linearToSrgb8(linear) {
  const srgb = linear <= 0.0031308 ? 12.92 * linear : 1.055 * Math.pow(linear, 1 / 2.4) - 0.055,
    srgb8 = Math.round(255 * srgb);
  return srgb8 < 0 ? 0 : srgb8 > 255 ? 255 : srgb8;
}
function rgbToLinearArray(rgb) {
  return new Float32Array([
    srgbToLinearFromTable(rgb[0]),
    srgbToLinearFromTable(rgb[1]),
    srgbToLinearFromTable(rgb[2]),
  ]);
}
function isDarkNeutralColor(rgb) {
  const oklab = (function (r, g, b) {
    const lCbrt = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b),
      mCbrt = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b),
      sCbrt = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b),
      oklabA = 1.9779984951 * lCbrt - 2.428592205 * mCbrt + 0.4505937099 * sCbrt,
      oklabB = 0.0259040371 * lCbrt + 0.7827717662 * mCbrt - 0.808675766 * sCbrt;
    return {
      L: 0.2104542553 * lCbrt + 0.793617785 * mCbrt - 0.0040720468 * sCbrt,
      C: Math.sqrt(oklabA * oklabA + oklabB * oklabB),
    };
  })(srgbToLinearFromTable(rgb[0]), srgbToLinearFromTable(rgb[1]), srgbToLinearFromTable(rgb[2]));
  return oklab.L < 0.2 && oklab.C < 0.04;
}
function smoothstep(edge0, edge1, x) {
  if (x <= edge0) return 0;
  if (x >= edge1) return 1;
  const t = (x - edge0) / (edge1 - edge0);
  return t * t * (3 - 2 * t);
}
function residualWeight(residualDist, residualLimit) {
  if (residualLimit <= 0) return 0;
  return 1 - smoothstep(0.05, 0.25, residualDist / residualLimit);
}
function alphaWeight(alpha) {
  return alpha <= 0.05 || alpha >= 0.9
    ? 0
    : alpha >= 0.15 && alpha <= 0.8
      ? 1
      : alpha < 0.15
        ? smoothstep(0.05, 0.15, alpha)
        : 1 - smoothstep(0.8, 0.9, alpha);
}
function neighborhoodSupportWeight(blendField, residualField, x, y, width, height) {
  const minX = x - 2 < 0 ? 0 : x - 2,
    maxX = x + 2 >= width ? width - 1 : x + 2,
    maxY = y + 2 >= height ? height - 1 : y + 2;
  let totalCount = 0,
    supportCount = 0;
  for (let row = y - 2 < 0 ? 0 : y - 2; row <= maxY; row++)
    for (let col = minX; col <= maxX; col++) {
      const pixelIndex = row * width + col;
      totalCount++;
      if (residualField[pixelIndex] < 0.08 && blendField[pixelIndex] > 0.5) supportCount++;
    }
  if (0 === totalCount) return 0;
  const supportRatio = supportCount / totalCount;
  return supportRatio >= 0.3 ? 1 : supportRatio <= 0.1 ? 0 : (supportRatio - 0.1) / (0.3 - 0.1);
}
class ColorsTooCloseError extends Error {
  constructor(distSquared, epsilonSquared) {
    super(
      "[black-edge-recovery] ||F-B||² = " +
        distSquared.toFixed(6) +
        " < ε² = " +
        epsilonSquared.toFixed(6) +
        ", refusing to execute",
    );
    this.name = "FBTooCloseError";
  }
}
export function areColorsDistinguishable(colorA, colorB) {
  if (null == colorA || null == colorB) return false;
  const linearA = rgbToLinearArray(colorA),
    linearB = rgbToLinearArray(colorB),
    deltaR = linearB[0] - linearA[0],
    deltaG = linearB[1] - linearA[1],
    deltaB = linearB[2] - linearA[2];
  return deltaR * deltaR + deltaG * deltaG + deltaB * deltaB >= 0.0225;
}
/**
 * Recover the chosen foreground from pixels contaminated by the sampled spill color.
 * Modifies RGB in place and retains the input alpha channel.
 * @param {ImageData} imageData
 * @param {{targetColor: number[], spillColor: number[], strength: number}} op
 */
export function applyBlackEdgeRecovery(imageData, op) {
  const width = imageData.width,
    height = imageData.height,
    data = imageData.data,
    pixelCount = width * height,
    targetLinear = rgbToLinearArray(op.targetColor),
    spillLinear = rgbToLinearArray(op.spillColor),
    spillDelta = new Float32Array([
      spillLinear[0] - targetLinear[0],
      spillLinear[1] - targetLinear[1],
      spillLinear[2] - targetLinear[2],
    ]),
    spillDeltaSq =
      spillDelta[0] * spillDelta[0] + spillDelta[1] * spillDelta[1] + spillDelta[2] * spillDelta[2];
  if (spillDeltaSq < 0.0225) throw new ColorsTooCloseError(spillDeltaSq, 0.0225);
  const spillDeltaNorm = Math.sqrt(spillDeltaSq),
    strength = Math.max(0, Math.min(100, 0 | op.strength)) / 100;
  if (strength <= 0) return;
  const targetIsDark = isDarkNeutralColor(op.targetColor),
    blendField = new Float32Array(pixelCount),
    residualField = new Float32Array(pixelCount);
  for (let pixelIndex = 0; pixelIndex < pixelCount; pixelIndex++) {
    const pixelOffset = 4 * pixelIndex,
      linearR = srgbToLinearFromTable(data[pixelOffset]),
      linearG = srgbToLinearFromTable(data[pixelOffset + 1]),
      linearB = srgbToLinearFromTable(data[pixelOffset + 2]),
      deltaR = linearR - targetLinear[0],
      deltaG = linearG - targetLinear[1],
      deltaB = linearB - targetLinear[2];
    const projectedBlend =
      (deltaR * spillDelta[0] + deltaG * spillDelta[1] + deltaB * spillDelta[2]) / spillDeltaSq;
    const blendT = Math.max(0, Math.min(1, projectedBlend));
    const residualR = linearR - (targetLinear[0] + blendT * spillDelta[0]),
      residualG = linearG - (targetLinear[1] + blendT * spillDelta[1]),
      residualB = linearB - (targetLinear[2] + blendT * spillDelta[2]);
    blendField[pixelIndex] = blendT;
    residualField[pixelIndex] = Math.sqrt(
      residualR * residualR + residualG * residualG + residualB * residualB,
    );
  }
  for (let row = 0; row < height; row++)
    for (let col = 0; col < width; col++) {
      const pixelIndex = row * width + col,
        blendT = blendField[pixelIndex],
        residualW = residualWeight(residualField[pixelIndex], spillDeltaNorm),
        alphaW = alphaWeight(blendT),
        invBlendT = 1 - blendT;
      if (0 === residualW || 0 === alphaW || invBlendT < 0.15) continue;
      const supportW =
        residualW * alphaW * neighborhoodSupportWeight(blendField, residualField, col, row, width, height);
      if (supportW < 0.01) continue;
      const pixelOffset = 4 * pixelIndex,
        linearR = srgbToLinearFromTable(data[pixelOffset]),
        linearG = srgbToLinearFromTable(data[pixelOffset + 1]),
        linearB = srgbToLinearFromTable(data[pixelOffset + 2]),
        spillFraction = 1 - invBlendT,
        unclampedR = (linearR - spillFraction * spillLinear[0]) / invBlendT,
        unclampedG = (linearG - spillFraction * spillLinear[1]) / invBlendT,
        unclampedB = (linearB - spillFraction * spillLinear[2]) / invBlendT,
        spillR = unclampedR < 0 ? 0 : unclampedR > 1 ? 1 : unclampedR,
        spillG = unclampedG < 0 ? 0 : unclampedG > 1 ? 1 : unclampedG,
        spillB = unclampedB < 0 ? 0 : unclampedB > 1 ? 1 : unclampedB,
        candidateDeltaR = spillR - targetLinear[0],
        candidateDeltaG = spillG - targetLinear[1],
        candidateDeltaB = spillB - targetLinear[2],
        candidateDeltaSq =
          candidateDeltaR * candidateDeltaR +
          candidateDeltaG * candidateDeltaG +
          candidateDeltaB * candidateDeltaB,
        originalDeltaR = linearR - targetLinear[0],
        originalDeltaG = linearG - targetLinear[1],
        originalDeltaB = linearB - targetLinear[2];
      if (
        candidateDeltaSq >
        originalDeltaR * originalDeltaR + originalDeltaG * originalDeltaG + originalDeltaB * originalDeltaB
      )
        continue;
      const blendStrength = strength * supportW;
      let outR = linearR + blendStrength * (spillR - linearR),
        outG = linearG + blendStrength * (spillG - linearG),
        outB = linearB + blendStrength * (spillB - linearB);
      if (targetIsDark) {
        const darkenStrength = 0.3 * strength * supportW;
        outR += darkenStrength * (targetLinear[0] - outR);
        outG += darkenStrength * (targetLinear[1] - outG);
        outB += darkenStrength * (targetLinear[2] - outB);
      }
      data[pixelOffset] = linearToSrgb8(outR);
      data[pixelOffset + 1] = linearToSrgb8(outG);
      data[pixelOffset + 2] = linearToSrgb8(outB);
    }
}
