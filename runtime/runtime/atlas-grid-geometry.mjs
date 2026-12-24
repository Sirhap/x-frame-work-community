export function atlasGrid(source, options) {
  const { padH, padV, borderTop, borderBottom, borderLeft, borderRight } = options;
  const rows = Math.max(1, Math.min(64, Math.round(options.rows) || 1));
  const cols = Math.max(1, Math.min(64, Math.round(options.cols) || 1));
  const { width, height } = source;
  const cellWidth = Math.floor((width - borderLeft - borderRight - padH * (cols - 1)) / cols);
  const cellHeight = Math.floor((height - borderTop - borderBottom - padV * (rows - 1)) / rows);
  return { rows, cols, cellWidth, cellHeight };
}

/** Generate cells in playback order; clipping and blank-frame policy are applied only at extraction. */
export function* atlasCells(grid, options) {
  const { padH, padV, borderTop, borderLeft, offsetX, offsetY, columnFirst } = options;
  const { rows, cols, cellWidth, cellHeight } = grid;
  if (cellWidth <= 0 || cellHeight <= 0) return;
  for (let index = 0; index < rows * cols; index++) {
    const row = columnFirst ? index % rows : Math.floor(index / cols);
    const col = columnFirst ? Math.floor(index / rows) : index % cols;
    const cellX = borderLeft + offsetX + col * (cellWidth + padH);
    const cellY = borderTop + offsetY + row * (cellHeight + padV);
    yield { index, cellX, cellY };
  }
}
