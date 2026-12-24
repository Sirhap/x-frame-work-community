import { replayShape } from "./editor-replay-drawing.mjs";
import { applyBlackEdgeRecovery } from "./black-edge-recovery.mjs";
import {
  composeSelectionMove,
  computeMaskBounds,
  moveSelectionRegion,
} from "./editor-selection-transform.mjs";
import { createChromaKeyCleanup } from "./editor-chroma-key.mjs";
import { createPixelReplayer } from "./editor-pixel-replay.mjs";
import { replayFloodFill } from "./editor-replay-color.mjs";
import * as drawingKernels from "./editor-drawing-kernels.mjs";
import {
  applyBrightnessContrast,
  applyCurves,
  applyHueSaturation,
  applyLevels,
} from "./editor-tonal-adjustments.mjs";
import { applyLighting, applyShadow } from "../assets/local-lighting.js";
import {
  callFloodFillDespill_sync,
  despillImageData,
  restoreEdgeColors,
  sharpenImageData,
  softenEdgeImageData,
  softenImageData,
} from "./pixel-operations.mjs";
import { compositeProjectLayers, lookupProjectBlob } from "./project-layer-composite.mjs";

const supported = new Set([
  "floodFill",
  "despill",
  "soften",
  "edgeSoften",
  "sharpen",
  "invert",
  "placeImage",
  "edgeColorRestore",
  "blackEdgeRecovery",
  "chromaKeyClean",
  "brightnessContrast",
  "hueSaturation",
  "levels",
  "curves",
  "lighting",
  "castShadow",
  "rectFill",
  "ellipseFill",
  "brushStroke",
  "eraserStroke",
  "selectionMove",
  "transform",
]);

function parseFillColor(color) {
  if (color === "transparent") return [0, 0, 0, 0];
  if (color.startsWith("rgba(")) {
    const [r, g, b, a] = color.slice(5, -1).split(",");
    return [parseInt(r), parseInt(g), parseInt(b), Math.round(255 * parseFloat(a))];
  }
  const hex = color.replace("#", "");
  return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16), 255];
}

