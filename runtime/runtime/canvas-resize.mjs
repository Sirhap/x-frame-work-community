import { computeFitGeometry } from "../assets/local-fit-geometry.js";

function createCanvas(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

export function canvasToBlob(canvas, type = "image/png") {
  if (!canvas?.width || !canvas.height) return Promise.resolve(null);
  return new Promise((resolve) => canvas.toBlob(resolve, type));
}

export function releaseCanvas(canvas) {
  if (!canvas) return;
  try {
    canvas.width = 0;
    canvas.height = 0;
  } catch {
    // Some callers can supply an image with read-only dimensions.
  }
}

export function applyCanvasFlip(context, width, height, flipX, flipY) {
  if (flipX) {
    context.translate(width, 0);
    context.scale(-1, 1);
  }
  if (flipY) {
    context.translate(0, height);
    context.scale(1, -1);
  }
}

function flipCanvas(source, width, height, { flipX, flipY }) {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext("2d");
  context.save();
  applyCanvasFlip(context, width, height, flipX, flipY);
  context.drawImage(source, 0, 0);
  context.restore();
  return canvas;
}

function drawScaled(source, width, height, algorithm) {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext("2d");
  context.imageSmoothingEnabled = algorithm !== "pixel";
  if (context.imageSmoothingEnabled) context.imageSmoothingQuality = "high";
  context.drawImage(source, 0, 0, width, height);
  return canvas;
}

export function upscaleStepwise(source, sourceWidth, sourceHeight, width, height) {
  let current = source;
  while (2 * sourceWidth < width || 2 * sourceHeight < height) {
    sourceWidth = Math.min(2 * sourceWidth, width);
    sourceHeight = Math.min(2 * sourceHeight, height);
    const next = drawScaled(current, sourceWidth, sourceHeight, "smooth");
    if (current !== source) releaseCanvas(current);
    current = next;
  }
  if (sourceWidth === width && sourceHeight === height) {
    return current === source ? document.createElement("canvas") : current;
  }
  const result = drawScaled(current, width, height, "smooth");
  if (current !== source) releaseCanvas(current);
  return result;
}

export function downscaleStepwise(source, sourceWidth, sourceHeight, width, height) {
  let current = source;
  while (sourceWidth / 2 > width || sourceHeight / 2 > height) {
    sourceWidth = Math.max(Math.round(sourceWidth / 2), width);
    sourceHeight = Math.max(Math.round(sourceHeight / 2), height);
    current = drawScaled(current, sourceWidth, sourceHeight, "smooth");
  }
  if (sourceWidth === width && sourceHeight === height) {
    return current === source ? document.createElement("canvas") : current;
  }
  return drawScaled(current, width, height, "smooth");
}

function resample(source, sourceWidth, sourceHeight, width, height, algorithm) {
  if (algorithm === "smooth") {
    if (width < sourceWidth || height < sourceHeight) {
      return downscaleStepwise(source, sourceWidth, sourceHeight, width, height);
    }
    if (width > sourceWidth || height > sourceHeight) {
      return upscaleStepwise(source, sourceWidth, sourceHeight, width, height);
    }
  }
  return drawScaled(source, width, height, algorithm);
}

function fitRect(sourceWidth, sourceHeight, width, height, options) {
  return computeFitGeometry(sourceWidth, sourceHeight, width, height, {
    mode: "fit",
    scale: options?.scale,
    scaleX: options?.scaleX,
    scaleY: options?.scaleY,
    offsetX: options?.offset?.x,
    offsetY: options?.offset?.y,
  });
}

function fillSolidMargins(context, { ox, oy, drawW, drawH }, width, height, color) {
  context.fillStyle = color || "#00C800";
  if (oy > 0) context.fillRect(0, 0, width, oy);
  if (oy + drawH < height) context.fillRect(0, oy + drawH, width, height - oy - drawH);
  if (ox > 0) context.fillRect(0, oy, ox, drawH);
  if (ox + drawW < width) context.fillRect(ox + drawW, oy, width - ox - drawW, drawH);
}

function fillEdgeMargins(context, source, { ox, oy, drawW, drawH }, width, height) {
  const raster = source.tagName === "CANVAS" ? source : drawScaled(source, drawW, drawH, "smooth");
  const { data } = raster.getContext("2d").getImageData(0, 0, drawW, drawH);
  const right = ox + drawW;
  const bottom = oy + drawH;
  function setColor(x, y) {
    const index = (y * drawW + x) * 4;
    context.fillStyle = `rgba(${data[index]},${data[index + 1]},${data[index + 2]},${data[index + 3] / 255})`;
  }
  function fillRows(startY, endY, sourceY) {
    for (let y = startY; y < endY; y++) {
      for (let x = ox; x < right && x < width; x++) {
        setColor(x - ox, sourceY);
        context.fillRect(x, y, 1, 1);
      }
    }
  }
  function fillColumns(startX, endX, sourceX) {
    if (startX >= endX) return;
    for (let y = oy; y < bottom && y < height; y++) {
      setColor(sourceX, y - oy);
      for (let x = startX; x < endX; x++) context.fillRect(x, y, 1, 1);
    }
  }
  function fillCorner(x, y, cornerWidth, cornerHeight, sourceX, sourceY) {
    if (cornerWidth <= 0 || cornerHeight <= 0) return;
    setColor(sourceX, sourceY);
    context.fillRect(x, y, cornerWidth, cornerHeight);
  }
  fillRows(0, oy, 0);
  fillRows(bottom, height, drawH - 1);
  fillColumns(0, ox, 0);
  fillColumns(right, width, drawW - 1);
  fillCorner(0, 0, ox, oy, 0, 0);
  fillCorner(right, 0, width - right, oy, drawW - 1, 0);
  fillCorner(0, bottom, ox, height - bottom, 0, drawH - 1);
  fillCorner(right, bottom, width - right, height - bottom, drawW - 1, drawH - 1);
}

function drawFit(context, source, rect, width, height, options) {
  const { ox, oy, drawW, drawH } = rect;
  const fill = options?.fill;
  const strategy = fill?.strategy || "solid";
  const hasMargins = ox > 0 || oy > 0 || ox + drawW < width || oy + drawH < height;
  if (hasMargins && strategy === "solid") {
    fillSolidMargins(context, rect, width, height, fill?.color);
  }
  context.drawImage(source, ox, oy, drawW, drawH);
  if (hasMargins && strategy === "edge") fillEdgeMargins(context, source, rect, width, height);
}

function imageSize(source) {
  return [source.naturalWidth || source.width, source.naturalHeight || source.height];
}

/** Draw a refit preview into the caller's existing context. The caller owns its transform. */
export function drawResizedImage(context, source, width, height, algorithm, options) {
  if (!context || !source || typeof document === "undefined" || !(width > 0 && height > 0)) {
    return false;
  }
  const [sourceWidth, sourceHeight] = imageSize(source);
  if (!(sourceWidth > 0 && sourceHeight > 0)) return false;
  context.clearRect(0, 0, width, height);
  if ((options?.mode || "stretch") === "stretch") {
    const scaled = resample(source, sourceWidth, sourceHeight, width, height, algorithm);
    context.drawImage(scaled, 0, 0);
    releaseCanvas(scaled);
    return true;
  }
  const rect = fitRect(sourceWidth, sourceHeight, width, height, options);
  if (!(rect.drawW > 0 && rect.drawH > 0)) return false;
  const scaled =
    rect.drawW === sourceWidth && rect.drawH === sourceHeight
      ? source
      : resample(source, sourceWidth, sourceHeight, rect.drawW, rect.drawH, algorithm);
  drawFit(context, scaled, rect, width, height, options);
  if (scaled !== source) releaseCanvas(scaled);
  return true;
}

/** Produce a standalone canvas for export or an image preview. */
export function resizeImageToCanvas(source, width, height, algorithm, options) {
  if (!source || typeof document === "undefined" || !(width > 0 && height > 0)) return null;
  const [sourceWidth, sourceHeight] = imageSize(source);
  if (!(sourceWidth > 0 && sourceHeight > 0)) return null;
  let canvas;
  if ((options?.mode || "stretch") === "stretch") {
    canvas = resample(source, sourceWidth, sourceHeight, width, height, algorithm);
  } else {
    canvas = createCanvas(width, height);
    const context = canvas.getContext("2d");
    if (!context) return null;
    if (!drawResizedImage(context, source, width, height, algorithm, options)) {
      releaseCanvas(canvas);
      return null;
    }
  }
  if (!options?.flipX && !options?.flipY) return canvas;
  const flipped = flipCanvas(canvas, width, height, options);
  releaseCanvas(canvas);
  return flipped;
}

/** Resize an encoded frame, keeping the original blob for an unchanged stretch. */
export async function resizeImageToBlob(blob, width, height, algorithm, options, decodeImage) {
  const source = await decodeImage(blob);
  const { naturalWidth, naturalHeight } = source;
  const needsFlip = options?.flipX || options?.flipY;
  if ((options?.mode || "stretch") === "stretch") {
    if (!needsFlip && width === naturalWidth && height === naturalHeight) return blob;
    const scaled = resample(source, naturalWidth, naturalHeight, width, height, algorithm);
    const result = needsFlip ? flipCanvas(scaled, width, height, options) : scaled;
    const output = await canvasToBlob(result);
    releaseCanvas(scaled);
    if (result !== scaled) releaseCanvas(result);
    return output;
  }
  const rect = fitRect(naturalWidth, naturalHeight, width, height, options);
  const scaled =
    rect.drawW === naturalWidth && rect.drawH === naturalHeight
      ? source
      : resample(source, naturalWidth, naturalHeight, rect.drawW, rect.drawH, algorithm);
  const canvas = createCanvas(width, height);
  drawFit(canvas.getContext("2d"), scaled, rect, width, height, options);
  const result = needsFlip ? flipCanvas(canvas, width, height, options) : canvas;
  const output = await canvasToBlob(result);
  if (scaled !== source) releaseCanvas(scaled);
  if (result !== canvas) releaseCanvas(canvas);
  releaseCanvas(result);
  return output;
}
