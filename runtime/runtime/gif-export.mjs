import { compressGifWithGifsicle, GifCompressError } from "./gif-compression.mjs";
import { denoiseFramesTemporal } from "./gif-denoise.mjs";
import {
  buildRgb565DitherLut,
  errorDiffuseToPalette,
  framesNeedDither,
  hardThresholdAlpha,
  orderedDitherAlpha,
} from "./gif-dither.mjs";
import { createPaletteProvider, nearestPaletteIndex, pickTransparentIndex } from "./gif-palette.mjs";
import { GIFEncoder, applyPalette } from "./vendor/gifenc.mjs";

const maxColorsByLevel = [256, 256, 192, 128, 64];
const lossyByLevel = [0, 30, 60, 100, 150];
const yieldToBrowser = () => new Promise((resolve) => setTimeout(resolve, 0));

function reserveTransparentIndex({ data, indexes, palette, mask }) {
  // GIF color tables have at least two slots. For a single visible color, use the
  // encoder's padded second slot instead of making every opaque pixel transparent.
  const transparentIndex = palette.length === 1 ? 1 : pickTransparentIndex(palette, indexes, mask);
  const remapped = new Map();
  for (let pixel = 0; pixel < indexes.length; pixel++) {
    if (mask[pixel] === 1) {
      indexes[pixel] = transparentIndex;
    } else if (indexes[pixel] === transparentIndex) {
      const offset = pixel * 4;
      const [r, g, b] = [data[offset], data[offset + 1], data[offset + 2]];
      const rgb = (r << 16) | (g << 8) | b;
      if (!remapped.has(rgb)) {
        remapped.set(rgb, nearestPaletteIndex(r, g, b, palette, transparentIndex));
      }
      indexes[pixel] = remapped.get(rgb);
    }
  }
  return transparentIndex;
}

/** Compression changes the palette budget before the optional lossy encoder pass. */
export function gifPaletteSize(level) {
  return maxColorsByLevel[level] ?? 256;
}

/** Map a processed frame for either display or encoding. A dither pass writes into frame.data.
 * Keep just the last lookup table: stable palettes are reused across consecutive frames.
 */
export function createGifPaletteMapper(dither) {
  let previous;
  let lut;
  return (frame, palette, mask) => {
    const indexes = applyPalette(frame.data, palette, "rgb565");
    if (dither) {
      if (previous !== palette) {
        previous = palette;
        lut = buildRgb565DitherLut(palette);
      }
      errorDiffuseToPalette(frame, indexes, palette, mask, lut);
    }
    const transparentIndex = mask.includes(1)
      ? reserveTransparentIndex({ data: frame.data, indexes, palette, mask })
      : null;
    return { indexes, transparentIndex };
  };
}

