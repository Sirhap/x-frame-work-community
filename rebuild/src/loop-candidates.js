import { matrixSimilarity } from "./shared/loop-finder.js";

function autocorrelation(matrix, total, maxPeriod) {
  const lastLag = Math.min(maxPeriod + 1, total - 1);
  const coefficients = new Float64Array(lastLag + 1);
  coefficients[0] = 1;
  for (let lag = 1; lag <= lastLag; lag++) {
    const pairCount = total - lag;
    let sum = 0;
    for (let left = 0; left < pairCount; left++) {
      sum += matrixSimilarity(matrix, left, left + lag, total);
    }
    coefficients[lag] = sum / pairCount;
  }
  return coefficients;
}

function findPeriods(coefficients, minPeriod, maxPeriod) {
  const hull = [];
  for (let period = minPeriod; period < maxPeriod; period++) {
    while (hull.length >= 2) {
      const left = hull[hull.length - 2];
      const right = hull[hull.length - 1];
      const cross =
        (right - left) * (coefficients[period] - coefficients[left]) -
        (period - left) * (coefficients[right] - coefficients[left]);
      if (cross > 0) break;
      hull.pop();
    }
    hull.push(period);
  }

  const ratios = new Float64Array(maxPeriod + 1);
  let segment = 0;
  for (let period = minPeriod; period < maxPeriod; period++) {
    if (hull[segment + 1] === period) segment++;
    const left = hull[segment];
    const right = hull[segment + 1];
    const baseline =
      right === undefined
        ? coefficients[left]
        : coefficients[left] +
          ((coefficients[right] - coefficients[left]) * (period - left)) / (right - left);
    if (baseline > 0) ratios[period] = coefficients[period] / baseline;
  }

  const peaks = [];
  for (let period = minPeriod; period < maxPeriod; period++) {
    const ratio = ratios[period];
    if (ratio > 1 && ratio >= ratios[period - 1] && ratio >= ratios[period + 1]) peaks.push(period);
  }
  peaks.sort((left, right) => coefficients[right] - coefficients[left]);
  const distinct = [];
  for (const period of peaks) {
    if (distinct.every((other) => Math.abs(period - other) > 2)) distinct.push(period);
  }
  return distinct;
}

function rankWindows(matrix, total, period, threshold, startFrame) {
  const windows = [];
  let count = 0;
  let bestStart;
  let smoothness = -1;
  for (let start = Math.max(0, startFrame); start <= total - period; start++) {
    const matching =
      start < total - period && matrixSimilarity(matrix, start, start + period, total) >= threshold;
    if (!matching) {
      if (count >= period / 2) windows.push({ bestStart, smoothness });
      count = 0;
      smoothness = -1;
      continue;
    }
    count++;
    // Candidate runs use the repeated frame. The seam measures the last frame retained by the crop.
    const seam = matrixSimilarity(matrix, start, start + period - 1, total);
    if (seam > smoothness) {
      bestStart = start;
      smoothness = seam;
    }
  }
  return windows.sort((left, right) => right.smoothness - left.smoothness).slice(0, 3);
}

/**
 * Find loop windows from a row-packed upper-triangle similarity matrix.
 * Bounds and startFrame are zero-based where they express frame indices.
 */
export function detectLoopCandidates(matrix, frameCount, options = {}) {
  const total = frameCount | 0;
  if (total < 4 || matrix.length !== (total * (total - 1)) / 2) return [];
  const minPeriod = (options.minPeriod ?? 2) | 0;
  const maxPeriod = (options.maxPeriod ?? Math.floor((2 * total) / 3)) | 0;
  if (minPeriod <= 0 || maxPeriod < minPeriod || maxPeriod >= total) return [];
  const startFrame = (options.startFrame ?? 0) | 0;
  const { uids, preference, strictness } = options;
  const boundaryFactor =
    options.boundaryFactor ??
    (strictness === "strict" ? 0.95 : strictness && strictness !== "loose" ? 0.9 : 0.85);
  const coefficients = autocorrelation(matrix, total, maxPeriod);
  const periods = findPeriods(coefficients, minPeriod, maxPeriod);
  const candidates = [];
  for (const period of periods) {
    const acfScore = coefficients[period];
    const windows = rankWindows(matrix, total, period, boundaryFactor * acfScore, startFrame);
    const position = (period - minPeriod) / Math.max(1, maxPeriod - minPeriod);
    const weight =
      preference === "short" ? 1 - 0.5 * position : preference === "long" ? 0.5 + 0.5 * position : 1;
    for (const { bestStart: startIdx, smoothness } of windows) {
      const endIdx = startIdx + period - 2;
      const score = acfScore * smoothness;
      candidates.push({
        id: `loop-${period}-${startIdx}-${endIdx}`,
        period,
        startIdx,
        endIdx,
        frameUids: uids?.slice(startIdx, endIdx + 1) ?? [],
        acfScore,
        smoothness,
        coverage: period / total,
        score,
        rankScore: score * weight,
      });
    }
  }
  return candidates.sort((left, right) => right.rankScore - left.rankScore).slice(0, 10);
}
