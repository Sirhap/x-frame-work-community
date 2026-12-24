import { blurPremultiplied, premultiplyRgba, writeStraightRgba } from "./global-soften.mjs";

const roundFloat = Math.fround;

/**
 * Sharpen an RGBA image in place with a Gaussian unsharp mask.
 * @param {{data: Uint8ClampedArray, width: number, height: number, amount: number,
 *   radius: number, threshold: number, mask?: Uint8Array}} options Mask values of 255 select pixels.
 */
export function sharpenRgbaInPlace({ data, width, height, amount, radius, threshold, mask }) {
  if (mask && mask.length !== width * height) {
    throw new RangeError(`sharpenImageData mask size mismatch: ${mask.length} vs ${width * height}`);
  }
  if (amount === 0) return;
  if (!Number.isInteger(radius) || radius < 1 || radius > 50) {
    throw new RangeError("Sharpen radius must be an integer from 1 to 50");
  }

  const original = premultiplyRgba(data);
  const blurred = new Float32Array(original.length);
  blurPremultiplied({ source: original, target: blurred, width, height, radius });
  const gain = roundFloat(amount / 50);
  const minimumDifference = roundFloat(threshold * 5);

  for (let pixel = 0; pixel < width * height; pixel++) {
    const offset = pixel * 4;
    const red = roundFloat(original[offset] - blurred[offset]);
    const green = roundFloat(original[offset + 1] - blurred[offset + 1]);
    const blue = roundFloat(original[offset + 2] - blurred[offset + 2]);
    const alpha = roundFloat(original[offset + 3] - blurred[offset + 3]);
    const difference = roundFloat(
      roundFloat(roundFloat(Math.abs(red) + Math.abs(green)) + Math.abs(blue)) + Math.abs(alpha),
    );
    if ((mask && mask[pixel] !== 255) || difference < minimumDifference) {
      for (let channel = 0; channel < 4; channel++) blurred[offset + channel] = original[offset + channel];
      continue;
    }
    blurred[offset] = original[offset] + roundFloat(red * gain);
    blurred[offset + 1] = original[offset + 1] + roundFloat(green * gain);
    blurred[offset + 2] = original[offset + 2] + roundFloat(blue * gain);
    blurred[offset + 3] = original[offset + 3] + roundFloat(alpha * gain);
  }
  writeStraightRgba({ data, premultiplied: blurred });
}
