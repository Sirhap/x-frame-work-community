import { releaseCanvas } from "./canvas-resize.mjs";

const cellSizes = [32, 64, 128, 256];
const sampleLimit = 192;

/** Return the rectangle containing every nontransparent pixel. */
export function alphaBounds({ data, width, height }) {
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0, offset = 3; y < height; y++) {
    for (let x = 0; x < width; x++, offset += 4) {
      if (data[offset] === 0) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = y;
    }
  }
  return right < 0 ? null : { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
}

function chunkIdentity({ data, width }, { x, y, w, h }, requireAlpha) {
  let first = 2166136261;
  let second = 2654435769;
  let visible = !requireAlpha;
  for (let row = y; row < y + h; row++) {
    const offset = data.byteOffset + 4 * (row * width + x);
    const words = new Uint32Array(data.buffer, offset, w);
    for (let column = 0; column < w; column++) {
      const pixel = words[column];
      visible ||= data[offset - data.byteOffset + column * 4 + 3] !== 0;
      first = Math.imul(first ^ pixel, 16777619) >>> 0;
      second = Math.imul(second ^ pixel, 16777619) >>> 0;
    }
  }
  return visible ? `${w}x${h}:${first.toString(36)}:${second.toString(36)}` : null;
}

/** Identity includes dimensions so differently shaped equal byte buffers stay distinct. */
export function digestPixels(imageData, rect) {
  return chunkIdentity(imageData, rect, false);
}

function tileRect(grid, slot) {
  const x = (slot % grid.cols) * grid.cell;
  const y = Math.floor(slot / grid.cols) * grid.cell;
  return { x, y, w: Math.min(grid.cell, grid.frameW - x), h: Math.min(grid.cell, grid.frameH - y) };
}

function visibleTiles(imageData, grid) {
  const tiles = new Map();
  for (let slot = 0; slot < grid.cols * grid.rows; slot++) {
    const digest = chunkIdentity(imageData, tileRect(grid, slot), true);
    if (digest != null) tiles.set(slot, digest);
  }
  return tiles;
}

function sampleIndices(count) {
  if (count <= 2) return [0];
  if (count <= 5) return [...new Set([0, Math.floor(count / 2), count - 1])];
  return [0.25, 0.5, 0.75].map((fraction) => Math.floor(count * fraction));
}

function makeCandidate(frameW, frameH, cell = null) {
  return {
    kind: cell === null ? "whole" : "tile",
    cell,
    grid:
      cell === null
        ? null
        : { cell, frameW, frameH, cols: Math.ceil(frameW / cell), rows: Math.ceil(frameH / cell) },
    usedSlots: new Map(),
    uniqueTextures: new Set(),
    samples: [],
    textureArea: 0,
    textureBytes: 0,
    keyCount: 0,
    refCount: 0,
    frameCount: 0,
  };
}

const nextPowerOfTwo = (value) => 2 ** Math.ceil(Math.log2(value));

function rememberTexture(candidate, digest, rect) {
  if (candidate.uniqueTextures.has(digest)) return;
  candidate.uniqueTextures.add(digest);
  candidate.textureArea += rect.w * rect.h;
  candidate.textureBytes += nextPowerOfTwo(rect.w) * nextPowerOfTwo(rect.h);
}

function measureFrame(candidate, imageData, frameIndex, sample) {
  candidate.frameCount++;
  if (!candidate.grid) {
    const { width: w, height: h } = imageData;
    const rect = alphaBounds(imageData) || { x: 0, y: 0, w, h };
    candidate.keyCount++;
    candidate.refCount++;
    if (sample) candidate.samples.push({ frameIndex, rect });
    rememberTexture(candidate, digestPixels(imageData, rect), rect);
    return;
  }

  const sampledTextures = new Set();
  for (const [slot, digest] of visibleTiles(imageData, candidate.grid)) {
    const rect = tileRect(candidate.grid, slot);
    candidate.refCount++;
    if (candidate.usedSlots.get(slot) !== digest) {
      candidate.keyCount++;
      candidate.usedSlots.set(slot, digest);
    }
    if (sample && !sampledTextures.has(digest)) {
      sampledTextures.add(digest);
      candidate.samples.push({ frameIndex, rect });
    }
    rememberTexture(candidate, digest, rect);
  }
}

function estimateArchive(candidate, sampleBytes, sampleArea) {
  const fileCount = candidate.uniqueTextures.size;
  const slotCount = candidate.grid ? candidate.usedSlots.size : 1;
  const xmlBytes =
    92 * fileCount +
    44 * slotCount +
    160 * candidate.keyCount +
    66 * candidate.refCount +
    34 * candidate.frameCount +
    300;
  // Estimate texture encoding from real PNG samples plus ZIP and descriptor overhead.
  const predictedBytes = sampleArea
    ? (candidate.grid ? 149 : 148) * fileCount +
      candidate.textureArea * (sampleBytes / sampleArea) +
      0.15 * xmlBytes
    : 0;
  return {
    kind: candidate.kind,
    cell: candidate.cell,
    grid: candidate.grid,
    predictedBytes: candidate.grid ? predictedBytes * 1.1 : predictedBytes,
    textureBytes: candidate.textureBytes,
    fileCount,
  };
}

function compareEstimates(a, b) {
  if (Math.max(a.predictedBytes, b.predictedBytes) > 1.05 * Math.min(a.predictedBytes, b.predictedBytes)) {
    return a.predictedBytes - b.predictedBytes;
  }
  return a.textureBytes - b.textureBytes || a.fileCount - b.fileCount;
}

