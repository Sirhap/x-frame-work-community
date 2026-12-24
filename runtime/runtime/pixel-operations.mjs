import { detectLoopCandidates as detectLocalLoopCandidates } from "../assets/local-loop-candidates.js";
import { findNearestColorInRadius } from "./nearest-color.mjs";
import { restoreEdgeColors as restoreLocalEdgeColors } from "./edge-restore.mjs";
import { cleanChromaKey as cleanLocalChromaKey } from "./chroma-key-clean.mjs";
import { computeMaskDistance, masksWithinConnectivityTolerance } from "./mask-distance.mjs";
import { computeLocalFrame } from "../assets/local-frame.js";
import { diffuseGlobalCandidateMask, diffuseToCandidateMask } from "./candidate-mask.mjs";
import { checkShapeMatch } from "./shape-match.mjs";
import { localFloodFillSync } from "../assets/local-flood-fill.js";
import { pickReferenceColor as pickLocalReferenceColor } from "./reference-color.mjs";
import { softenRgbaInPlace } from "./global-soften.mjs";
import { softenEdgeRgbaInPlace } from "./edge-soften.mjs";
import { sharpenRgbaInPlace } from "./sharpen.mjs";
import { despillRgbaInPlace } from "./despill.mjs";

const EXPORT_INTENTS = Object.freeze({ CLEAN: "clean", FREE: "free" });

function assertValidImageData(imageData) {
  if (!imageData?.data || typeof imageData.width !== "number" || typeof imageData.height !== "number") {
    throw new Error("[pixels] invalid imageData");
  }
  const width = imageData.width | 0;
  const height = imageData.height | 0;
  if (width <= 0 || height <= 0) {
    throw new Error(`[pixels] non-positive image dimensions: ${width}x${height}`);
  }
  const byteLength = width * height * 4;
  if (imageData.data.length !== byteLength) {
    throw new Error(`[pixels] imageData.data.length ${imageData.data.length} != ${byteLength}`);
  }
  return { width, height };
}
function callFindNearestColorInRadius_sync(imageData, seedColor, centerX, centerY, radius) {
  return findNearestColorInRadius(imageData, seedColor, centerX, centerY, radius);
}
async function restoreEdgeColors(imageData, targetColor, spillColor, tolerance, options) {
  return restoreLocalEdgeColors(imageData, targetColor, spillColor, tolerance, options);
}
async function cleanChromaKey(imageData, keyColor, fillColor, cleanStrength, edgeSoftness, options) {
  return cleanLocalChromaKey(imageData, keyColor, fillColor, cleanStrength, edgeSoftness, options);
}
function runIsWithinConnectivityTolerance(mask, distField, width, height) {
  return masksWithinConnectivityTolerance(mask, distField, width, height);
}
function runLocalFrameAndChamfer(mask, width, height) {
  return computeMaskDistance(mask, width, height);
}
function runComputeLocalFrame(mask, width, height, localFrame = null) {
  return computeLocalFrame(mask, width, height, localFrame);
}
function runDiffuseToCandidateMask(pixelData, seedX, seedY, newSeedColor, radius, width, height, areaLimit) {
  return diffuseToCandidateMask(pixelData, seedX, seedY, newSeedColor, radius, width, height, areaLimit);
}
function runDiffuseGlobalCandidateMask(pixelData, newSeedColor, radius, width, height) {
  return diffuseGlobalCandidateMask(pixelData, newSeedColor, radius, width, height);
}
function runCheckShapeMatch(mask, shapeStats, width, height) {
  return checkShapeMatch(mask, shapeStats, width, height);
}
async function callFloodFillDespill(imageData, x, y, tolerance, color, width, height, options) {
  return callFloodFillDespill_sync(imageData, x, y, tolerance, color, width, height, options);
}
function callFloodFillDespill_sync(imageData, x, y, tolerance, color, width, height, options) {
  assertValidImageData(imageData);
  return localFloodFillSync(imageData, x, y, tolerance, color, width, height, options);
}
function softenImageData(imageData, radius) {
  const { width, height } = assertValidImageData(imageData);
  softenRgbaInPlace({ data: imageData.data, width, height, radius: radius | 0 });
}
function softenEdgeImageData(imageData, radius) {
  const { width, height } = assertValidImageData(imageData);
  softenEdgeRgbaInPlace({ data: imageData.data, width, height, radius: radius | 0 });
}
function sharpenImageData(imageData, amount, radius, threshold, mask) {
  const { width, height } = assertValidImageData(imageData);
  sharpenRgbaInPlace({
    data: imageData.data,
    width,
    height,
    amount: +amount,
    radius: radius | 0,
    threshold: threshold | 0,
    mask,
  });
}
function despillImageData(imageData, options) {
  assertValidImageData(imageData);
  const [red, green, blue] = options.refColor;
  despillRgbaInPlace({
    data: imageData.data,
    refColor: [red & 255, green & 255, blue & 255],
    strength: +options.strength,
  });
}
function pickReferenceColor(imageData, x, y) {
  return pickLocalReferenceColor(imageData, x, y);
}
function detectLoopCandidates(similarityMatrix, totalFrames, detectOptions = {}) {
  return detectLocalLoopCandidates(similarityMatrix, totalFrames, detectOptions);
}
export {
  EXPORT_INTENTS,
  callFloodFillDespill_sync,
  callFloodFillDespill,
  softenImageData,
  softenEdgeImageData,
  sharpenImageData,
  despillImageData,
  pickReferenceColor,
  callFindNearestColorInRadius_sync,
  cleanChromaKey,
  restoreEdgeColors,
  runComputeLocalFrame,
  runLocalFrameAndChamfer,
  runIsWithinConnectivityTolerance,
  runCheckShapeMatch,
  runDiffuseToCandidateMask,
  runDiffuseGlobalCandidateMask,
  detectLoopCandidates,
};
