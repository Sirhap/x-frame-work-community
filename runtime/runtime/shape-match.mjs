import { computeLocalFrame } from "../assets/local-frame.js";

const minAreaRatio = 1 / 1.3;
const maxAreaRatio = 1.3;
const minimumCompactnessArea = 200;

/**
 * Check a candidate mask against the area, axis ratio, and compactness of a reference.
 * Each untested diagnostic and layer result is represented by null.
 * @param {Uint8Array | Uint8ClampedArray} mask
 * @param {{area: number, pcaMajor?: number, pcaMinor?: number, compactness?: number | null} | null} shapeStats
 * @param {number} width
 * @param {number} height
 */
export function checkShapeMatch(mask, shapeStats, width, height) {
  const hasReference = shapeStats != null;
  const result = {
    passed: !hasReference,
    ratioA: null,
    rSeed: null,
    rCand: null,
    rSegment: null,
    ratioC: null,
    layerPassed: [hasReference ? false : null, null, null],
    candArea: null,
    candPerimeter: null,
    candCompactness: null,
  };
  if (!hasReference) return result;
  const maskWidth = width | 0;
  const maskHeight = height | 0;
  const pixelCount = maskWidth * maskHeight;
  if (maskWidth <= 0 || maskHeight <= 0 || mask?.length !== pixelCount) return result;
  if (!(mask instanceof Uint8Array || mask instanceof Uint8ClampedArray)) {
    const bytes = new Uint8Array(pixelCount);
    bytes.set(mask);
    mask = bytes;
  }

  let area = 0;
  let perimeter = 0;
  for (let y = 0; y < maskHeight; y++) {
    for (let x = 0; x < maskWidth; x++) {
      const index = y * maskWidth + x;
      if (!mask[index]) continue;
      area++;
      if (x === 0 || !mask[index - 1]) perimeter++;
      if (x === maskWidth - 1 || !mask[index + 1]) perimeter++;
      if (y === 0 || !mask[index - maskWidth]) perimeter++;
      if (y === maskHeight - 1 || !mask[index + maskWidth]) perimeter++;
    }
  }
  if (area < 3 || perimeter === 0) return result;
  const compactness = (perimeter * perimeter) / (4 * Math.PI * area);
  result.candArea = area;
  result.candPerimeter = Math.sqrt(compactness * 4 * Math.PI * area);
  result.candCompactness = compactness;
  const referenceArea = shapeStats.area | 0;
  if (referenceArea === 0) return result;

  const ratioA = area / referenceArea;
  result.ratioA = ratioA;
  result.layerPassed[0] = ratioA >= minAreaRatio && ratioA <= maxAreaRatio;
  if (!result.layerPassed[0]) return result;

  const frame = computeLocalFrame(mask, maskWidth, maskHeight);
  const referenceMajor = Number.isFinite(shapeStats.pcaMajor) ? shapeStats.pcaMajor : 0;
  if (!frame?.majorLen) {
    result.rSegment = "degenerate";
    result.layerPassed[1] = false;
    return result;
  }
  if (referenceMajor === 0) {
    result.rSegment = "degenerate";
  } else {
    const referenceMinor = Number.isFinite(shapeStats.pcaMinor) ? shapeStats.pcaMinor : 0;
    const referenceRatio = referenceMinor / referenceMajor;
    const candidateRatio = frame.minorLen / frame.majorLen;
    result.rSeed = referenceRatio;
    result.rCand = candidateRatio;
    if (referenceRatio < 0.15) {
      result.rSegment = "elongated";
      result.layerPassed[1] = candidateRatio < 0.25;
    } else {
      const middleRange = referenceRatio < 0.6;
      const ratioLimit = middleRange ? 1.667 : 1.429;
      const ratio = candidateRatio / referenceRatio;
      result.rSegment = middleRange ? "mid" : "compact";
      result.layerPassed[1] = ratio >= 1 / ratioLimit && ratio <= ratioLimit;
    }
    if (!result.layerPassed[1]) return result;
  }

  const referenceCompactness = shapeStats.compactness;
  if (area >= minimumCompactnessArea && Number.isFinite(referenceCompactness) && referenceCompactness !== 0) {
    const ratioC = compactness / referenceCompactness;
    result.ratioC = ratioC;
    result.layerPassed[2] = ratioC >= 0.4 && ratioC <= 2.5;
  }
  result.passed = result.layerPassed[2] !== false;
  return result;
}
