import { detectLoopCandidates } from "../assets/local-loop-candidates.js";

const SAMPLE_SIZE = 256;
const CORNER_SIZE = 16;
const BACKGROUND_SATURATION = 0.15;
const BACKGROUND_ALPHA = 65;
const BACKGROUND_HUE_RANGE = 15;
const DECODE_CACHE_SIZE = 4;
const MIN_DUPLICATE_THRESHOLD = 30;
const FULL_ALPHA = 255;

function rgbToHueSaturation(red, green, blue) {
  const r = red / FULL_ALPHA;
  const g = green / FULL_ALPHA;
  const b = blue / FULL_ALPHA;
  const max = Math.max(r, g, b);
  const delta = max - Math.min(r, g, b);
  let hue = 0;
  if (delta !== 0) {
    if (max === r) hue = (((g - b) / delta) % 6) * 60;
    else if (max === g) hue = 60 * ((b - r) / delta + 2);
    else hue = 60 * ((r - g) / delta + 4);
    if (hue < 0) hue += 360;
  }
  return [hue, max === 0 ? 0 : delta / max];
}

function hueDeviation(hues) {
  if (!hues.length) return 0;
  let sine = 0;
  let cosine = 0;
  for (const hue of hues) {
    const radians = (hue * Math.PI) / 180;
    sine += Math.sin(radians);
    cosine += Math.cos(radians);
  }
  const resultant = Math.sqrt((sine / hues.length) ** 2 + (cosine / hues.length) ** 2);
  return resultant >= 1 ? 0 : (180 * Math.sqrt(-2 * Math.log(resultant))) / Math.PI;
}

function meanHue(hues) {
  let sine = 0;
  let cosine = 0;
  for (const hue of hues) {
    const radians = (hue * Math.PI) / 180;
    sine += Math.sin(radians);
    cosine += Math.cos(radians);
  }
  return ((180 * Math.atan2(sine, cosine)) / Math.PI + 360) % 360;
}

function sampleCorner({ data, width }, startX, startY, size) {
  let sine = 0;
  let cosine = 0;
  let saturation = 0;
  let alpha = 0;
  let count = 0;
  for (let y = startY; y < startY + size; y++) {
    for (let x = startX; x < startX + size; x++) {
      const offset = 4 * (y * width + x);
      const [hue, sat] = rgbToHueSaturation(data[offset], data[offset + 1], data[offset + 2]);
      const radians = (hue * Math.PI) / 180;
      sine += Math.sin(radians);
      cosine += Math.cos(radians);
      saturation += sat;
      alpha += data[offset + 3];
      count++;
    }
  }
  if (!count) return { hue: 0, saturation: 0, alpha: 0 };
  return {
    hue: ((180 * Math.atan2(sine / count, cosine / count)) / Math.PI + 360) % 360,
    saturation: saturation / count,
    alpha: alpha / count,
  };
}

function sampleCorners(image) {
  const { width, height } = image;
  const size = Math.min(CORNER_SIZE, width, height);
  return [
    sampleCorner(image, 0, 0, size),
    sampleCorner(image, width - size, 0, size),
    sampleCorner(image, 0, height - size, size),
    sampleCorner(image, width - size, height - size, size),
  ];
}

async function detectUniformBackground(decode, total) {
  const indices =
    total <= 5
      ? Array.from({ length: total }, (_, index) => index)
      : [0, Math.floor(total * 0.25), Math.floor(total * 0.5), Math.floor(total * 0.75), total - 1];
  const corners = [];
  for (const index of indices) {
    const image = await decode(index);
    if (!(image?.data instanceof Uint8ClampedArray)) return null;
    corners.push(...sampleCorners(image));
  }
  if (!corners.length) return null;
  const colored = corners.filter((corner) => corner.saturation >= BACKGROUND_SATURATION);
  if (colored.length / corners.length >= 0.6) {
    return hueDeviation(colored.map(({ hue }) => hue)) < BACKGROUND_HUE_RANGE ? { enabled: true } : null;
  }
  return (corners.length - colored.length) / corners.length >= 0.6 ? { enabled: true } : null;
}

