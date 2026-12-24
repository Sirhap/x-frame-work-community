import { computeLocalFrame as computeMaskFrame } from "../rebuild/src/shared/reference-tracking.js";

/**
 * Compute the center, axes, and projected spans of the mask's foreground pixels.
 * @param {Uint8Array | Uint8ClampedArray} mask
 * @param {number} width
 * @param {number} height
 * @param {{ux: number, uy: number} | null} [previousFrame]
 * @returns {ReturnType<typeof computeMaskFrame>}
 */
export function computeLocalFrame(mask, width, height, previousFrame = null) {
  const maskWidth = width | 0;
  const maskHeight = height | 0;
  const pixelCount = maskWidth * maskHeight;
  if (maskWidth <= 0 || maskHeight <= 0 || mask?.length !== pixelCount) return null;

  let maskBytes = mask;
  if (!(mask instanceof Uint8Array || mask instanceof Uint8ClampedArray)) {
    maskBytes = new Uint8Array(pixelCount);
    maskBytes.set(mask);
  }
  const prior =
    Number.isFinite(previousFrame?.ux) && Number.isFinite(previousFrame?.uy) ? previousFrame : null;
  return computeMaskFrame(maskBytes, maskWidth, maskHeight, prior);
}
