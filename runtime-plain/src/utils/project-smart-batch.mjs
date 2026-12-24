import { computeLocalFrame } from "../../../runtime/assets/local-frame.js";
import { diffuseToCandidateMask } from "../../../runtime/runtime/candidate-mask.mjs";
import { findNearestColorInRadius } from "../../../runtime/runtime/nearest-color.mjs";
import { checkShapeMatch } from "../../../runtime/runtime/shape-match.mjs";

const parametricTypes = new Set([
  "soften",
  "edgeSoften",
  "despill",
  "invert",
  "brightnessContrast",
  "hueSaturation",
  "levels",
  "curves",
  "sharpen",
  "transform",
  "lighting",
  "castShadow",
]);

/** Operations whose reference colors are re-picked at their saved sample points on each target frame. */
const sampleBasedTypes = new Set(["chromaKeyClean", "blackEdgeRecovery", "edgeColorRestore"]);
/** The original smart mode accepts a re-picked reference color within 2.5 × this distance. */
const SAMPLE_COLOR_DISTANCE = 15;

/** Parameter-only adjustments run even when non-trackable strokes are skipped. */
export function countUntrackedEdits(journal, anchors) {
  return journal.filter((operation, index) => {
    const { sample, wand } = anchors[index];
    return !sample && !wand && !parametricTypes.has(operation.type);
  }).length;
}

function hasAnchor(operation) {
  return (
    operation?.type === "floodFill" &&
    Number.isFinite(operation.nx) &&
    Number.isFinite(operation.ny) &&
    Number.isFinite(operation.tolerance) &&
    operation.noSmartFollow !== true &&
    operation.mask == null &&
    operation.maskId == null &&
    operation.maskRecipe == null
  );
}

/** Whether this operation can track from its saved position and source RGBA without a selection recipe. */
export function isSmartBatchOperation(operation) {
  if (sampleBasedTypes.has(operation?.type)) {
    return operation.noSmartFollow !== true && Array.isArray(operation.samples) && operation.samples.length > 0;
  }
  return hasAnchor(operation) && Array.isArray(operation.seedColor) && operation.seedColor.length >= 3;
}

/** Whether the tracker re-picks this operation's reference colors instead of moving an anchor. */
export function isSampleBasedSmartOperation(operation) {
  return sampleBasedTypes.has(operation?.type) && isSmartBatchOperation(operation);
}

/** Measure the whole captured region, including all disconnected parts of a global wand. */
export function measureRegion(mask, width, height) {
  const frame = computeLocalFrame(mask, width, height);
  let area = 0;
  let perimeter = 0;
  for (let index = 0; index < mask.length; index++) {
    if (mask[index] === 0) continue;
    area++;
    const x = index % width;
    perimeter += Number(x === 0 || !mask[index - 1]) + Number(x === width - 1 || !mask[index + 1]);
    perimeter += Number(!mask[index - width]) + Number(!mask[index + width]);
  }
  return {
    area,
    pcaMajor: frame?.majorLen ?? 0,
    pcaMinor: frame?.minorLen ?? 0,
    compactness: area >= 3 ? perimeter ** 2 / (4 * Math.PI * area) : null,
    schemaVersion: 2,
  };
}

/**
 * Capture a sampled edit's unmodified source pixel and flood region.
 * @param {object} operation Replay operation in normalized frame coordinates.
 * @param {ImageData} imageData Active layer pixels immediately before the edit.
 * @returns {object} Archive operation with the available anchor metadata.
 */
export function describeSmartBatchAnchor(operation, imageData) {
  if (!hasAnchor(operation)) return operation;
  const { data, width, height } = imageData;
  const x = Math.round(operation.nx * width);
  const y = Math.round(operation.ny * height);
  if (x < 0 || x >= width || y < 0 || y >= height) return operation;
  const offset = (y * width + x) * 4;
  const seedColor = [...data.subarray(offset, offset + 4)];
  if (operation.type !== "floodFill") return { ...operation, seedColor };
  const region = diffuseToCandidateMask(data, x, y, seedColor, operation.tolerance, width, height);
  return { ...operation, seedColor, ...(region && { seedStats: measureRegion(region, width, height) }) };
}

function colorDistanceSquared(pixels, offset, seedColor) {
  const [r, g, b, a = 255] = seedColor;
  const alphaDelta = a < 255 ? pixels[offset + 3] - a : 0;
  return (
    (pixels[offset] - r) ** 2 +
    (pixels[offset + 1] - g) ** 2 +
    (pixels[offset + 2] - b) ** 2 +
    alphaDelta ** 2
  );
}