function backgroundMask(image) {
  const corners = sampleCorners(image);
  const colored = corners.filter((corner) => corner.saturation >= BACKGROUND_SATURATION);
  const gray = corners.filter((corner) => corner.saturation < BACKGROUND_SATURATION);
  const cornerHues = colored.map(({ hue }) => hue);
  const useColor = colored.length >= 3 && hueDeviation(cornerHues) < BACKGROUND_HUE_RANGE;
  if (!useColor && gray.length < 3) return null;

  const hueBackground = useColor ? meanHue(cornerHues) : 0;
  const grayAlphas = gray.map(({ alpha }) => alpha).sort((a, b) => a - b);
  const alphaBackground = grayAlphas[Math.floor(grayAlphas.length / 2)];
  const mask = new Uint8Array(image.width * image.height);
  const { data } = image;
  for (let index = 0; index < mask.length; index++) {
    const offset = index * 4;
    const alpha = data[offset + 3];
    if (alpha < BACKGROUND_ALPHA) {
      mask[index] = 1;
      continue;
    }
    const [hue, saturation] = rgbToHueSaturation(data[offset], data[offset + 1], data[offset + 2]);
    if (useColor) {
      const distance = Math.abs(hue - hueBackground) % 360;
      if (saturation >= BACKGROUND_SATURATION && Math.min(distance, 360 - distance) < BACKGROUND_HUE_RANGE) {
        mask[index] = 1;
      }
    } else if (saturation < BACKGROUND_SATURATION && Math.abs(alpha - alphaBackground) < 100) {
      mask[index] = 1;
    }
  }
  return mask;
}

function alphaWeight(alpha) {
  const position = Math.max(0, Math.min(1, alpha / 40));
  return position * position * (3 - 2 * position);
}

function compareFrameSimilarity(frameA, frameB, background, maskA, maskB) {
  const { data: a } = frameA;
  const { data: b } = frameB;
  let diffSum = 0;
  let count = 0;
  for (let offset = 0, pixel = 0; offset < a.length; offset += 4, pixel++) {
    const alphaA = a[offset + 3];
    const alphaB = b[offset + 3];
    // An ignored background pixel in either image excludes that pair from comparison.
    if (
      background &&
      (maskA?.[pixel] || maskB?.[pixel] || alphaA < BACKGROUND_ALPHA || alphaB < BACKGROUND_ALPHA)
    ) {
      continue;
    }
    const weightA = alphaWeight(alphaA);
    const weightB = alphaWeight(alphaB);
    if (weightA === 0 && weightB === 0) continue;

    count++;
    const normAlphaA = alphaA / FULL_ALPHA;
    const normAlphaB = alphaB / FULL_ALPHA;
    const red = a[offset] * normAlphaA - b[offset] * normAlphaB;
    const green = a[offset + 1] * normAlphaA - b[offset + 1] * normAlphaB;
    const blue = a[offset + 2] * normAlphaA - b[offset + 2] * normAlphaB;
    const weightDifference = weightA - weightB;
    diffSum +=
      weightA * weightB * ((red * red + green * green + blue * blue) / 3) +
      weightDifference * weightDifference * FULL_ALPHA * FULL_ALPHA * 0.25;
  }
  return count === 0 ? 1 : 1 - Math.sqrt(diffSum / count) / FULL_ALPHA;
}

async function loadFrameImage(frame) {
  const blob = frame.editedBlob ?? frame.blob;
  const url = blob ? URL.createObjectURL(blob) : null;
  try {
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error("Image load failed"));
      image.src = url ?? (frame.editedThumbnailUrl || frame.thumbnailUrl);
    });
    return image;
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
}

