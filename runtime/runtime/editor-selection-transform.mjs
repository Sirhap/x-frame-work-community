import { downscaleStepwise, releaseCanvas, upscaleStepwise } from "./canvas-resize.mjs";

/** Initial fill for the area uncovered by a transform. */
export const DEFAULT_TRANSFORM_FILL_MODE = "brush";

function makeCanvas(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function copyPixel(destination, offset, source, sourceOffset = 0) {
  destination[offset] = source[sourceOffset];
  destination[offset + 1] = source[sourceOffset + 1];
  destination[offset + 2] = source[sourceOffset + 2];
  destination[offset + 3] = source[sourceOffset + 3];
}

/** Return the inclusive bounds of the fully selected mask pixels. */
export function computeMaskBounds(mask, width, height) {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (mask[y * width + x] !== 255) continue;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  return maxX < 0 ? null : { minX, minY, maxX, maxY };
}

function parseFillColor(color, transform = false) {
  if (color === "transparent" || (transform && color == null)) return [0, 0, 0, 0];
  if (typeof color === "string" && color.startsWith("rgba(")) {
    const [r, g, b, a] = color.slice(5, -1).split(",");
    return [parseInt(r, 10), parseInt(g, 10), parseInt(b, 10), Math.round(parseFloat(a) * 255)];
  }
  if (transform && typeof color === "string" && color.startsWith("rgb(")) {
    const [r, g, b] = color.slice(4, -1).split(",");
    return [parseInt(r, 10), parseInt(g, 10), parseInt(b, 10), 255];
  }
  const hex = color.replace("#", "");
  return [
    parseInt(hex.slice(0, 2), 16),
    parseInt(hex.slice(2, 4), 16),
    parseInt(hex.slice(4, 6), 16),
    transform && hex.length >= 8 ? parseInt(hex.slice(6, 8), 16) : 255,
  ];
}

/** Replace the selected source pixels after copying them into a new layer. */
export function backfillSelection(image, mask, fillColor) {
  if (mask.length !== image.width * image.height) throw new Error("选区尺寸与图层不一致");
  const rgba = parseFillColor(fillColor);
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 255) image.data.set(rgba, 4 * i);
  }
}

function fillSource(fillMode, fillColor, originalSnapshot, transform = false) {
  if (fillMode === "current") return {};
  if (fillMode === "original" && originalSnapshot) return { originalPixels: originalSnapshot.data };
  return { color: parseFillColor(fillColor, transform) };
}

/**
 * Restore the source area and copy selected pixels to an integer destination.
 * The operation clips only the destination and copies RGBA even when alpha is zero.
 */
export function moveSelectionRegion(
  ctx,
  mask,
  bounds,
  dx,
  dy,
  fillMode,
  fillColor,
  originalSnapshot,
  width,
  height,
) {
  const { minX, minY, maxX, maxY } = bounds;
  const regionWidth = maxX - minX + 1;
  const regionHeight = maxY - minY + 1;
  const region = ctx.getImageData(minX, minY, regionWidth, regionHeight);
  const selected = new Uint8ClampedArray(region.data);
  const { originalPixels, color } = fillSource(fillMode, fillColor, originalSnapshot);
  for (let y = 0; y < regionHeight; y++) {
    for (let x = 0; x < regionWidth; x++) {
      const maskIndex = (minY + y) * width + minX + x;
      if (mask[maskIndex] !== 255) continue;
      const offset = 4 * (y * regionWidth + x);
      if (originalPixels) copyPixel(region.data, offset, originalPixels, 4 * maskIndex);
      else if (color) copyPixel(region.data, offset, color);
    }
  }
  ctx.putImageData(region, minX, minY);

  const destX = minX + dx;
  const destY = minY + dy;
  const left = Math.max(0, destX);
  const top = Math.max(0, destY);
  const right = Math.min(width, destX + regionWidth);
  const bottom = Math.min(height, destY + regionHeight);
  if (left >= right || top >= bottom) return;
  const destination = ctx.getImageData(left, top, right - left, bottom - top);
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const sourceX = x - destX;
      const sourceY = y - destY;
      if (mask[(minY + sourceY) * width + minX + sourceX] !== 255) continue;
      const sourceOffset = 4 * (sourceY * regionWidth + sourceX);
      const destOffset = 4 * ((y - top) * destination.width + x - left);
      copyPixel(destination.data, destOffset, selected, sourceOffset);
    }
  }
  ctx.putImageData(destination, left, top);
}

