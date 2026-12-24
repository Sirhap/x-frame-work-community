function paddedExtent(cells, cellSize, padding) {
  return cells * cellSize + (cells - 1) * padding;
}

function nextPowerOfTwo(size) {
  let result = 1;
  while (result < size) result *= 2;
  return result;
}

export function maxCellsPerSide(limit, cellSize, padding) {
  return cellSize <= 0 ? 1 : Math.max(1, Math.floor((limit + padding) / (cellSize + padding)));
}

/** Estimate the pagination and dimensions using the same options as the ZIP exporter. */
export function estimateAtlasLayout(frameCount, frameWidth, frameHeight, options) {
  if (frameCount <= 0 || frameWidth <= 0 || frameHeight <= 0) {
    return {
      sheetW: 0,
      sheetH: 0,
      columns: 0,
      rows: 0,
      pageCount: 0,
      pageCols: 0,
      pageRows: 0,
      effectiveMaxSize: 0,
    };
  }
  const { browserMax, maxSize, pot, columns: requestedColumns } = options || {};
  const padding = Math.max(0, options?.padding || 0);
  if (typeof browserMax !== "number" || browserMax <= 0) {
    throw new Error("estimateLayout: options.browserMax is required and must be a positive number");
  }
  const effectiveMaxSize = Math.min(maxSize > 0 ? maxSize : browserMax, browserMax);
  const columns = Math.max(
    1,
    Math.min(
      requestedColumns == null || requestedColumns <= 0 ? Math.ceil(Math.sqrt(frameCount)) : requestedColumns,
      frameCount,
    ),
  );
  const rows = Math.ceil(frameCount / columns);
  const pageCols = Math.max(1, Math.min(columns, maxCellsPerSide(effectiveMaxSize, frameWidth, padding)));
  const pageRows = maxCellsPerSide(effectiveMaxSize, frameHeight, padding);
  const pageCount = Math.ceil(frameCount / (pageCols * pageRows));
  const firstPageRows = Math.max(1, Math.min(pageRows, Math.ceil(frameCount / pageCols)));
  const width = paddedExtent(pageCols, frameWidth, padding);
  const height = paddedExtent(firstPageRows, frameHeight, padding);
  return {
    sheetW: pot === true ? nextPowerOfTwo(width) : width,
    sheetH: pot === true ? nextPowerOfTwo(height) : height,
    columns,
    rows,
    pageCount,
    pageCols,
    pageRows,
    effectiveMaxSize,
  };
}

export function summarizeAtlasCapacity(frameCount, frameWidth, frameHeight, options) {
  const { pageCount, pageCols, pageRows } = estimateAtlasLayout(frameCount, frameWidth, frameHeight, options);
  if (pageCount === 0 || pageCols === 0 || pageRows === 0) return null;
  const framesPerPage = pageCols * pageRows;
  return {
    pageCount,
    framesPerPage,
    utilizationRatio: Math.min(1, frameCount / (framesPerPage * pageCount)),
  };
}

/** Materialize atlas pages in workset order, keeping the exact rectangle for each sprite. */
export function planAtlasPages(frameCount, frameWidth, frameHeight, options) {
  const { columns, rows, pageCount, pageCols, pageRows, effectiveMaxSize } = estimateAtlasLayout(
    frameCount,
    frameWidth,
    frameHeight,
    options,
  );
  const padding = Math.max(0, options?.padding || 0);
  const framesPerPage = pageCols * pageRows;
  const pages = [];
  for (let page = 0; page < pageCount; page++) {
    const firstIndex = page * framesPerPage;
    const count = Math.min(frameCount, firstIndex + framesPerPage) - firstIndex;
    if (count <= 0) continue;
    const cols = Math.min(pageCols, count);
    const rowCount = Math.max(1, Math.ceil(count / cols));
    const frames = [];
    for (let slot = 0; slot < count; slot++) {
      frames.push({
        index: firstIndex + slot,
        x: (slot % cols) * (frameWidth + padding),
        y: Math.floor(slot / cols) * (frameHeight + padding),
      });
    }
    const width = paddedExtent(cols, frameWidth, padding);
    const height = paddedExtent(rowCount, frameHeight, padding);
    pages.push({
      sheetW: options?.pot === true ? nextPowerOfTwo(width) : width,
      sheetH: options?.pot === true ? nextPowerOfTwo(height) : height,
      frames,
    });
  }
  return { pages, columns, rows, pageCols, pageRows, effectiveMaxSize };
}

/** Rank page sizes by browser safety tier, page count, occupied area and then dimensions. */
export function recommendAtlasPageSize(frameWidth, frameHeight, frameCount, options) {
  if (frameWidth <= 0 || frameHeight <= 0 || frameCount <= 0) return null;
  const { browserMax, pot } = options || {};
  if (typeof browserMax !== "number" || browserMax <= 0) {
    throw new Error("computeBestMaxSize: options.browserMax is required and must be a positive number");
  }
  const padding = Math.max(0, options?.padding || 0);
  const candidates = [];
  for (const size of [1024, 2048, 4096, 8192]) {
    if (size > browserMax) continue;
    const stats = estimateAtlasLayout(frameCount, frameWidth, frameHeight, {
      browserMax,
      maxSize: size,
      padding,
      pot,
    });
    if (stats.pageCount === 0 || stats.pageCols === 0 || stats.pageRows === 0) continue;
    const fullPages = stats.pageCount - 1;
    const framesOnLastPage = frameCount - fullPages * stats.pageCols * stats.pageRows;
    const cols = Math.max(1, Math.min(stats.pageCols, framesOnLastPage));
    const rows = Math.max(1, Math.ceil(framesOnLastPage / cols));
    const width = paddedExtent(cols, frameWidth, padding);
    const height = paddedExtent(rows, frameHeight, padding);
    const lastPageArea = pot === true ? nextPowerOfTwo(width) * nextPowerOfTwo(height) : width * height;
    candidates.push({
      size,
      tier: size <= 2048 ? 0 : size <= 4096 ? 1 : 2,
      pages: stats.pageCount,
      area: fullPages * stats.sheetW * stats.sheetH + lastPageArea,
    });
  }
  candidates.sort((a, b) => a.tier - b.tier || a.pages - b.pages || a.area - b.area || a.size - b.size);
  return candidates[0]?.size ?? null;
}
