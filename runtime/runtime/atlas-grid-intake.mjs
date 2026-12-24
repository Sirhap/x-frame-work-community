import { atlasGrid, atlasCells } from "./atlas-grid-geometry.mjs";
export { atlasGrid, atlasCells };
import { alphaBoundingBox, maxTrimCellSize } from "./atlas-export.mjs";

function makeCanvas(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function isBlankCell(pixels, stride, x, y, width, height, threshold = 0) {
  const first = (y * stride + x) * 4;
  const alpha = pixels[first + 3];
  if (alpha <= threshold) {
    // Sprites often have a transparent gutter. A sample above the threshold
    // keeps the tile, but dropping it still requires checking every pixel.
    const center = ((y + Math.floor(height / 2)) * stride + x + Math.floor(width / 2)) * 4;
    if (pixels[center + 3] > threshold) return false;
    for (let row = 0, start = first + 3; row < height; row++, start += stride * 4) {
      for (let offset = start, end = start + width * 4; offset < end; offset += 4) {
        if (pixels[offset] > threshold) return false;
      }
    }
    return true;
  }
  for (let row = y; row < y + height; row++) {
    for (let col = x; col < x + width; col++) {
      const offset = (row * stride + col) * 4;
      if (pixels[offset + 3] !== alpha) return false;
      if (
        pixels[offset] !== pixels[first] ||
        pixels[offset + 1] !== pixels[first + 1] ||
        pixels[offset + 2] !== pixels[first + 2]
      )
        return false;
    }
  }
  return true;
}

function binaryAtlasBounds(pixels, stride, cellX, cellY, width, height) {
  if (!Number.isInteger(cellX) || !Number.isInteger(cellY)) return null;
  const x = Math.max(0, cellX);
  const y = Math.max(0, cellY);
  let left = x + width;
  let top = y + height;
  let right = x - 1;
  let bottom = y - 1;
  for (let row = y; row < y + height; row++) {
    let offset = (row * stride + x) * 4 + 3;
    for (let col = x; col < x + width; col++, offset += 4) {
      const alpha = pixels[offset];
      if (alpha === 0) continue;
      // Skipping the tile readback can change semi-transparent RGB by one
      // during the second Canvas2D draw. Keep that path byte-for-byte intact.
      if (alpha !== 255) return null;
      if (col < left) left = col;
      if (col > right) right = col;
      if (row < top) top = row;
      bottom = row;
    }
  }
  if (right < left) return null;
  return { x: left - cellX, y: top - cellY, w: right - left + 1, h: bottom - top + 1 };
}

function trimAtlasFrames(frames) {
  const rectangles = frames.map(({ canvas, trimBounds }) => trimBounds ?? alphaBoundingBox(canvas));
  const size = maxTrimCellSize(rectangles);
  // If every kept tile is transparent, retain their original cell size.
  if (!size) return frames;
  const { cellW, cellH } = size;
  return frames.map(({ canvas, index }, frameIndex) => {
    const bounds = rectangles[frameIndex];
    if (bounds?.w === canvas.width && bounds.h === canvas.height) return { canvas, index };
    const trimmed = makeCanvas(cellW, cellH);
    if (bounds) {
      const { x, y, w, h } = bounds;
      const destX = Math.floor((cellW - w) / 2);
      const destY = Math.floor((cellH - h) / 2);
      trimmed.getContext("2d").drawImage(canvas, x, y, w, h, destX, destY, w, h);
    }
    canvas.width = 0;
    canvas.height = 0;
    return { canvas: trimmed, index };
  });
}

/** Shared geometry for the live preview and extraction, in the first sheet's pixel space. */
function sliceAtlasSource(source, options, grid, sourceIndex) {
  const { dropEmpty, keepPartial } = options;
  const { rows, cols, cellWidth, cellHeight } = grid;
  const { width, height } = source;

  const pixels = dropEmpty ? source.getContext("2d").getImageData(0, 0, width, height).data : null;
  const frames = [];
  for (const { index, cellX, cellY } of atlasCells(grid, options)) {
    const srcX = Math.max(0, cellX);
    const srcY = Math.max(0, cellY);
    const clippedWidth = Math.min(width, cellX + cellWidth) - srcX;
    const clippedHeight = Math.min(height, cellY + cellHeight) - srcY;
    if (clippedWidth <= 0 || clippedHeight <= 0) continue;
    if (!keepPartial && (clippedWidth !== cellWidth || clippedHeight !== cellHeight)) continue;
    if (pixels && isBlankCell(pixels, width, srcX, srcY, clippedWidth, clippedHeight, options.trimThreshold))
      continue;

    // Keep the nominal tile dimensions and preserve the intersection's position in the tile.
    const canvas = makeCanvas(cellWidth, cellHeight);
    canvas
      .getContext("2d")
      .drawImage(
        source,
        srcX,
        srcY,
        clippedWidth,
        clippedHeight,
        srcX - cellX,
        srcY - cellY,
        clippedWidth,
        clippedHeight,
      );
    const frame = { canvas, index: sourceIndex * rows * cols + index };
    // Reuse the sheet read for blank detection; don't allocate a whole RGBA
    // sheet when blank filtering is off.
    if (pixels && options.trimEdges) {
      const bounds = binaryAtlasBounds(pixels, width, cellX, cellY, clippedWidth, clippedHeight);
      if (bounds) frame.trimBounds = bounds;
    }
    frames.push(frame);
  }
  return frames;
}

/** Slice sources in import order, using the first source's cell dimensions for the entire group. */
export function sliceAtlasGrid(sources, options) {
  if (!sources.length) return [];
  const grid = atlasGrid(sources[0], options);
  if (grid.cellWidth <= 0 || grid.cellHeight <= 0) return [];
  const frames = sources.flatMap((source, index) => sliceAtlasSource(source, options, grid, index));
  return options.trimEdges ? trimAtlasFrames(frames) : frames;
}