function makeScaleStep(source, width, height, scaleX, scaleY) {
  const absX = Math.abs(scaleX);
  const absY = Math.abs(scaleY);
  const down = absX < 0.5 || absY < 0.5;
  const up = absX > 2 || absY > 2;
  if (!down && !up) return null;
  const xScale = up ? Math.min(absX, 4) : absX;
  const yScale = up ? Math.min(absY, 4) : absY;
  const midWidth = Math.max(1, Math.round(width * xScale));
  const midHeight = Math.max(1, Math.round(height * yScale));
  let canvas;
  if (down && !up) canvas = downscaleStepwise(source, width, height, midWidth, midHeight);
  else if (up && !down) canvas = upscaleStepwise(source, width, height, midWidth, midHeight);
  else {
    canvas = makeCanvas(midWidth, midHeight);
    const context = canvas.getContext("2d");
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(source, 0, 0, midWidth, midHeight);
  }
  return { canvas, xScale, yScale };
}

/** Render a raster or an object coverage marker with identical sampling. */
export function renderTransform(source, geometry) {
  const { width, height, offsetX, offsetY, rotation, scaleX, scaleY, pivotX, pivotY } = geometry;
  const output = makeCanvas(width, height);
  const context = output.getContext("2d");
  const scaled = makeScaleStep(source, width, height, scaleX, scaleY);
  const stepX = scaled?.xScale ?? 1;
  const stepY = scaled?.yScale ?? 1;
  try {
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.translate(pivotX + offsetX, pivotY - offsetY);
    context.rotate((rotation * Math.PI) / 180);
    context.scale(scaleX / stepX, scaleY / stepY);
    context.translate(-pivotX * stepX, -pivotY * stepY);
    context.drawImage(scaled?.canvas ?? source, 0, 0);
    return context.getImageData(0, 0, width, height).data;
  } finally {
    releaseCanvas(scaled?.canvas);
    releaseCanvas(output);
  }
}

/**
 * Transform both the pixels and an opaque coverage marker. Covered destination
 * pixels get the transformed RGBA, including transparent pixels inside the mask.
 * When returnMask is true the caller receives a 0/1 destination mask for subsequent edits.
 */
export function composeSelectionMove(
  ctx,
  width,
  height,
  offsetX,
  offsetY,
  rotation,
  scaleX,
  scaleY,
  pivotNx,
  pivotNy,
  mask,
  fillColor,
  fillMode,
  originalSnapshot,
  returnMask = false,
) {
  if (!ctx || width <= 0 || height <= 0 || Math.abs(scaleX) < 0.001 || Math.abs(scaleY) < 0.001) return;
  if (mask != null && mask.length !== width * height) return;

  const base = ctx.getImageData(0, 0, width, height);
  const content = makeCanvas(width, height);
  const coverage = makeCanvas(width, height);
  try {
    const contentCtx = content.getContext("2d");
    const coverageCtx = coverage.getContext("2d");
    if (mask) {
      const selected = new ImageData(width, height);
      const marker = new ImageData(width, height);
      for (let pixel = 0; pixel < mask.length; pixel++) {
        if (mask[pixel] !== 255) continue;
        const offset = 4 * pixel;
        copyPixel(selected.data, offset, base.data, offset);
        marker.data.fill(255, offset, offset + 4);
      }
      contentCtx.putImageData(selected, 0, 0);
      coverageCtx.putImageData(marker, 0, 0);
    } else {
      contentCtx.putImageData(base, 0, 0);
      coverageCtx.fillStyle = "#ffffff";
      coverageCtx.fillRect(0, 0, width, height);
    }

    const geometry = {
      width,
      height,
      offsetX,
      offsetY,
      rotation,
      scaleX,
      scaleY,
      pivotX: pivotNx * width,
      pivotY: pivotNy * height,
    };
    const pixels = renderTransform(content, geometry);
    const marker = renderTransform(coverage, geometry);
    const { originalPixels, color } = fillSource(fillMode, fillColor, originalSnapshot, true);
    for (let offset = 0; offset < base.data.length; offset += 4) {
      if (marker[offset + 3] > 0) {
        copyPixel(base.data, offset, pixels, offset);
      } else if (!mask || mask[offset / 4] === 255) {
        if (originalPixels) copyPixel(base.data, offset, originalPixels, offset);
        else if (color) copyPixel(base.data, offset, color);
      }
    }
    ctx.putImageData(base, 0, 0);
    if (returnMask) {
      const destination = new Uint8Array(width * height);
      for (let i = 0; i < destination.length; i++) destination[i] = marker[i * 4 + 3] > 0 ? 1 : 0;
      return destination;
    }
  } finally {
    releaseCanvas(content);
    releaseCanvas(coverage);
  }
}