/** Encode workspace frames using the selected palette, alpha and compression settings. */
export function createGifExporter(deps) {
  return async function exportGif(frames, options, callbacks) {
    const onProgress = callbacks?.onProgress || (() => {});
    const signal = options.abortSignal;
    const fileName = `${options.fileName || "animation"}.gif`;
    const frameDelay = Math.round(1000 / (options.fps || 12));
    const resolution = options.resolutionOptions;
    const hasResolution = Boolean(resolution?.width && resolution?.height);
    const preferEdited = options.exportOptions?.forceOriginalFrames !== true;
    const firstFrame = frames[0];
    if (!firstFrame) return null;
    const firstSource = deps.resolveFrame(firstFrame, { preferEdited });
    if (!firstSource) return null;
    const provider = createPaletteProvider(options.colorMode || "default");
    const frameCount = frames.length;
    const sourceFrames = new Array(frameCount);
    const masks = new Array(frameCount);
    const validFrames = [];
    const originalIndexes = [];

    try {
      signal?.throwIfAborted();
      const firstImage = hasResolution ? null : await deps.decodeImage(firstSource);
      const width = hasResolution ? resolution.width : firstImage.naturalWidth;
      const height = hasResolution ? resolution.height : firstImage.naturalHeight;
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) return null;

      const prepareWeight = 0.35;
      for (let index = 0; index < frameCount; index++) {
        signal?.throwIfAborted();
        let source = deps.resolveFrame(frames[index], { preferEdited });
        if (source) {
          if (hasResolution) {
            try {
              source = await deps.resizeFrame(source, width, height, resolution.algorithm || "pixel", {
                mode: resolution.mode,
                scaleX: resolution.scaleX,
                scaleY: resolution.scaleY,
                fill: resolution.fill,
                offset: resolution.offset,
                flipX: resolution.flipX,
                flipY: resolution.flipY,
              });
            } catch (error) {
              deps.warn(`[exportGif] resize failed for frame ${index}`, error);
            }
          }
          const image = await deps.decodeImage(source);
          signal?.throwIfAborted();
          context.clearRect(0, 0, width, height);
          context.drawImage(image, 0, 0, width, height);
          sourceFrames[index] = context.getImageData(0, 0, width, height);
        } else {
          sourceFrames[index] = null;
        }
        onProgress(Math.round(prepareWeight * (index + 1)), frameCount, "preparing");
        if ((index + 1) % 16 === 0) await yieldToBrowser();
      }

      let alphaMode = options.alphaMode;
      if (alphaMode !== "hard" && alphaMode !== "dither") alphaMode = "auto";
      const useDither = alphaMode === "dither" || (alphaMode === "auto" && framesNeedDither(sourceFrames));
      const alphaFilter = useDither ? orderedDitherAlpha : hardThresholdAlpha;
      const maskProgressBase = useDither ? 0.35 : 0.7;
      const maskProgressSpan = useDither ? 0.65 : 0.3;
      for (let index = 0; index < frameCount; index++) {
        signal?.throwIfAborted();
        const frame = sourceFrames[index];
        if (frame) {
          const { needsTransparency, transparentMask } = alphaFilter(frame, options.alphaThreshold || 16);
          masks[index] = transparentMask;
          validFrames.push(frame);
          originalIndexes.push(index);
        }
        const done = Math.round(
          (maskProgressBase + (maskProgressSpan * (index + 1)) / frameCount) * frameCount,
        );
        onProgress(done, frameCount, "preparing");
        if ((index + 1) % 16 === 0) await yieldToBrowser();
      }
      signal?.throwIfAborted();

      let compressionLevel = options.compressionLevel;
      if (typeof compressionLevel !== "number" || !(compressionLevel >= 0 && compressionLevel <= 4)) {
        compressionLevel = 1;
      }
      const maxColors = gifPaletteSize(compressionLevel);
      const lossy = lossyByLevel[compressionLevel] ?? 0;
      const denoiseThreshold = options.denoiseThreshold;
      const denoisedFrames =
        typeof denoiseThreshold === "number" && denoiseThreshold > 0
          ? await denoiseFramesTemporal(validFrames, {
              onProgress: (done, total) => onProgress(done, total, "denoising"),
              abortSignal: signal,
              threshold: denoiseThreshold,
            })
          : validFrames;
      signal?.throwIfAborted();
      await provider.prepare(denoisedFrames, { onProgress, abortSignal: signal, maxColors });
      signal?.throwIfAborted();
      const sharedPalette =
        validFrames.length > 1 &&
        !provider.isSegmented?.() &&
        provider.getPaletteForFrame(0) === provider.getPaletteForFrame(validFrames.length - 1);

      const encoder = GIFEncoder();
      const mapPalette = createGifPaletteMapper(options.ditherEnabled === true);
      let validIndex = 0;
      for (let index = 0; index < frameCount; index++) {
        signal?.throwIfAborted();
        if (originalIndexes[validIndex] === index) {
          const frame = denoisedFrames[validIndex];
          const palette = provider.getPaletteForFrame(validIndex);
          const { indexes, transparentIndex } = mapPalette(frame, palette, masks[index]);
          const frameOptions = { delay: options.durations?.[index] ?? frameDelay, dispose: 2 };
          if (validIndex === 0 || !sharedPalette) frameOptions.palette = palette;
          if (validIndex === 0) frameOptions.repeat = options.repeat ?? (options.loop !== false ? 0 : -1);
          if (transparentIndex !== null) {
            frameOptions.transparent = true;
            frameOptions.transparentIndex = transparentIndex;
          }
          encoder.writeFrame(indexes, frame.width, frame.height, frameOptions);
          denoisedFrames[validIndex++] = null;
          sourceFrames[index] = null;
          masks[index] = null;
        }
        onProgress(index + 1, frameCount, "encoding");
        if ((index + 1) % 16 === 0) await yieldToBrowser();
      }
      signal?.throwIfAborted();
      encoder.finish();
      let blob = new Blob([encoder.bytesView()], { type: "image/gif" });
      if (lossy > 0) {
        onProgress(0, frameCount, "compressing");
        try {
          blob = await compressGifWithGifsicle(blob, {
            lossy,
            cdnUrls: options.gifsicleCdnUrls,
            abortSignal: signal,
            onProgress: (progress) =>
              onProgress(Math.round(progress * frameCount), frameCount, "compressing"),
          });
        } catch (error) {
          if (!(error instanceof GifCompressError)) throw error;
          deps.log("[exportGif] gifsicle compression failed, using uncompressed GIF:", error.message);
        }
      }
      signal?.throwIfAborted();
      deps.download(blob, fileName);
      return { fileName, fileSize: deps.formatFileSize(blob.size) };
    } catch (error) {
      if (!signal?.aborted) deps.warn("[exportGif] encoding failed", error);
      return null;
    } finally {
      provider.dispose();
    }
  };
}
