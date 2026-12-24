const maxExpansionRatio = 1000;
const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];

export class GifDecodeError extends Error {
  constructor(reason, message) {
    super(message);
    this.name = "GifDecodeError";
    this.reason = reason;
  }
}

export class ApngDecodeError extends Error {
  constructor(reason, message) {
    super(message);
    this.name = "ApngDecodeError";
    this.reason = reason;
  }
}

function checkExpansion(fileSize, width, height, frameCount, format, DecodeError) {
  const ratio = (width * height * 4 * frameCount) / fileSize;
  if (ratio > maxExpansionRatio) {
    throw new DecodeError(
      "bomb_detected",
      `${format} file suspicious (compression ratio ${ratio.toFixed(0)}:1 exceeds ${maxExpansionRatio}:1, possibly corrupt or malicious)`,
    );
  }
}

/** Decode the animation into full-size RGBA frames in playback order. */
export async function decodeGifFrames(file, loadDecoder) {
  const { parseGIF, decompressFrames } = await loadDecoder();
  const bytes = await file.arrayBuffer();
  let gif;
  try {
    gif = parseGIF(bytes);
  } catch (error) {
    throw new GifDecodeError("parse_failed", `GIF parse failed: ${error?.message ?? error}`);
  }
  const { width, height } = gif.lsd ?? {};
  if (!width || !height) throw new GifDecodeError("parse_failed", "GIF header dimensions missing");
  const frameCount = gif.frames.filter((frame) => frame.image).length;
  if (!frameCount) throw new GifDecodeError("parse_failed", "GIF contains no valid image frames");
  checkExpansion(file.size, width, height, frameCount, "GIF", GifDecodeError);

  let patches;
  try {
    patches = decompressFrames(gif, true);
  } catch (error) {
    throw new GifDecodeError("parse_failed", `GIF decompress failed: ${error?.message ?? error}`);
  }
  if (!patches?.length) throw new GifDecodeError("parse_failed", "GIF decompress produced no frames");
  const canvas = new Uint8ClampedArray(width * height * 4);
  const frames = [];
  for (const { dims, disposalType, patch } of patches) {
    const left = dims.left | 0;
    const top = dims.top | 0;
    const patchWidth = dims.width | 0;
    const patchHeight = dims.height | 0;
    const previous = disposalType === 3 ? canvas.slice() : null;
    for (let y = 0; y < patchHeight; y++) {
      const rowStart = ((top + y) * width + left) * 4;
      for (let x = 0; x < patchWidth; x++) {
        const source = 4 * (y * patchWidth + x);
        if (patch[source + 3] === 0) continue;
        const target = rowStart + 4 * x;
        for (let channel = 0; channel < 4; channel++) canvas[target + channel] = patch[source + channel];
      }
    }
    frames.push(new ImageData(canvas.slice(), width, height));
    if (disposalType === 2) {
      for (let y = 0; y < patchHeight; y++) {
        const start = ((top + y) * width + left) * 4;
        canvas.fill(0, start, start + patchWidth * 4);
      }
    } else if (previous) {
      canvas.set(previous);
    }
  }
  return { frames, width, height, durations: patches.map((frame) => frame.delay) };
}

/** acTL must precede IDAT, but ancillary chunks before it can be much larger than the header. */
export async function isAnimatedPng(file) {
  if (file.type && file.type !== "image/png") return false;
  const read = async (start) => new DataView(await file.slice(start, start + 512).arrayBuffer());
  let start = 0;
  let view = await read(start);
  if (view.byteLength < 8 || !pngSignature.every((byte, index) => view.getUint8(index) === byte)) return false;
  // Match the CLI preflight limit for pathological metadata chains.
  let offset = 8;
  for (let n = 0; n < 4096 && offset + 12 <= file.size; n++) {
    // Keep the common case to one read. Skip metadata payloads rather than loading the whole file.
    if (offset - start + 12 > view.byteLength) {
      start = offset;
      view = await read(start);
      if (view.byteLength < 12) return false;
    }
    const index = offset - start;
    const size = view.getUint32(index);
    if (offset + size + 12 > file.size) return false;
    const type = String.fromCharCode(...new Uint8Array(view.buffer, index + 4, 4));
    if (type === "IDAT" || type === "IEND") return false;
    if (type === "acTL") return size === 8 && view.getUint32(index + 8) > 1;
    offset += 12 + size;
  }
  return false;
}

/** Decode APNG with the same local decoder used by the export page. */
export async function decodeApngFrames(file, decoder = globalThis.UPNG) {
  if (!decoder) throw new ApngDecodeError("upng_not_loaded", "UPNG.js not loaded");
  const bytes = await file.arrayBuffer();
  let png;
  try {
    png = decoder.decode(bytes);
  } catch (error) {
    throw new ApngDecodeError("parse_failed", `APNG parse failed: ${error?.message ?? error}`);
  }
  const { width, height, frames: controls = [] } = png ?? {};
  if (!width || !height) throw new ApngDecodeError("parse_failed", "APNG header dimensions missing");
  if (!controls.length) throw new ApngDecodeError("parse_failed", "APNG contains no frames");
  if (controls.length === 1) throw new ApngDecodeError("single_frame", "APNG has only one frame");
  checkExpansion(file.size, width, height, controls.length, "APNG", ApngDecodeError);

  let buffers;
  try {
    buffers = decoder.toRGBA8(png);
  } catch (error) {
    throw new ApngDecodeError("parse_failed", `APNG toRGBA8 failed: ${error?.message ?? error}`);
  }
  if (!buffers?.length) throw new ApngDecodeError("parse_failed", "APNG toRGBA8 produced no frames");
  const expectedSize = width * height * 4;
  const frames = buffers.map((buffer, index) => {
    if (buffer?.byteLength !== expectedSize) {
      throw new ApngDecodeError(
        "parse_failed",
        `APNG frame ${index} has unexpected data length: expected ${expectedSize}, got ${buffer?.byteLength ?? 0}`,
      );
    }
    return new ImageData(new Uint8ClampedArray(buffer), width, height);
  });
  return { frames, width, height, durations: controls.map((frame) => frame.delay) };
}
