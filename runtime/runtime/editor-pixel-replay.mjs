import { replayBrush, replayEraser, replayShape } from "./editor-replay-drawing.mjs";
import {
  replayFloodFill,
} from "./editor-replay-color.mjs";

const imageCacheBudget = 64 * 1024 * 1024;

function createImageResourceReader(resolveResourceRef, decodeImage) {
  const cache = new Map();
  let usedBytes = 0;
  return async (resources, ref) => {
    const blob = resolveResourceRef(resources, ref);
    if (blob == null) return null;
    try {
      const cached = cache.get(blob);
      if (cached) return await cached.promise;
      const entry = { promise: null, bytes: 0 };
      entry.promise = decodeImage(blob).then((image) => {
        if (cache.get(blob) !== entry) return image;
        const width = image?.naturalWidth || image?.width || 0;
        const height = image?.naturalHeight || image?.height || 0;
        entry.bytes = width > 0 && height > 0 ? width * height * 4 : 0;
        usedBytes += entry.bytes;
        for (const [key, value] of cache) {
          if (usedBytes <= imageCacheBudget) break;
          if (key === blob) continue;
          cache.delete(key);
          usedBytes -= value.bytes;
        }
        return image;
      });
      cache.set(blob, entry);
      entry.promise.catch(() => {
        if (cache.get(blob) !== entry) return;
        cache.delete(blob);
        usedBytes -= entry.bytes;
      });
      return await entry.promise;
    } catch {
      return null;
    }
  };
}

function resolveMask(op, replayCtx, size, log) {
  if (op == null) return null;
  const override = replayCtx?.opMaskOverride?.get(op);
  const mask = override ?? op.mask;
  if (mask == null) return null;
  if (mask.length === size) return mask;
  const path = override == null ? "replay mask" : "smart opMaskOverride";
  log("[canvas-utils] " + path + " size mismatch: got", mask.length, "expected", size);
  return null;
}

function createStrokeBuffer(scratch, width, height, createOffscreenCanvas) {
  const reusable = scratch?.canvas != null && scratch?.ctx != null;
  let canvas = reusable ? scratch.canvas : null;
  let ctx = reusable ? scratch.ctx : null;
  function save() {
    if (scratch) {
      scratch.canvas = canvas;
      scratch.ctx = ctx;
    }
  }
  function set(nextCanvas, nextContext) {
    canvas = nextCanvas;
    ctx = nextContext;
    save();
  }
  return {
    get canvas() {
      return canvas;
    },
    set,
    save,
    clear() {
      if (canvas != null) {
        ctx.clearRect(0, 0, width, height);
        return ctx;
      }
      const buffer = createOffscreenCanvas(width, height);
      if (buffer == null) {
        throw new Error(
          "[canvas-utils] replayOperations: cannot create stroke buffer (no DOM / no 2d context)",
        );
      }
      set(buffer.canvas, buffer.ctx);
      return ctx;
    },
  };
}

function normalizeOptions(options) {
  if (typeof ImageData !== "undefined" && options instanceof ImageData) return { initialSnapshot: options };
  if (options == null || typeof options !== "object") return {};
  return options;
}

function prepareSmartReplay(replayCtx, initialSnapshot) {
  if (replayCtx.frameImageData == null && initialSnapshot != null) replayCtx.frameImageData = initialSnapshot;
  if (replayCtx.initialSnapshot == null && replayCtx.frameImageData != null) {
    replayCtx.initialSnapshot = replayCtx.frameImageData;
  }
  replayCtx.frameRecipeCache ??= new Map();
  replayCtx.maskSkipCounted ??= new Set();
  replayCtx.frameImageDataDirty ??= false;
}

function sampledOperation(op, frame) {
  return frame.replayCtx?.opSamplingColorOverride?.get(op) ?? op;
}

function replayBlackEdge(op, frame, kernels) {
  const sampling = sampledOperation(op, frame);
  const image = frame.read();
  try {
    kernels.applyBlackEdgeRecovery(image, sampling);
    frame.write(image);
  } catch (error) {
    kernels.log("[canvas-utils] blackEdgeRecovery replay skipped:", error && error.message);
  }
}

