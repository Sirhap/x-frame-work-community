import {
  assertSoftenRadius,
  blurPremultiplied,
  gaussianPass,
  gaussianWeights,
  premultiplyRgba,
  writeStraightRgba,
} from "./global-soften.mjs";

const edgeThreshold = 32;
const unvisited = 65535;
const straightCost = 4;
const diagonalCost = 3;
const roundFloat = Math.fround;

function alphaEdgeDistances({ data, width, height }) {
  const distances = new Uint16Array(width * height);
  function alphaAt(x, y) {
    return data[(y * width + x) * 4 + 3];
  }
  for (let y = 0; y < height; y++) {
    const above = Math.max(0, y - 1);
    const below = Math.min(height - 1, y + 1);
    for (let x = 0; x < width; x++) {
      const left = Math.max(0, x - 1);
      const right = Math.min(width - 1, x + 1);
      const topLeft = alphaAt(left, above);
      const topRight = alphaAt(right, above);
      const bottomLeft = alphaAt(left, below);
      const bottomRight = alphaAt(right, below);
      const horizontal =
        topRight + 2 * alphaAt(right, y) + bottomRight - topLeft - 2 * alphaAt(left, y) - bottomLeft;
      const vertical =
        bottomLeft + 2 * alphaAt(x, below) + bottomRight - topLeft - 2 * alphaAt(x, above) - topRight;
      const isEdge = Math.abs(horizontal) + Math.abs(vertical) >= edgeThreshold;
      distances[y * width + x] = isEdge ? 0 : unvisited;
    }
  }
  return distances;
}

function propagateDistances({ distances, width, height, direction }) {
  const startY = direction === 1 ? 0 : height - 1;
  const startX = direction === 1 ? 0 : width - 1;
  // The original distance field compares unsigned 16-bit sums, including the sentinel.
  const addCost = (distance, cost) => (distance + cost) & unvisited;
  for (let row = 0; row < height; row++) {
    const y = startY + direction * row;
    const previousRow = (y - direction) * width;
    for (let column = 0; column < width; column++) {
      const x = startX + direction * column;
      const index = y * width + x;
      let distance = distances[index];
      if (row > 0) {
        const previous = previousRow + x;
        distance = Math.min(distance, addCost(distances[previous], straightCost));
        if (x > 0) distance = Math.min(distance, addCost(distances[previous - 1], diagonalCost));
        if (x + 1 < width) {
          distance = Math.min(distance, addCost(distances[previous + 1], diagonalCost));
        }
      }
      if (column > 0) {
        distance = Math.min(distance, addCost(distances[index - direction], straightCost));
      }
      distances[index] = distance;
    }
  }
}

function featherEdgeMask({ distances, width, height, radius }) {
  const mask = Uint8Array.from(distances, (distance) => Number(distance <= radius * straightCost));
  const intermediate = new Float32Array(mask.length);
  const feather = new Float32Array(mask.length);
  const sigma = Math.max(1, 0.3 * radius);
  const weights = gaussianWeights({ radius: Math.ceil(3 * sigma), sigma });
  gaussianPass({
    source: mask,
    target: intermediate,
    width,
    height,
    weights,
    horizontal: true,
    channels: 1,
  });
  gaussianPass({
    source: intermediate,
    target: feather,
    width,
    height,
    weights,
    horizontal: false,
    channels: 1,
  });
  return feather;
}

/** Apply alpha-edge Gaussian softening to a validated RGBA buffer in place. */
export function softenEdgeRgbaInPlace({ data, width, height, radius }) {
  assertSoftenRadius(radius);
  const original = premultiplyRgba(data);
  const blurred = new Float32Array(original.length);
  blurPremultiplied({ source: original, target: blurred, width, height, radius });
  const distances = alphaEdgeDistances({ data, width, height });
  propagateDistances({ distances, width, height, direction: 1 });
  propagateDistances({ distances, width, height, direction: -1 });
  const feather = featherEdgeMask({ distances, width, height, radius });
  for (let index = 0; index < feather.length; index++) {
    const weightByte = Math.trunc(roundFloat(Math.min(255, roundFloat(feather[index] * 255)) + 0.5));
    const weight = roundFloat(weightByte / 255);
    for (let channel = 0; channel < 4; channel++) {
      const offset = index * 4 + channel;
      const delta = roundFloat(blurred[offset] - original[offset]);
      blurred[offset] = original[offset] + roundFloat(weight * delta);
    }
  }
  writeStraightRgba({ data, premultiplied: blurred });
}
