import { diffuseGlobalCandidateMask } from "../../../runtime/runtime/candidate-mask.mjs";
import { findNearestColorInRadius } from "../../../runtime/runtime/nearest-color.mjs";
import { checkShapeMatch } from "../../../runtime/runtime/shape-match.mjs";
import { measureRegion } from "../utils/project-smart-batch.mjs";
import { computeLocalFrame } from "../../../runtime/assets/local-frame.js";
import {
  computeMaskDistance,
  masksWithinConnectivityTolerance,
} from "../../../runtime/runtime/mask-distance.mjs";
import { createSelection } from "./selection.mjs";

function touchesWand(mask, wandMask, width, height, inverted) {
  const reference = inverted ? wandMask.map((value) => (value ? 0 : 1)) : wandMask;
  return masksWithinConnectivityTolerance(mask, computeMaskDistance(reference, width, height), width, height);
}

/** Keep geometry in its source canvas coordinates until the target's wand region has been found. */
export function appendSelectionStep(recipe, mask, modifier, anchor, width, height) {
  const steps = modifier === "replace" ? [] : recipe;
  if (anchor) {
    const seedStats = measureRegion(mask, width, height);
    return [...steps, { modifier, anchor: { ...anchor, seedStats }, mask }];
  }
  const wand = createSelection(width, height);
  for (const step of steps) {
    if (step.anchor && (step.modifier === "add" || step.modifier === "replace")) {
      wand.combine(step.mask, step.modifier);
    }
  }
  if (wand.isEmpty()) return steps;
  const wandMask = wand.getMask();
  const inverted = steps.some((step) => step.invert);
  if (!touchesWand(mask, wandMask, width, height, inverted)) return steps;
  const sourceFrame = computeLocalFrame(wandMask, width, height);
  return sourceFrame ? [...steps, { modifier, mask, sourceFrame, width, height }] : steps;
}

function projectSelectionMask(step, target, width, height) {
  const { sourceFrame, mask } = step;
  const projected = new Uint8Array(width * height);
  for (let index = 0; index < mask.length; index++) {
    if (!mask[index]) continue;
    const dx = (index % step.width) - sourceFrame.cx;
    const dy = Math.floor(index / step.width) - sourceFrame.cy;
    const major = ((dx * sourceFrame.ux + dy * sourceFrame.uy) / sourceFrame.majorLen) * target.majorLen;
    const minor = ((dx * sourceFrame.vx + dy * sourceFrame.vy) / sourceFrame.minorLen) * target.minorLen;
    const x = Math.round(target.cx + major * target.ux + minor * target.vx);
    const y = Math.round(target.cy + major * target.uy + minor * target.vy);
    if (x >= 0 && x < width && y >= 0 && y < height) projected[y * width + x] = 1;
  }
  return projected;
}

/** The global wand samples every matching island and checks their combined shape. */
function replayGlobalWand(anchor, imageData) {
  const { width, height, data } = imageData;
  const radius = Math.min(800, Math.round(0.35 * Math.min(width, height)));
  const match = findNearestColorInRadius(
    imageData,
    anchor.seedColor,
    anchor.nx * width,
    anchor.ny * height,
    radius,
  );
  if (!match || match.dist > 120) return null;
  const tolerance = Math.max(anchor.tolerance, Math.ceil(1.5 * match.dist));
  const mask = diffuseGlobalCandidateMask(data, match.newSeedColor, tolerance, width, height);
  if (!mask || !checkShapeMatch(mask, anchor.seedStats, width, height).passed) return null;
  return mask;
}

/** Each wand step prefers the saved layer. Later edits may create colors found only in live pixels. */
function replayWand(step, trackingFrame, track) {
  const { initialSnapshot, imageData, direction, frameIndex } = trackingFrame;
  const candidates =
    initialSnapshot && initialSnapshot !== imageData ? [initialSnapshot, imageData] : [imageData];
  for (const pixels of candidates) {
    if (step.anchor.contiguous === false) {
      const mask = replayGlobalWand(step.anchor, pixels);
      if (mask) return mask;
      continue;
    }
    const match = track(
      { ...step.anchor, seq: step },
      {
        imageData: pixels,
        direction,
        frameIndex,
        recordMiss: pixels === imageData,
      },
    );
    if (!match) continue;
    const { width, height } = pixels;
    const wand = createSelection(width, height);
    wand.magicWandPixels(pixels, match.nx * width, match.ny * height, match.tolerance);
    return wand.getMask();
  }
  return null;
}

/** Rebuild the source selection in the target layer's coordinates before applying its edit. */
export function replaySelectionRecipe(steps, trackingFrame, track) {
  const { imageData } = trackingFrame;
  const { width, height } = imageData;
  const selection = createSelection(width, height);
  const accumulatedWand = createSelection(width, height);
  const inverted = steps.some((step) => step.invert);
  for (const step of steps) {
    if (step.invert) {
      selection.invert();
      continue;
    }
    if (step.anchor) {
      const wandMask = replayWand(step, trackingFrame, track);
      if (!wandMask) return null;
      selection.combine(wandMask, step.modifier);
      if (step.modifier === "add" || step.modifier === "replace")
        accumulatedWand.combine(wandMask, step.modifier);
    } else {
      const wandMask = accumulatedWand.getMask();
      const targetFrame = computeLocalFrame(wandMask, width, height, step.sourceFrame);
      if (!targetFrame || !(step.sourceFrame.majorLen > 0 && step.sourceFrame.minorLen > 0)) return null;
      const mask = projectSelectionMask(step, targetFrame, width, height);
      if (touchesWand(mask, wandMask, width, height, inverted)) selection.combine(mask, step.modifier);
    }
  }
  return selection.isEmpty() ? null : selection.getMask().map((value) => (value ? 255 : 0));
}