async function loadResourceImage(blob) {
  const image = new Image();
  const url = URL.createObjectURL(blob);
  try {
    image.src = url;
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function placeImageRect({ nx, ny, nw, nh }, width, height) {
  if (![nx, ny, nw, nh].every(Number.isFinite) || Math.abs(nw) < 0.000001 || Math.abs(nh) < 0.000001)
    return null;
  return { x: nx * width, y: ny * height, w: nw * width, h: nh * height };
}

function drawImageIntoRect(ctx, image, { x, y, w, h }) {
  if (Math.abs(w) < 0.001 || Math.abs(h) < 0.001) return;
  ctx.save();
  try {
    ctx.translate(x, y);
    ctx.scale(w < 0 ? -1 : 1, h < 0 ? -1 : 1);
    ctx.drawImage(image, 0, 0, Math.abs(w), Math.abs(h));
  } finally {
    ctx.restore();
  }
}

function invertPixels({ data }, { rgb, alpha }, mask) {
  for (let pixel = 0, offset = 0; offset < data.length; pixel++, offset += 4) {
    if (mask != null && mask[pixel] !== 255) continue;
    if (rgb && data[offset + 3] !== 0) {
      for (let channel = 0; channel < 3; channel++) data[offset + channel] = 255 - data[offset + channel];
    }
    if (alpha) data[offset + 3] = 255 - data[offset + 3];
  }
}

function applyEdgeColorRestore(imageData, targetColor, spillColor, tolerance, options) {
  const normalized = { ...options };
  if (options.edgeRadius != null) normalized.edgeRadius = Math.max(0, Math.min(8, options.edgeRadius | 0));
  if (options.backgroundRadius != null) {
    normalized.backgroundRadius = Math.max(10, Math.min(80, options.backgroundRadius | 0));
  }
  return restoreEdgeColors(imageData, targetColor, spillColor, tolerance, normalized);
}

const applyChromaKeyClean = createChromaKeyCleanup({
  parseFillColor,
  applyMainBandDespill(image, { refColor, strength }) {
    despillImageData(image, { refColor, strength });
  },
});

/** Render the same color-key operation used when an archived frame is replayed. */
export function renderEditorChromaKey(image, operation) {
  const { keyColor, fillColor, cleanStrength, edgeSoftness, mask, despillStrength } = operation;
  return applyChromaKeyClean(image, keyColor, fillColor, cleanStrength, edgeSoftness, { mask, despillStrength });
}

/** Render a color recovery preview; the kernel edits RGB in place so the source frame stays untouched. */
export function renderEditorBlackEdge(image, operation) {
  const { targetColor, spillColor, strength } = operation;
  const copy = new ImageData(new Uint8ClampedArray(image.data), image.width, image.height);
  applyBlackEdgeRecovery(copy, { targetColor, spillColor, strength });
  return copy;
}

/** Render an edge restore preview with the same clamping that archived replay applies. */
export function renderEditorEdgeRestore(image, operation) {
  const { targetColor, spillColor, tolerance, edgeRadius, backgroundRadius, mask } = operation;
  return applyEdgeColorRestore(image, targetColor, spillColor, tolerance, {
    mask,
    edgeRadius,
    backgroundRadius,
  });
}

function runPixelGenerator(generator) {
  let step = generator.next();
  while (!step.done) step = generator.next();
  return step.value === true;
}

const sampledColorKernels = {
  parseFillColor,
  resolveOpChannelMask: (op) =>
    op.channelMask
      ? {
          rgb: Boolean(op.channelMask.rgb),
          alpha: Boolean(op.channelMask.alpha),
        }
      : { rgb: true, alpha: true },
  runFloodFill(ctx, x, y, color, tolerance, width, height, mask, options) {
    const result = callFloodFillDespill_sync(
      ctx.getImageData(0, 0, width, height),
      x,
      y,
      tolerance,
      color,
      width,
      height,
      { ...options, mask },
    );
    ctx.putImageData(result, 0, 0);
  },
};

function editorFrame(ctx) {
  const { width, height } = ctx.canvas;
  return { ctx, width, height, mask: (op) => op.mask ?? null };
}

/**
 * Apply a new fill to the active layer with the same record used for archive replay.
 * @param {CanvasRenderingContext2D} ctx
 * @param {{nx: number, ny: number, fillColor: string, tolerance: number, blendMode: string, mask?: Uint8Array}} operation
 */
export function applyEditorFloodFill(ctx, operation) {
  replayFloodFill(operation, editorFrame(ctx), sampledColorKernels);
}

/** Render a new shape with the same geometry and channel rules as project replay. */
export function applyEditorShape(ctx, operation, strokeBuffer) {
  const kind = operation.type === "rectFill" ? "rect" : "ellipse";
  replayShape(operation, kind, { ...editorFrame(ctx), strokeBuffer }, {
    ...drawingKernels,
    parseFillColor,
    resolveOpChannelMask: sampledColorKernels.resolveOpChannelMask,
  });
}

const replayOperations = createPixelReplayer({
  ...drawingKernels,
  ...sampledColorKernels,
  composeSelectionMove,
  computeMaskBounds,
  moveSelectionRegion,
  applySoften: softenImageData,
  applyEdgeSoften: softenEdgeImageData,
  applyDespill: despillImageData,
  applySharpen: sharpenImageData,
  applyInvert: invertPixels,
  applyChromaKeyClean,
  applyEdgeColorRestore,
  applyBlackEdgeRecovery,
  applyBrightnessContrast,
  applyHueSaturation,
  applyLevels,
  applyCurves,
  computePlaceImageRect: placeImageRect,
  decodeImage: loadResourceImage,
  drawImageIntoRect,
  resolveResourceRef: lookupProjectBlob,
  runLightingGenerator: (image, options, width, height, mask) =>
    runPixelGenerator(applyLighting(image, options, width, height, mask)),
  runShadowGenerator: (image, options, width, height) =>
    runPixelGenerator(applyShadow(image, options, width, height)),
  log: (...args) => console.debug(...args),
  warn: (...args) => console.warn(...args),
});

async function replayLayerPixels(canvas, operations, options) {
  for (const operation of operations) {
    if (!supported.has(operation?.type)) {
      throw new Error(`工程缺少编辑快照，当前无法重放操作：${operation?.type ?? "未知"}`);
    }
  }
  await replayOperations(canvas.getContext("2d"), canvas.width, canvas.height, operations, options);
}

/** Replay the saved layer stack or return independent composites for the requested groups. */
export function replayProjectFrame(
  canvas,
  operations,
  { registry, resources, sessionBoundarySeqs, layerGroups },
) {
  return compositeProjectLayers(canvas, {
    operations,
    registry,
    resources,
    sessionBoundarySeqs,
    layerGroups,
    replay: replayLayerPixels,
  });
}
