import { releaseCanvas } from "../../../runtime/runtime/canvas-resize.mjs";
import { denoiseFrameAgainstPrevious } from "../../../runtime/runtime/gif-denoise.mjs";
import { framesNeedDither, hardThresholdAlpha, orderedDitherAlpha } from "../../../runtime/runtime/gif-dither.mjs";
import { createGifPaletteMapper, gifPaletteSize } from "../../../runtime/runtime/gif-export.mjs";
import { createPaletteProvider, refinePalette } from "../../../runtime/runtime/gif-palette.mjs";
import { quantize } from "../../../runtime/runtime/vendor/gifenc.mjs";

// A display palette samples visible pixels in scan order, not the encoder's full-resolution grid.
function stablePalette(frames, colors) {
  const budget = 2000;
  const capacity = Math.min(frames.length * budget + 1024, frames.length * frames[0].data.length / 4);
  const samples = new Uint8ClampedArray(capacity * 4);
  let used = 0;
  for (const { data } of frames) {
    let visible = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i]) visible++;
    const stride = Math.max(1, Math.floor(visible / budget));
    let rank = 0;
    for (let i = 0; i < data.length && used < samples.length; i += 4) {
      if (!data[i + 3] || rank++ % stride) continue;
      samples.set(data.subarray(i, i + 4), used);
      used += 4;
    }
  }
  if (!used) return [[0, 0, 0]];
  const pixels = samples.subarray(0, used);
  return refinePalette(quantize(pixels, colors, { format: "rgb565" }), pixels);
}

async function buildPreview(batch, readFrame, options, canvas) {
  const { signal } = batch.controller;
  const { width, height, start, end } = batch;
  const frames = [];
  let lastYield = performance.now();
  async function checkpoint() {
    if (performance.now() - lastYield >= 12) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      lastYield = performance.now();
    }
    if (!canvas.isConnected) batch.controller.abort();
    signal.throwIfAborted();
  }

  const surface = document.createElement("canvas");
  surface.width = width;
  surface.height = height;
  const ctx = surface.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingEnabled = false;
  // Denoise depends on the preceding *filtered* RGB, never on the palette output.
  // Carry it into the next window, or stream the prefix on a cold seek without retaining it.
  // Alpha filtering commutes with this step: neither operation changes the other's channels.
  const denoise = options.gifDenoiseLevel;
  let previous = batch.seed;
  batch.seed = null;
  try {
    for (let index = denoise && !previous ? 0 : start; index < end; index++) {
      await checkpoint();
      ctx.clearRect(0, 0, width, height);
      readFrame(index, ctx);
      const raw = ctx.getImageData(0, 0, width, height);
      previous = denoise && previous ? denoiseFrameAgainstPrevious(raw, previous, denoise) : raw;
      if (index >= start) frames.push(previous);
    }
    if (denoise && end < batch.count) batch.tail = { data: previous.data.slice() };
  } finally {
    releaseCanvas(surface);
  }

  const mode = options.gifExportAlphaMode;
  const soft = mode === "dither" || (mode === "auto" && framesNeedDither(frames));
  const alpha = soft ? orderedDitherAlpha : hardThresholdAlpha;
  const masks = [];
  for (const frame of frames) {
    await checkpoint();
    masks.push(alpha(frame, options.gifAlphaThreshold).transparentMask);
  }
  await checkpoint();
  const colors = gifPaletteSize(options.gifCompressionLevel);
  const map = createGifPaletteMapper(options.dither);
  const shared = options.gifColorMode === "stable" ? stablePalette(frames, colors) : null;
  const provider = shared ? null : createPaletteProvider(options.gifColorMode);
  try {
    await provider?.prepare(frames, { maxColors: colors, abortSignal: signal });
    for (const [index, frame] of frames.entries()) {
      await checkpoint();
      const palette = shared || provider.getPaletteForFrame(index);
      const { indexes } = map(frame, palette, masks[index]);
      const { data } = frame;
      for (let i = 0; i < indexes.length; i++) {
        if (masks[index][i]) continue;
        const entry = palette[indexes[i]];
        data[i * 4] = entry[0];
        data[i * 4 + 1] = entry[1];
        data[i * 4 + 2] = entry[2];
      }
    }
    return frames;
  } finally {
    provider?.dispose();
  }
}

/**
 * Keep edits responsive with a synchronous alpha preview while preparing colors.
 * Cache at most 32 MiB of rendered pixels. For longer clips, split that budget
 * between the visible window and its successor so a short tail can play in color.
 */
export function createGifPreview(canvas, count, readFrame, refresh) {
  let batch;
  let ahead;
  function cancel(job) {
    if (!job) return;
    clearTimeout(job.timer);
    job.controller.abort();
  }
  function clear() {
    cancel(batch);
    cancel(ahead);
    batch = ahead = null;
  }

  function paint(index, options, target, playing) {
    const { width, height } = canvas;
    const capacity = Math.max(2, Math.floor((32 * 1024 * 1024) / (width * height * 4)));
    // Balance windows to avoid a final one-frame window shorter than the next warmup.
    const windows = count <= capacity ? 1 : Math.ceil(count / Math.floor(capacity / 2));
    const position = Math.floor(index * windows / count);
    const boundary = (part) => Math.ceil(part * count / windows);
    const start = boundary(position);
    const key = JSON.stringify([width, height, target, options.gifAlphaThreshold,
      options.gifExportAlphaMode, options.gifCompressionLevel, options.gifColorMode,
      options.gifDenoiseLevel, options.dither]);

    function queue(part, seed, delay) {
      const job = {
        key, width, height, count, seed,
        start: boundary(part), end: boundary(part + 1),
        controller: new AbortController(),
      };
      job.timer = setTimeout(async () => {
        try {
          const result = await buildPreview(job, (i, ctx) => readFrame(i, ctx, target), options, canvas);
          if (job.controller.signal.aborted || !canvas.isConnected) return;
          job.frames = result;
          if (batch === job) refresh();
        } catch (error) {
          if (!job.controller.signal.aborted) console.warn("GIF 调色预览失败，保留透明度预览", error);
        }
      }, delay);
      return job;
    }

    if (batch?.key !== key) clear();
    if (batch?.start !== start) {
      const seed = batch?.end === start ? batch.tail : null;
      cancel(batch);
      if (ahead?.start !== start) cancel(ahead);
      batch = ahead?.start === start ? ahead : queue(position, seed, playing ? 0 : 100);
      ahead = null;
    }
    const pixels = batch.frames?.[index - start];
    if (!pixels) return false;
    if (playing && windows > 1 && !ahead) {
      const next = (position + 1) % windows;
      ahead = queue(next, next ? batch.tail : null, 0);
    }
    canvas.getContext("2d").putImageData(pixels, 0, 0);
    return true;
  }
  return { paint, clear };
}