function distanceSquared(a, b) {
  return (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
}

function compareCandidates(a, b) {
  return a.colorDistance - b.colorDistance || a.centerDistance - b.centerDistance;
}

/** Pick up to eight color candidates, suppressing duplicate nearby positions while scanning. */
function floodCandidates({ data, width, height }, seedColor, center, radius, separation) {
  const x0 = Math.round(center.x);
  const y0 = Math.round(center.y);
  const kept = [];
  for (let y = Math.max(0, y0 - radius); y <= Math.min(height - 1, y0 + radius); y++) {
    for (let x = Math.max(0, x0 - radius); x <= Math.min(width - 1, x0 + radius); x++) {
      const centerDistance = (x - x0) ** 2 + (y - y0) ** 2;
      if (centerDistance > radius ** 2) continue;
      const offset = (y * width + x) * 4;
      const colorDistance = colorDistanceSquared(data, offset, seedColor);
      const candidate = { x, y, offset, centerDistance, colorDistance };
      if (kept.length === 8 && compareCandidates(candidate, kept.at(-1)) >= 0) continue;
      const neighbor = kept.findIndex((previous) => distanceSquared(previous, candidate) < separation ** 2);
      if (neighbor >= 0) {
        if (compareCandidates(candidate, kept[neighbor]) >= 0) continue;
        kept.splice(neighbor, 1);
      }
      const insert = kept.findIndex((previous) => compareCandidates(candidate, previous) < 0);
      kept.splice(insert < 0 ? kept.length : insert, 0, candidate);
      if (kept.length > 8) kept.pop();
    }
  }
  return kept;
}

function predictAnchor(state, frameGap) {
  const { point, deltas } = state;
  if (!deltas.length) return point;
  return deltas.reduce(
    (prediction, { x, y }) => ({
      x: prediction.x + (x * frameGap) / deltas.length,
      y: prediction.y + (y * frameGap) / deltas.length,
    }),
    point,
  );
}

function median(values) {
  const ordered = values.sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
}

function passesMotion(candidate, source, state, radius, major, frameGap) {
  if (distanceSquared(candidate, source) > Math.max(60, 8 * major) ** 2) return false;
  if (!state.point) return true;

  const hasRecentMotion = major > 0 && state.deltas.length >= 2 && frameGap < 4;
  const positionLimit = hasRecentMotion
    ? Math.max(200, 3 * major * Math.min(frameGap, 3))
    : major > 0 && major < 50
      ? Math.max(60, 4 * major)
      : 200;
  if (distanceSquared(candidate, state.point) > Math.min(radius, positionLimit) ** 2) return false;
  if (!hasRecentMotion) return true;

  const predicted = {
    x: state.point.x + median(state.deltas.map(({ x }) => x)),
    y: state.point.y + median(state.deltas.map(({ y }) => y)),
  };
  return distanceSquared(candidate, predicted) <= (2 * major) ** 2;
}

function floodMatch(image, operation, state, source, radius, frameIndex) {
  const { seedColor, seedStats, tolerance } = operation;
  const { width, height, data } = image;
  const frameGap = state.point ? Math.max(1, Math.abs(frameIndex - state.frameIndex)) : 1;
  const center = state.point ? predictAnchor(state, frameGap) : source;
  const major = Number.isFinite(seedStats?.pcaMajor) ? Math.max(0, seedStats.pcaMajor) : 0;
  const strict = state.skips >= 8;
  const ratioLimit = strict ? 1.2 : 1.3;
  const maxArea = seedStats?.area > 0 ? seedStats.area * ratioLimit * 5 : 0;
  const maxDistance = tolerance > 0 ? Math.min(120, tolerance * 5.1) : 120;
  const options = [];

  for (const candidate of floodCandidates(image, seedColor, center, radius, Math.max(30, 0.8 * major))) {
    const distance = Math.sqrt(candidate.colorDistance);
    if (distance > maxDistance) continue;
    const color = [...data.subarray(candidate.offset, candidate.offset + 4)];
    const expansionTolerance = Math.max(tolerance, Math.ceil(1.5 * distance));
    const mask = diffuseToCandidateMask(
      data,
      candidate.x,
      candidate.y,
      color,
      expansionTolerance,
      width,
      height,
      maxArea,
    );
    if (!mask) continue;
    const reference =
      seedStats && seedStats.schemaVersion !== 2
        ? { ...seedStats, compactness: measureRegion(mask, width, height).compactness }
        : seedStats;
    const shape = checkShapeMatch(mask, reference, width, height);
    if (!shape.passed) continue;
    if (strict && shape.ratioA != null && (shape.ratioA < 1 / ratioLimit || shape.ratioA > ratioLimit))
      continue;
    if (shape.ratioC != null && shape.ratioC > ratioLimit) continue;
    if (!passesMotion(candidate, source, state, radius, major, frameGap)) continue;
    const score = Math.abs((shape.ratioA ?? 1) - 1) + Math.abs((shape.ratioC ?? 1) - 1);
    options.push({ ...candidate, tolerance: expansionTolerance, score });
  }

  if (!options.length) return null;
  const bestScore = Math.min(...options.map(({ score }) => score));
  const scoreSlack = strict ? 0.08 : 0.15;
  const similar = options.filter(({ score }) => score <= bestScore + scoreSlack);
  return similar.reduce((best, candidate) =>
    distanceSquared(candidate, center) < distanceSquared(best, center) ? candidate : best,
  );
}

/** Re-pick one reference color at a normalized sample point, or null when nothing close enough remains. */
function pickSampleColor(imageData, sample, seedColor) {
  if (!Number.isFinite(sample?.nx) || !Number.isFinite(sample?.ny)) return null;
  if (!Array.isArray(seedColor) || seedColor.length < 3) return null;
  const { width, height } = imageData;
  if (!(width > 0) || !(height > 0)) return null;
  const radius = Math.min(800, Math.round(0.35 * Math.min(width, height)));
  const match = findNearestColorInRadius(
    imageData,
    [seedColor[0], seedColor[1], seedColor[2]],
    sample.nx * width,
    sample.ny * height,
    radius,
  );
  if (!match || match.dist > 2.5 * SAMPLE_COLOR_DISTANCE) return null;
  return [match.newSeedColor[0], match.newSeedColor[1], match.newSeedColor[2]];
}

/** 取样点带 role 时按角色取，缺省回落到记录顺序。 */
function sampleAt(samples, role, index) {
  return samples.find((sample) => sample?.role === role) ?? samples[index];
}

/** Re-pick the reference colors a sampled operation keys on, or null when a sample no longer matches. */
function trackSampleColors(operation, imageData) {
  const { samples } = operation;
  if (operation.type === "chromaKeyClean") {
    const keyColor = pickSampleColor(imageData, samples[0], operation.keyColor);
    return keyColor ? { ...operation, keyColor } : null;
  }
  if (samples.length < 2) return null;
  const targetColor = pickSampleColor(imageData, sampleAt(samples, "F", 0), operation.targetColor);
  const spillColor = pickSampleColor(imageData, sampleAt(samples, "B", 1), operation.spillColor);
  return targetColor && spillColor ? { ...operation, targetColor, spillColor } : null;
}

/**
 * Create one tracker for a batch. Each direction keeps its own flood-fill history
 * and must be visited from the adjacent target frame outward.
 * @param {{applyBlindUnsmart?: boolean}} options
 * @returns {(operation: object, target: {imageData: ImageData, direction: -1|1, frameIndex: number, recordMiss?: boolean}) => object|null}
 * The returned operation can be persisted for ordinary replay. Null skips that target operation.
 */
export function createSmartBatchTracker({ applyBlindUnsmart = false } = {}) {
  const histories = { "-1": new Map(), 1: new Map() };
  return (operation, { imageData, direction, frameIndex, recordMiss = true }) => {
    if (!isSmartBatchOperation(operation)) {
      return applyBlindUnsmart || parametricTypes.has(operation?.type) ? operation : null;
    }
    if (sampleBasedTypes.has(operation.type)) return trackSampleColors(operation, imageData);
    const { width, height } = imageData;
    const source = { x: operation.nx * width, y: operation.ny * height };
    const radius = Math.min(800, Math.round(0.35 * Math.min(width, height)));

    const history = histories[direction < 0 ? "-1" : "1"];
    const key = operation.seq ?? operation;
    const state = history.get(key) ?? { point: null, skips: 0, deltas: [] };
    const match = floodMatch(imageData, operation, state, source, radius, frameIndex);
    if (!match) {
      // The initial and live wand probes represent a single frame in the motion history.
      if (recordMiss) history.set(key, { ...state, skips: state.skips + 1 });
      return null;
    }
    const point = { x: match.x, y: match.y };
    const deltas = state.point
      ? [...state.deltas, { x: point.x - state.point.x, y: point.y - state.point.y }].slice(-3)
      : [];
    history.set(key, { point, frameIndex, skips: 0, deltas });
    return { ...operation, nx: point.x / width, ny: point.y / height, tolerance: match.tolerance };
  };
}