async function estimateCandidates(job, candidates) {
  const canvases = new Map();
  const estimates = [];
  try {
    for (const candidate of candidates) {
      if (!candidate.uniqueTextures.size) continue;
      let totalBytes = 0;
      let totalArea = 0;
      const samples = candidate.samples;
      const count = Math.min(sampleLimit, samples.length);
      for (let index = 0; index < count; index++) {
        if (job.isCancelled()) return null;
        const { frameIndex, rect } = samples[Math.floor(index * (samples.length / count))];
        let source = canvases.get(frameIndex);
        if (!source) {
          source = await job.decodeFrame(frameIndex);
          if (!source) return [];
          canvases.set(frameIndex, source);
        }
        // Measure PNGs without Zopfli to keep strategy selection independent of the selected compression level.
        const texture = job.cropCanvas(source, rect);
        try {
          const encoded = await job.encodeTexture(texture, "off");
          if (encoded.cancelled || !encoded.blob) return null;
          totalBytes += encoded.blob.size;
          totalArea += rect.w * rect.h;
        } finally {
          if (texture !== source) releaseCanvas(texture);
        }
      }
      await job.delay();
      const estimate = estimateArchive(candidate, totalBytes, totalArea);
      if (estimate.predictedBytes > 0) estimates.push(estimate);
    }
  } finally {
    for (const canvas of canvases.values()) releaseCanvas(canvas);
  }
  await job.delay();
  return estimates.sort(compareEstimates);
}

/** Pick whole frames unless sampled tiles are at least 25 percent smaller after a tile penalty. */
export async function chooseScmlTileStrategy(job) {
  const samples = new Set(sampleIndices(job.frameCount));
  let reference;
  let candidates;
  for (let index = 0; index < job.frameCount; index++) {
    if (job.isCancelled()) return null;
    const source = await job.decodeFrame(index);
    if (!source) continue;
    if (!reference) {
      reference = { width: source.width, height: source.height };
      candidates = [makeCandidate(reference.width, reference.height)];
      for (const cell of cellSizes) candidates.push(makeCandidate(reference.width, reference.height, cell));
    }
    const canvas = job.normalizeFrame(source, reference.width, reference.height, index);
    try {
      const imageData = job.imageDataOf(canvas);
      for (const candidate of candidates) measureFrame(candidate, imageData, index, samples.has(index));
    } finally {
      releaseCanvas(canvas);
    }
    await job.progress(index);
  }
  if (!candidates?.[0].uniqueTextures.size) return null;

  const estimates = await estimateCandidates(job, candidates);
  if (!estimates) return null;
  const fallback = { kind: "whole", cell: null, grid: null, reason: "fallback" };
  const whole = estimates.find((estimate) => estimate.kind === "whole");
  if (!whole) return estimates[0] || fallback;
  return (
    estimates.find(
      (estimate) => estimate.kind === "tile" && estimate.predictedBytes <= whole.predictedBytes * 0.75,
    ) || whole
  );
}

function buildTileAnimation(frameMaps, grid, registry, job) {
  const slots = new Set();
  for (const map of frameMaps) {
    for (const slot of map.keys()) slots.add(slot);
  }
  const ordered = [...slots].sort((a, b) => a - b);
  const lastDigestBySlot = new Map();
  const tracks = ordered.map((slot, timeline) => ({
    name: `tile${timeline}`,
    keys: [],
    pivot: job.pivotFor(grid.frameW, grid.frameH, tileRect(grid, slot)),
  }));
  let referenceCount = 0;
  const frameReferences = frameMaps.map((map, frameIndex) => {
    const refs = [];
    ordered.forEach((slot, timeline) => {
      const digest = map.get(slot);
      if (digest == null) return;
      const track = tracks[timeline];
      if (lastDigestBySlot.get(slot) !== digest) {
        lastDigestBySlot.set(slot, digest);
        track.keys.push({ frameIndex, file: registry.getIndex(digest), ...track.pivot });
      }
      refs.push({ timeline, key: track.keys.length - 1, zIndex: refs.length });
    });
    referenceCount += refs.length;
    return refs;
  });
  return { timelines: tracks, frameReferences, reuseRatio: 1 - registry.files.length / referenceCount };
}

/** Render each distinct tile once and emit references for the visible slots in each frame. */
export async function renderScmlTiles(job, registry, grid, compressionLevel) {
  const frameMaps = [];
  for (let index = 0; index < job.frameCount; index++) {
    if (job.isCancelled()) return null;
    const source = await job.decodeFrame(index);
    if (!source) continue;
    const canvas = job.normalizeFrame(source, grid.frameW, grid.frameH, index);
    try {
      const map = visibleTiles(job.imageDataOf(canvas), grid);
      for (const [slot, digest] of map) {
        if (registry.getIndex(digest) != null) continue;
        const rect = tileRect(grid, slot);
        const texture = job.cropCanvas(canvas, rect);
        try {
          const encoded = await job.encodeTexture(texture, compressionLevel);
          if (encoded.cancelled || !encoded.blob) return null;
          const tileNumber = String(registry.files.length + 1).padStart(4, "0");
          registry.add(digest, `t${tileNumber}.png`, rect, encoded);
        } finally {
          if (texture !== canvas) releaseCanvas(texture);
        }
      }
      frameMaps.push(map);
    } finally {
      releaseCanvas(canvas);
    }
    await job.progress(index);
  }
  return registry.files.length ? buildTileAnimation(frameMaps, grid, registry, job) : null;
}
