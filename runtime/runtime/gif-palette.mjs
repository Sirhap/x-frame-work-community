import { quantize } from "./vendor/gifenc.mjs";

function refinePalette(palette, samples, options) {
  const opts = options || {},
    minSamples = null != opts.minSamples ? opts.minSamples : 4,
    maxDelta = null != opts.maxDelta ? opts.maxDelta : 8,
    onDebug = opts.onDebug;
  if (!Array.isArray(palette) || 0 === palette.length) return palette;
  const paletteLen = palette.length;
  if (!samples || 0 === samples.length || samples.length % 4 != 0)
    return palette.map((entry) => [entry[0], entry[1], entry[2]]);
  const rgbSums = new Float64Array(3 * paletteLen),
    sampleCounts = new Uint32Array(paletteLen),
    paletteR = new Int32Array(paletteLen),
    paletteG = new Int32Array(paletteLen),
    paletteB = new Int32Array(paletteLen);
  for (let paletteIndex = 0; paletteIndex < paletteLen; paletteIndex++) {
    const entry = palette[paletteIndex];
    ((paletteR[paletteIndex] = 0 | entry[0]),
      (paletteG[paletteIndex] = 0 | entry[1]),
      (paletteB[paletteIndex] = 0 | entry[2]));
  }
  const sampleCount = samples.length >>> 2;
  for (let sampleIndex = 0; sampleIndex < sampleCount; sampleIndex++) {
    const sampleOffset = sampleIndex << 2,
      r = samples[sampleOffset],
      g = samples[sampleOffset + 1],
      b = samples[sampleOffset + 2];
    let bestIndex = 0,
      bestDist = 1 / 0;
    for (let paletteIndex = 0; paletteIndex < paletteLen; paletteIndex++) {
      const dR = r - paletteR[paletteIndex],
        dG = g - paletteG[paletteIndex],
        dB = b - paletteB[paletteIndex],
        dist = dR * dR + dG * dG + dB * dB;
      if (dist < bestDist && ((bestDist = dist), (bestIndex = paletteIndex), 0 === dist)) break;
    }
    const bestOffset = 3 * bestIndex;
    ((rgbSums[bestOffset] += r),
      (rgbSums[bestOffset + 1] += g),
      (rgbSums[bestOffset + 2] += b),
      sampleCounts[bestIndex]++);
  }
  const refinedPalette = new Array(paletteLen);
  let entriesRefined = 0,
    entriesSkipped = 0,
    deltaSum = 0,
    maxDeltaSeen = 0;
  for (let paletteIndex = 0; paletteIndex < paletteLen; paletteIndex++) {
    const baseR = paletteR[paletteIndex],
      baseG = paletteG[paletteIndex],
      baseB = paletteB[paletteIndex];
    if (sampleCounts[paletteIndex] < minSamples) {
      ((refinedPalette[paletteIndex] = [baseR, baseG, baseB]), entriesSkipped++);
      continue;
    }
    const entrySamples = sampleCounts[paletteIndex],
      paletteOffset = 3 * paletteIndex;
    let avgR = Math.round(rgbSums[paletteOffset] / entrySamples),
      avgG = Math.round(rgbSums[paletteOffset + 1] / entrySamples),
      avgB = Math.round(rgbSums[paletteOffset + 2] / entrySamples);
    const minR = baseR - maxDelta,
      maxR = baseR + maxDelta,
      minG = baseG - maxDelta,
      maxG = baseG + maxDelta,
      minB = baseB - maxDelta,
      maxB = baseB + maxDelta;
    if (
      (avgR < minR ? (avgR = minR) : avgR > maxR && (avgR = maxR),
      avgG < minG ? (avgG = minG) : avgG > maxG && (avgG = maxG),
      avgB < minB ? (avgB = minB) : avgB > maxB && (avgB = maxB),
      avgR < 0 ? (avgR = 0) : avgR > 255 && (avgR = 255),
      avgG < 0 ? (avgG = 0) : avgG > 255 && (avgG = 255),
      avgB < 0 ? (avgB = 0) : avgB > 255 && (avgB = 255),
      (refinedPalette[paletteIndex] = [avgR, avgG, avgB]),
      entriesRefined++,
      onDebug)
    ) {
      const deltaR = Math.abs(avgR - baseR),
        deltaG = Math.abs(avgG - baseG),
        deltaB = Math.abs(avgB - baseB);
      ((deltaSum += deltaR + deltaG + deltaB),
        deltaR > maxDeltaSeen && (maxDeltaSeen = deltaR),
        deltaG > maxDeltaSeen && (maxDeltaSeen = deltaG),
        deltaB > maxDeltaSeen && (maxDeltaSeen = deltaB));
    }
  }
  return (
    onDebug &&
      onDebug({
        avgDelta: deltaSum / (entriesRefined > 0 ? 3 * entriesRefined : 1),
        maxDelta: maxDeltaSeen,
        entriesRefined,
        entriesSkipped,
        paletteLen,
        sampleCount,
      }),
    refinedPalette
  );
}
const PALETTE_SAMPLING_CONFIG = Object.freeze({
  perFrameTargetSamples: 10000,
  perFrameMinSamples: 2000,
  totalBudgetBytes: 524288000,
});
function getPaletteSamplingConfig() {
  return PALETTE_SAMPLING_CONFIG;
}
function sampleFramePixels(frame, targetSamples) {
  const { data, width, height } = frame,
    pixelCount = width * height;
  if (0 === pixelCount || targetSamples <= 0) return new Uint8ClampedArray(0);
  const step = Math.max(1, Math.floor(Math.sqrt(pixelCount / targetSamples))),
    maxSamples = Math.ceil(width / step) * Math.ceil(height / step),
    out = new Uint8ClampedArray(4 * maxSamples);
  let outLen = 0;
  for (let y = 0; y < height; y += step)
    for (let x = 0; x < width; x += step) {
      const pixelOffset = 4 * (y * width + x);
      0 !== data[pixelOffset + 3] &&
        ((out[outLen] = data[pixelOffset]),
        (out[outLen + 1] = data[pixelOffset + 1]),
        (out[outLen + 2] = data[pixelOffset + 2]),
        (out[outLen + 3] = 255),
        (outLen += 4));
    }
  return outLen === out.length ? out : out.slice(0, outLen);
}
function samplePalettePixels(frames, config) {
  const frameCount = frames.length;
  if (0 === frameCount) return new Uint8ClampedArray(0);
  const budgetSamples = Math.floor(config.totalBudgetBytes / 4),
    perFrameBudget = Math.floor(budgetSamples / frameCount),
    perFrameSamples = Math.max(
      config.perFrameMinSamples,
      Math.min(perFrameBudget, config.perFrameTargetSamples),
    ),
    sampledFrames = new Array(frameCount);
  let totalLength = 0;
  for (let index = 0; index < frameCount; index++) {
    const sampled = sampleFramePixels(frames[index], perFrameSamples);
    ((sampledFrames[index] = sampled), (totalLength += sampled.length));
  }
  if (0 === totalLength) return new Uint8ClampedArray(0);
  const merged = new Uint8ClampedArray(totalLength);
  let offset = 0;
  for (let index = 0; index < frameCount; index++) {
    const sampled = sampledFrames[index];
    0 !== sampled.length && (merged.set(sampled, offset), (offset += sampled.length));
  }
  return merged;
}
function pickTransparentIndex(palette, indexes, transparentMask) {
  const paletteLen = palette.length;
  if (0 === paletteLen) return 0;
  const usageCounts = new Uint32Array(paletteLen),
    pixelCount = indexes.length;
  for (let index = 0; index < pixelCount; index++)
    0 === transparentMask[index] && usageCounts[indexes[index]]++;
  let bestIndex = 0,
    bestCount = 1 / 0;
  for (
    let index = 0;
    index < paletteLen &&
    !(
      usageCounts[index] < bestCount &&
      ((bestCount = usageCounts[index]), (bestIndex = index), 0 === bestCount)
    );
    index++
  );
  return bestIndex;
}
function nearestPaletteIndex(r, g, b, palette, skipIndex) {
  const paletteLen = palette.length;
  if (0 === paletteLen) return 0;
  if (1 === paletteLen && 0 === skipIndex) return 0;
  let bestIndex = 0,
    bestDist = 1 / 0;
  for (let index = 0; index < paletteLen; index++) {
    if (index === skipIndex) continue;
    const entry = palette[index],
      dR = entry[0] - r,
      dG = entry[1] - g,
      dB = entry[2] - b,
      dist = dR * dR + dG * dG + dB * dB;
    dist < bestDist && ((bestDist = dist), (bestIndex = index));
  }
  return bestIndex;
}
const SEGMENTATION_CONFIG = Object.freeze({
  HISTOGRAM_BINS: 16,
  SCENE_THRESHOLD: 0.35,
  MIN_SEGMENT_FRAMES: 5,
  MAX_SEGMENTS: 16,
});
function buildFrameHistogram(frame, bins) {
  const { data } = frame,
    histogram = new Float32Array(3 * bins),
    binScale = bins / 256;
  let pixelCount = 0;
  for (let pixelOffset = 0; pixelOffset < data.length; pixelOffset += 4) {
    if (0 === data[pixelOffset + 3]) continue;
    const binR = (data[pixelOffset] * binScale) | 0,
      binG = (data[pixelOffset + 1] * binScale) | 0,
      binB = (data[pixelOffset + 2] * binScale) | 0;
    ((histogram[binR < bins ? binR : bins - 1] += 1),
      (histogram[bins + (binG < bins ? binG : bins - 1)] += 1),
      (histogram[2 * bins + (binB < bins ? binB : bins - 1)] += 1),
      pixelCount++);
  }
  if (0 === pixelCount) return histogram;
  const invCount = 1 / pixelCount;
  for (let index = 0; index < histogram.length; index++) histogram[index] *= invCount;
  return histogram;
}
function histogramDistance(histA, histB) {
  let sum = 0;
  for (let index = 0; index < histA.length; index++) {
    const diff = histA[index] - histB[index];
    sum += diff < 0 ? -diff : diff;
  }
  return sum / 6;
}
function segmentFramesByScene(frames, config) {
  const frameCount = frames.length;
  if (0 === frameCount) return [];
  if (1 === frameCount) return [{ startIdx: 0, endIdx: 0 }];
  const {
      HISTOGRAM_BINS: histogramBins,
      SCENE_THRESHOLD: sceneThreshold,
      MIN_SEGMENT_FRAMES: minSegmentFrames,
      MAX_SEGMENTS: maxSegments,
    } = config,
    histograms = new Array(frameCount);
  for (let index = 0; index < frameCount; index++)
    histograms[index] = buildFrameHistogram(frames[index], histogramBins);
  const segments = [];
  let segmentStart = 0;
  for (let index = 1; index < frameCount; index++) {
    histogramDistance(histograms[index], histograms[index - 1]) > sceneThreshold &&
      (segments.push({ startIdx: segmentStart, endIdx: index - 1 }), (segmentStart = index));
  }
  segments.push({ startIdx: segmentStart, endIdx: frameCount - 1 });
  let mergedSegments = (function (initialSegments, frameHistograms, minFrames) {
    let changed = true,
      workingSegments = initialSegments;
    for (; changed;) {
      changed = false;
      for (let index = 0; index < workingSegments.length; index++) {
        const segment = workingSegments[index];
        if (segment.endIdx - segment.startIdx + 1 >= minFrames) continue;
        const hasPrev = index > 0,
          hasNext = index < workingSegments.length - 1;
        if (!hasPrev && !hasNext) return workingSegments;
        let mergePrev;
        if (hasPrev) {
          if (hasNext)
            mergePrev =
              histogramDistance(
                frameHistograms[segment.startIdx],
                frameHistograms[workingSegments[index - 1].endIdx],
              ) <=
              histogramDistance(
                frameHistograms[segment.endIdx],
                frameHistograms[workingSegments[index + 1].startIdx],
              );
          else mergePrev = true;
        } else mergePrev = false;
        ((workingSegments = mergeAdjacentSegments(workingSegments, index, mergePrev)), (changed = true));
        break;
      }
    }
    return workingSegments;
  })(segments, histograms, minSegmentFrames);
  for (; mergedSegments.length > maxSegments;)
    mergedSegments = mergeShortestSegmentPair(mergedSegments, histograms);
  return mergedSegments;
}
function mergeShortestSegmentPair(segments, histograms) {
  let bestIndex = 0,
    bestDist = 1 / 0;
  for (let index = 0; index < segments.length - 1; index++) {
    const dist = histogramDistance(
      histograms[segments[index].endIdx],
      histograms[segments[index + 1].startIdx],
    );
    dist < bestDist && ((bestDist = dist), (bestIndex = index));
  }
  return mergeAdjacentSegments(segments, bestIndex + 1, true);
}
function mergeAdjacentSegments(segments, index, mergeIntoPrev) {
  const next = segments.slice();
  return (
    mergeIntoPrev
      ? ((next[index - 1] = { startIdx: next[index - 1].startIdx, endIdx: next[index].endIdx }),
        next.splice(index, 1))
      : ((next[index + 1] = { startIdx: next[index].startIdx, endIdx: next[index + 1].endIdx }),
        next.splice(index, 1)),
    next
  );
}
function throwIfAborted(signal) {
  if (null != signal && signal.aborted) throw new DOMException("aborted", "AbortError");
}
class PaletteProviderBase {
  async prepare(frames, options) {
    throw new Error("[gif-quality] abstract method: prepare");
  }
  getPaletteForFrame(frameIndex) {
    throw new Error("[gif-quality] abstract method: getPaletteForFrame");
  }
  dispose() {
    throw new Error("[gif-quality] abstract method: dispose");
  }
}
class PerFramePaletteProvider extends PaletteProviderBase {
  constructor() {
    (super(), (this._palettes = null));
  }
  async prepare(frames, options) {
    const { onProgress, abortSignal } = options || {},
      maxColors =
        options && "number" == typeof options.maxColors && options.maxColors > 0 ? options.maxColors : 256,
      frameCount = frames.length;
    this._palettes = new Array(frameCount);
    for (let index = 0; index < frameCount; index++)
      (index % 16 == 0 && throwIfAborted(abortSignal),
        (this._palettes[index] = quantize(frames[index].data, maxColors, { format: "rgb565" })),
        onProgress && onProgress(index + 1, frameCount, "analyzing"),
        index % 16 == 15 && (await new Promise((resolve) => setTimeout(resolve, 0))));
  }
  getPaletteForFrame(frameIndex) {
    return this._palettes[frameIndex];
  }
  dispose() {
    this._palettes = null;
  }
}
class GlobalPaletteProvider extends PaletteProviderBase {
  constructor() {
    (super(), (this._palette = null));
  }
  async prepare(frames, options) {
    const { onProgress, abortSignal } = options || {},
      maxColors =
        options && "number" == typeof options.maxColors && options.maxColors > 0 ? options.maxColors : 256;
    (throwIfAborted(abortSignal),
      onProgress && onProgress(0, 1, "analyzing"),
      await new Promise((resolve) => setTimeout(resolve, 0)),
      throwIfAborted(abortSignal));
    const sampledPixels = samplePalettePixels(frames, getPaletteSamplingConfig());
    if ((throwIfAborted(abortSignal), 0 === sampledPixels.length)) this._palette = [[0, 0, 0]];
    else {
      const palette = quantize(sampledPixels, maxColors, { format: "rgb565" });
      this._palette = refinePalette(palette, sampledPixels);
    }
    onProgress && onProgress(1, 1, "analyzing");
  }
  getPaletteForFrame(frameIndex) {
    return this._palette;
  }
  dispose() {
    this._palette = null;
  }
}
class SegmentedPaletteProvider extends PaletteProviderBase {
  constructor() {
    (super(), (this._palettes = null), (this._delegate = null));
  }
  async prepare(frames, options) {
    const { onProgress, abortSignal } = options || {},
      maxColors =
        options && "number" == typeof options.maxColors && options.maxColors > 0 ? options.maxColors : 256;
    (throwIfAborted(abortSignal),
      onProgress && onProgress(0, 1, "analyzing"),
      await new Promise((resolve) => setTimeout(resolve, 0)),
      throwIfAborted(abortSignal));
    const segments = segmentFramesByScene(frames, SEGMENTATION_CONFIG);
    if (segments.length <= 1)
      return (
        (this._delegate = new GlobalPaletteProvider()),
        void (await this._delegate.prepare(frames, options))
      );
    const frameCount = frames.length;
    this._palettes = new Array(frameCount);
    for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex++) {
      throwIfAborted(abortSignal);
      const { startIdx, endIdx } = segments[segmentIndex],
        sampledPixels = samplePalettePixels(frames.slice(startIdx, endIdx + 1), getPaletteSamplingConfig());
      let palette;
      if (0 === sampledPixels.length) palette = [[0, 0, 0]];
      else palette = refinePalette(quantize(sampledPixels, maxColors, { format: "rgb565" }), sampledPixels);
      for (let frameIndex = startIdx; frameIndex <= endIdx; frameIndex++)
        this._palettes[frameIndex] = palette;
      (onProgress && onProgress(segmentIndex + 1, segments.length, "analyzing"),
        segmentIndex !== segments.length - 1 && (await new Promise((resolve) => setTimeout(resolve, 0))));
    }
  }
  getPaletteForFrame(frameIndex) {
    if (this._delegate) return this._delegate.getPaletteForFrame(frameIndex);
    if (null == this._palettes)
      throw new Error(
        "[gif-quality] SegmentedPaletteProvider: getPaletteForFrame called before prepare / after dispose",
      );
    return this._palettes[frameIndex];
  }
  isSegmented() {
    return null !== this._palettes;
  }
  dispose() {
    (this._delegate && (this._delegate.dispose(), (this._delegate = null)), (this._palettes = null));
  }
}
function createPaletteProvider(mode) {
  switch (mode) {
    case "default":
      return new PerFramePaletteProvider();
    case "stable":
    default:
      return new GlobalPaletteProvider();
    case "multi-scene":
      return new SegmentedPaletteProvider();
  }
}

export { refinePalette, pickTransparentIndex, nearestPaletteIndex, createPaletteProvider };