async function replaySampledEffect(op, frame, kernels) {
  const sampling = sampledOperation(op, frame);
  const image = frame.read();
  const mask = frame.mask(op);
  try {
    if (op.type === "edgeColorRestore") {
      frame.write(
        await kernels.applyEdgeColorRestore(
          image,
          sampling.targetColor,
          sampling.spillColor,
          sampling.tolerance,
          {
            mask,
            edgeRadius: sampling.edgeRadius,
            backgroundRadius: sampling.backgroundRadius,
          },
        ),
      );
    } else {
      frame.write(
        await kernels.applyChromaKeyClean(
          image,
          sampling.keyColor,
          sampling.fillColor,
          sampling.cleanStrength,
          sampling.edgeSoftness,
          { mask, despillStrength: sampling.despillStrength },
        ),
      );
    }
  } catch (error) {
    kernels.log("[canvas-utils] " + op.type + " replay skipped:", error && error.message);
  }
}

function withRetainedAlpha(image, preserve, apply) {
  if (!preserve) return apply();
  const { data } = image;
  const alpha = new Uint8Array(data.length / 4);
  for (let index = 0; index < alpha.length; index++) alpha[index] = data[index * 4 + 3];
  apply();
  for (let index = 0; index < alpha.length; index++) data[index * 4 + 3] = alpha[index];
}

/** Soften using the whole image, then keep only the pixels inside the selection. */
export function applyMaskedSoften(image, radius, mask, soften) {
  if (!mask) return soften(image, radius);
  const original = image.data.slice();
  soften(image, radius);
  for (let index = 0; index < mask.length; index++) {
    if (mask[index] === 255) continue;
    const offset = index * 4;
    for (let channel = 0; channel < 4; channel++) {
      image.data[offset + channel] = original[offset + channel];
    }
  }
}

function applyAdjustment(op, frame, kernels) {
  const image = frame.read();
  const mask = frame.mask(op);
  switch (op.type) {
    case "invert":
      kernels.applyInvert(image, kernels.resolveOpChannelMask(op), mask);
      break;
    case "brightnessContrast":
      kernels.applyBrightnessContrast(image, op.brightness ?? 0, op.contrast ?? 0, mask);
      break;
    case "hueSaturation":
      kernels.applyHueSaturation(image, op.hue ?? 0, op.saturation ?? 0, op.lightness ?? 0, mask);
      break;
    case "levels":
      kernels.applyLevels(
        image,
        op.inBlack ?? 0,
        op.inWhite ?? 255,
        op.gamma ?? 1,
        op.outBlack ?? 0,
        op.outWhite ?? 255,
        mask,
      );
      break;
    case "curves": {
      const points = (pairs) => (pairs ? pairs.map(([x, y]) => ({ x, y })) : null);
      kernels.applyCurves(
        image,
        points(op.rgb),
        points(op.r),
        points(op.g),
        points(op.b),
        points(op.a),
        points(op.l),
        mask,
      );
      break;
    }
    case "sharpen":
      withRetainedAlpha(image, op.preserveAlpha === true, () =>
        kernels.applySharpen(image, op.amount ?? 0, op.radius ?? 2, op.threshold ?? 0, mask),
      );
      break;
  }
  frame.write(image);
}

function replayLighting(op, frame, kernels) {
  const image = frame.read();
  const mask = frame.mask(op);
  const { width, height } = frame;
  if (op.type === "castShadow") {
    if (kernels.runShadowGenerator(image, op, width, height) === true) frame.write(image);
    return;
  }
  if (op.mask != null && mask == null) {
    // A project mask for another canvas must never apply lighting to the whole image.
    kernels.log(
      "[lighting] replay mask unusable: skip effect (fail-closed)",
      "got",
      op.mask.length,
      "expected",
      width * height,
    );
    return;
  }
  if (kernels.runLightingGenerator(image, op, width, height, mask) === true) frame.write(image);
}

function replaySelectionMove(op, frame, kernels) {
  const { ctx, width, height, originalSnapshot } = frame;
  const dx = Math.round(op.nox * width);
  const dy = Math.round(op.noy * height);
  const mask = frame.mask(op);
  if (mask == null) return;
  const bounds = kernels.computeMaskBounds(mask, width, height);
  if (bounds == null) return;
  kernels.moveSelectionRegion(
    ctx,
    mask,
    bounds,
    dx,
    dy,
    op.fillMode,
    op.fillColor,
    originalSnapshot,
    width,
    height,
  );
}

function replayTransform(op, frame, kernels) {
  const { ctx, width, height, originalSnapshot } = frame;
  kernels.composeSelectionMove(
    ctx,
    width,
    height,
    op.nox * width,
    op.noy * height,
    op.rotation ?? 0,
    op.scaleX ?? op.scale ?? 1,
    op.scaleY ?? op.scale ?? 1,
    op.pivotNx ?? 0.5,
    op.pivotNy ?? 0.5,
    frame.mask(op),
    op.fillColor ?? "transparent",
    op.fillMode ?? "brush",
    originalSnapshot,
  );
}

