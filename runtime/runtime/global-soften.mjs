const roundFloat = Math.fround;

export function gaussianWeights({ radius, sigma = radius / 3 }) {
  const denominator = sigma * (sigma + sigma);
  const weights = new Float32Array(2 * radius + 1);
  let sum = 0;
  for (let offset = -radius; offset <= radius; offset++) {
    const weight = Math.exp(-(offset * offset) / denominator);
    weights[offset + radius] = weight;
    sum += weight;
  }
  for (let index = 0; index < weights.length; index++) {
    weights[index] /= sum;
  }
  return weights;
}

export function gaussianPass({ source, target, width, height, weights, horizontal, channels }) {
  const radius = (weights.length - 1) / 2;
  const axisLength = horizontal ? width : height;
  const pixelStride = horizontal ? channels : width * channels;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const axisPosition = horizontal ? x : y;
      const center = (y * width + x) * channels;
      // Clamp both ends so a kernel wider than the image never samples a different row.
      let first = 0;
      let second = 0;
      let third = 0;
      let fourth = 0;
      for (let index = 0; index < weights.length; index++) {
        const position = Math.max(0, Math.min(axisLength - 1, axisPosition + index - radius));
        const neighbor = center + (position - axisPosition) * pixelStride;
        const weight = weights[index];
        first = roundFloat(first + roundFloat(source[neighbor] * weight));
        if (channels === 4) {
          second = roundFloat(second + roundFloat(source[neighbor + 1] * weight));
          third = roundFloat(third + roundFloat(source[neighbor + 2] * weight));
          fourth = roundFloat(fourth + roundFloat(source[neighbor + 3] * weight));
        }
      }
      target[center] = first;
      if (channels === 4) {
        target[center + 1] = second;
        target[center + 2] = third;
        target[center + 3] = fourth;
      }
    }
  }
}

export function assertSoftenRadius(radius) {
  if (!Number.isInteger(radius) || radius < 1 || radius > 50) {
    throw new RangeError("Global soften radius must be an integer from 1 to 50");
  }
}

export function premultiplyRgba(data) {
  const premultiplied = new Float32Array(data.length);
  // Premultiply before blurring so RGB from transparent pixels cannot bleed into the image.
  for (let offset = 0; offset < data.length; offset += 4) {
    const alpha = data[offset + 3];
    const opacity = roundFloat(alpha / 255);
    premultiplied[offset] = data[offset] * opacity;
    premultiplied[offset + 1] = data[offset + 1] * opacity;
    premultiplied[offset + 2] = data[offset + 2] * opacity;
    premultiplied[offset + 3] = alpha;
  }
  return premultiplied;
}

export function blurPremultiplied({ source, width, height, radius, target = source }) {
  const weights = gaussianWeights({ radius });
  const intermediate = new Float32Array(source.length);
  gaussianPass({ source, target: intermediate, width, height, weights, horizontal: true, channels: 4 });
  gaussianPass({
    source: intermediate,
    target,
    width,
    height,
    weights,
    horizontal: false,
    channels: 4,
  });
}

export function writeStraightRgba({ data, premultiplied }) {
  for (let offset = 0; offset < data.length; offset += 4) {
    const alpha = premultiplied[offset + 3];
    if (alpha < 1) {
      data.fill(0, offset, offset + 4);
      continue;
    }
    const opacity = roundFloat(alpha / 255);
    for (let channel = 0; channel < 3; channel++) {
      const color = roundFloat(premultiplied[offset + channel] / opacity);
      data[offset + channel] = Math.trunc(roundFloat(Math.min(255, color) + 0.5));
    }
    data[offset + 3] = Math.trunc(roundFloat(Math.min(255, alpha) + 0.5));
  }
}

/** Apply whole-frame Gaussian softening to a validated RGBA buffer in place. */
export function softenRgbaInPlace({ data, width, height, radius }) {
  assertSoftenRadius(radius);
  const premultiplied = premultiplyRgba(data);
  blurPremultiplied({ source: premultiplied, width, height, radius });
  writeStraightRgba({ data, premultiplied });
}