export const canvasCompareBackend = {
  compare: compareFrameSimilarity,
  async decode(frame) {
    const canvas = document.createElement("canvas");
    canvas.width = SAMPLE_SIZE;
    canvas.height = SAMPLE_SIZE;
    const context = canvas.getContext("2d");
    const source = frame.canvas ?? (await loadFrameImage(frame));
    context.drawImage(source, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    return context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
  },
};

function createFrameCompareSession(frames, callbacks, backend) {
  const decoded = new Map();
  const masks = new WeakMap();
  let background = null;
  let cancelled = false;

  function checkCancelled() {
    if (callbacks?.isCancelled?.()) cancelled = true;
    return cancelled;
  }

  async function decode(index) {
    if (checkCancelled()) return null;
    if (decoded.has(index)) return decoded.get(index);
    const image = await backend.decode(frames[index]);
    if (checkCancelled()) return null;
    if (image != null) {
      decoded.set(index, image);
      if (decoded.size > DECODE_CACHE_SIZE) decoded.delete(decoded.keys().next().value);
    }
    return image;
  }

  function maskOf(image) {
    if (!(image?.data instanceof Uint8ClampedArray)) return null;
    if (!masks.has(image)) masks.set(image, backgroundMask(image));
    return masks.get(image);
  }

  return {
    decode,
    async detectBackground() {
      background = await detectUniformBackground(decode, frames.length);
    },
    compare(a, b) {
      return background ? backend.compare(a, b, background, maskOf(a), maskOf(b)) : backend.compare(a, b);
    },
    async progress(completed, step, total = frames.length) {
      callbacks?.onProgress?.(completed, total);
      if (step % 4 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    },
    get cancelled() {
      return cancelled;
    },
  };
}

/**
 * Find redundant workset frames against both their predecessor and the current anchor.
 * Frames are supplied in display order. To analyze a new workspace, provide each frame's
 * visible `canvas`; archived frames can instead provide the same image Blob or thumbnail
 * fields used by the legacy runtime.
 * @param {Array<{uid:string,selected:boolean,canvas?:HTMLCanvasElement,editedBlob?:Blob,blob?:Blob,editedThumbnailUrl?:string,thumbnailUrl?:string}>} frames
 * @param {number} threshold Similarity threshold as a percentage.
 * @param {{onProgress?:(done:number,total:number)=>void,isCancelled?:()=>boolean}} [callbacks]
 * @param {{decode:(frame:object)=>Promise<ImageData>,compare:(left:ImageData,right:ImageData,background?:object,maskA?:Uint8Array,maskB?:Uint8Array)=>number}} [backend]
 * @returns {Promise<{uids:string[],autoAdjustedThreshold?:number}>}
 */
export async function findDuplicateFrames(frames, threshold, callbacks, backend = canvasCompareBackend) {
  const selected = frames.filter((frame) => frame.selected);
  const uids = [];
  if (selected.length < 3) return { uids };
  const session = createFrameCompareSession(selected, callbacks, backend);
  await session.detectBackground();
  if (session.cancelled) return { uids };

  let previous = await session.decode(0);
  if (previous == null) return { uids };
  let anchor = previous;
  const scores = [];
  const minimum = threshold / 100;
  callbacks?.onProgress?.(1, selected.length);
  for (let index = 1; index < selected.length; index++) {
    const current = await session.decode(index);
    if (current == null) return { uids };
    const similarity = session.compare(previous, current);
    const { uid } = selected[index];
    scores.push({ uid, similarity });
    if (similarity >= minimum && session.compare(anchor, current) >= minimum) uids.push(uid);
    else anchor = current;
    previous = current;
    await session.progress(index + 1, index);
  }

  if (!uids.length && scores.length) {
    const strongest = scores.reduce((best, candidate) => Math.max(best, candidate.similarity), -1);
    const adjusted = Math.floor(strongest * 100);
    if (adjusted >= MIN_DUPLICATE_THRESHOLD && adjusted < threshold) {
      // The fallback uses adjacent scores only, rather than rebuilding the anchor chain.
      for (const { uid, similarity } of scores) if (similarity >= adjusted / 100) uids.push(uid);
      return { uids, autoAdjustedThreshold: adjusted };
    }
  }
  return { uids };
}

/**
 * Find isolated jumps by comparing each middle frame with the bridge between its neighbors.
 * Accepts the same frames, progress callbacks and optional comparison backend as duplicate search.
 */
export async function findJumpFrames(frames, threshold, callbacks, backend = canvasCompareBackend) {
  const selected = frames.filter((frame) => frame.selected);
  const uids = [];
  if (selected.length < 3) return { uids };
  const session = createFrameCompareSession(selected, callbacks, backend);
  await session.detectBackground();
  if (session.cancelled) return { uids };

  let previous = await session.decode(0);
  if (previous == null) return { uids };
  callbacks?.onProgress?.(1, selected.length);
  let current = await session.decode(1);
  if (current == null) return { uids };
  callbacks?.onProgress?.(2, selected.length);
  let previousSimilarity = session.compare(previous, current);

  const scores = [];
  const minimum = (100 - threshold) / 100;
  for (let index = 1; index < selected.length - 1; index++) {
    const next = await session.decode(index + 1);
    if (next == null) return { uids };
    const nextSimilarity = session.compare(current, next);
    const bridgeSimilarity = session.compare(previous, next);
    const score = bridgeSimilarity - Math.min(previousSimilarity, nextSimilarity);
    const { uid } = selected[index];
    if (score > 0) {
      scores.push({ uid, score });
      if (score >= minimum) uids.push(uid);
    }
    previous = current;
    current = next;
    previousSimilarity = nextSimilarity;
    await session.progress(index + 2, index);
  }

  if (!uids.length && scores.length) {
    const strongest = scores.reduce((best, candidate) => Math.max(best, candidate.score), -1);
    const adjusted = Math.ceil(100 - 100 * strongest);
    if (adjusted > threshold && adjusted <= 100) {
      for (const { uid, score } of scores) if (score >= (100 - adjusted) / 100) uids.push(uid);
      return { uids, autoAdjustedThreshold: adjusted };
    }
  }
  return { uids };
}

/**
 * Fixed-threshold batch checks deliberately omit both interactive fallback searches.
 * Share one decode window, background masks and adjacent scores; keep the two
 * result lists separate so manifests still report duplicates before jumps.
 */
export async function findBatchFrameWarnings(
  frames,
  duplicateThreshold,
  jumpThreshold,
  backend = canvasCompareBackend,
) {
  const selected = frames.filter((frame) => frame.selected);
  const result = { duplicates: [], jumps: [] };
  if (selected.length < 3) return result;
  const session = createFrameCompareSession(selected, undefined, backend);
  await session.detectBackground();
  const duplicateMinimum = duplicateThreshold / 100;
  const jumpMinimum = (100 - jumpThreshold) / 100;
  let previous = await session.decode(0);
  let anchor = previous;
  let older, previousSimilarity;
  for (let index = 1; index < selected.length; index++) {
    const current = await session.decode(index);
    const similarity = session.compare(previous, current);
    const bridge = index > 1 ? session.compare(older, current) : undefined;
    if (
      similarity >= duplicateMinimum &&
      (anchor === previous || (anchor === older ? bridge : session.compare(anchor, current)) >= duplicateMinimum)
    ) {
      result.duplicates.push(selected[index].uid);
    } else {
      anchor = current;
    }
    if (index > 1) {
      const score = bridge - Math.min(previousSimilarity, similarity);
      if (score > 0 && score >= jumpMinimum) result.jumps.push(selected[index - 1].uid);
    }
    older = previous;
    previous = current;
    previousSimilarity = similarity;
    await session.progress(index + 1, index);
  }
  return result;
}

/**
 * Find periodic sequences in the selected frames without modifying the workset.
 * Builds the packed upper triangle of the self-similarity matrix in display order.
 * @param {Parameters<typeof findDuplicateFrames>[0]} frames
 * @param {{minPeriod?:number,maxPeriod?:number,startFrame?:number,preference?:"auto"|"short"|"long"}} [options]
 * @param {Parameters<typeof findDuplicateFrames>[2]} [callbacks]
 */
export async function findOrganizerLoopCandidates(frames, options = {}, callbacks, backend = canvasCompareBackend) {
  const selected = frames.filter((frame) => frame.selected);
  const { length: count } = selected;
  if (count < 4) return { candidates: [] };

  const session = createFrameCompareSession(selected, callbacks, backend);
  const cancelled = () => session.cancelled || callbacks?.isCancelled?.();
  const total = 3 * count;
  await session.detectBackground();
  if (cancelled()) return { candidates: [] };

  const images = [];
  for (let index = 0; index < count; index++) {
    const image = await session.decode(index);
    if (cancelled()) return { candidates: [] };
    if (!image) throw new Error(`无法读取工作集第 ${index + 1} 帧`);
    images.push(image);
    await session.progress(index + 1, index, total);
  }

  const matrix = new Float32Array((count * (count - 1)) / 2);
  let offset = 0;
  const onMainThread = backend === canvasCompareBackend;
  let sliceStart = performance.now();
  for (let row = 0; row < count - 1; row++) {
    if (cancelled()) return { candidates: [] };
    for (let col = row + 1; col < count; col++) {
      matrix[offset++] = session.compare(images[row], images[col]);
      // Some browsers cannot start a module worker. Break inside a row too so
      // cancellation and painting remain responsive in the main-thread fallback.
      if (onMainThread && performance.now() - sliceStart >= 8) {
        await new Promise((resume) => setTimeout(resume, 0));
        if (cancelled()) return { candidates: [] };
        sliceStart = performance.now();
      }
    }
    callbacks?.onProgress?.(count + row + 1, total);
  }
  if (cancelled()) return { candidates: [] };
  images.length = 0;
  callbacks?.onProgress?.(2 * count, total);
  if (cancelled()) return { candidates: [] };

  const candidates = detectLoopCandidates(matrix, count, {
    ...options,
    uids: selected.map(({ uid }) => uid),
  });
  callbacks?.onProgress?.(total, total);
  return { candidates };
}