async function replayImagePlacement(op, frame, kernels, resolveImage) {
  const rect = kernels.computePlaceImageRect(op, frame.width, frame.height);
  if (rect == null) {
    kernels.log("[canvas-utils] replayOperations: placeImage rect invalid, skipping op seq=", op.seq);
    return;
  }
  const image = await resolveImage(frame.resources, op.ref);
  if (image == null) {
    kernels.warn("[canvas-utils] replayOperations: op-replay-resource-missing placeImage ref=" + op.ref);
    return;
  }
  kernels.drawImageIntoRect(frame.ctx, image, rect);
}

/** Bind existing rendering kernels to ordered replay of saved editor operations. */
export function createPixelReplayer(kernels) {
  const resolveImage = createImageResourceReader(kernels.resolveResourceRef, kernels.decodeImage);
  const smartKernels = {
    floodFill: kernels.runSmartFloodFill,
    parseColor: kernels.parseFillColor,
  };

  return async function replayOperations(ctx, width, height, operations, options) {
    const {
      initialSnapshot = null,
      originalSnapshot = null,
      replayCtx = null,
      onOpApplied,
      resources = null,
      scratch,
    } = normalizeOptions(options);
    if (replayCtx?.smartMatch === true) prepareSmartReplay(replayCtx, initialSnapshot);
    const reusable = scratch != null && typeof scratch === "object" ? scratch : null;
    const strokeBuffer = createStrokeBuffer(reusable, width, height, kernels.createOffscreenCanvas);
    const frame = {
      ctx,
      width,
      height,
      initialSnapshot,
      originalSnapshot,
      replayCtx,
      resources,
      strokeBuffer,
      mask: (op) => resolveMask(op, replayCtx, width * height, kernels.log),
      read: () => ctx.getImageData(0, 0, width, height),
      write: (image) => ctx.putImageData(image, 0, 0),
    };
    for (let index = 0; index < operations.length; index++) {
      const op = operations[index];
      if (replayCtx?.smartMatch === true) {
        const result = kernels.trySmartReplayOp(op, ctx, width, height, replayCtx, smartKernels);
        if (result === "handled") replayCtx.frameImageDataDirty = true;
        if (result === "handled" || result === "skipped") continue;
      }

      switch (op.type) {
        case "floodFill":
          await replayFloodFill(op, frame, kernels);
          break;
        case "rectFill":
          replayShape(op, "rect", frame, kernels);
          break;
        case "ellipseFill":
          replayShape(op, "ellipse", frame, kernels);
          break;
        case "brushStroke":
          replayBrush(op, frame, kernels);
          break;
        case "eraserStroke":
          replayEraser(op, frame, kernels);
          break;
        case "soften":
        case "edgeSoften":
        case "despill": {
          const image = frame.read();
          if (op.type === "soften")
            withRetainedAlpha(image, op.preserveAlpha === true, () =>
              applyMaskedSoften(image, op.radius, frame.mask(op), kernels.applySoften),
            );
          else if (op.type === "edgeSoften") kernels.applyEdgeSoften(image, op.radius);
          else kernels.applyDespill(image, op);
          frame.write(image);
          break;
        }
        case "blackEdgeRecovery":
          replayBlackEdge(op, frame, kernels);
          break;
        case "edgeColorRestore":
        case "chromaKeyClean":
          await replaySampledEffect(op, frame, kernels);
          break;
        case "invert":
        case "brightnessContrast":
        case "hueSaturation":
        case "levels":
        case "curves":
        case "sharpen":
          applyAdjustment(op, frame, kernels);
          break;
        case "lighting":
        case "castShadow":
          replayLighting(op, frame, kernels);
          break;
        case "selectionMove":
          replaySelectionMove(op, frame, kernels);
          break;
        case "transform":
          replayTransform(op, frame, kernels);
          break;
        case "placeImage":
          await replayImagePlacement(op, frame, kernels, resolveImage);
          break;
        default:
          kernels.log("[canvas-utils] replayOperations: unknown op type", op.type);
      }
      if (replayCtx?.smartMatch === true) replayCtx.frameImageDataDirty = true;
      if (typeof onOpApplied === "function") onOpApplied(op);
    }
    strokeBuffer.save();
  };
}

export function opsNeedOriginalSnapshot(operations) {
  if (!Array.isArray(operations)) return false;
  return operations.some(
    (op) =>
      (op?.type === "eraserStroke" && op.restoreTarget === "original") ||
      ((op?.type === "selectionMove" || op?.type === "transform") && op.fillMode === "original"),
  );
}
