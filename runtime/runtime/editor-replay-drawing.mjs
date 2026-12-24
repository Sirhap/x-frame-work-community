function shapeGeometry(op, kind, frame) {
  const { width, height, replayCtx } = frame;
  const override = replayCtx?.opCoordOverride?.get(op);
  if (override?.kind === "rectEllipse") {
    const { cx, cy, w, h } = override;
    return kind === "rect" ? { x: cx - w / 2, y: cy - h / 2, w, h } : { cx, cy, rx: w / 2, ry: h / 2 };
  }
  if (kind === "rect") return { x: op.nx * width, y: op.ny * height, w: op.nw * width, h: op.nh * height };
  return { cx: op.ncx * width, cy: op.ncy * height, rx: op.nrx * width, ry: op.nry * height };
}

function clearMaskedRegion(frame, mask, left, top, right, bottom, contains) {
  const { ctx, width } = frame;
  if (left >= right || top >= bottom) return;
  const regionWidth = right - left;
  const image = ctx.getImageData(left, top, regionWidth, bottom - top);
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      if (mask[y * width + x] !== 255 || (contains && !contains(x, y))) continue;
      const offset = 4 * ((y - top) * regionWidth + x - left);
      image.data.fill(0, offset, offset + 4);
    }
  }
  ctx.putImageData(image, left, top);
}

function clearRect(frame, rect, mask) {
  const { ctx, width, height } = frame;
  const { x, y, w, h } = rect;
  if (!mask) {
    ctx.clearRect(x, y, w, h);
    return;
  }
  const left = Math.round(x);
  const top = Math.round(y);
  clearMaskedRegion(
    frame,
    mask,
    Math.max(0, left),
    Math.max(0, top),
    Math.min(width, left + Math.round(w)),
    Math.min(height, top + Math.round(h)),
  );
}

function clearEllipse(frame, ellipse, mask) {
  const { ctx, width, height } = frame;
  const { cx, cy } = ellipse;
  const rx = Math.abs(ellipse.rx);
  const ry = Math.abs(ellipse.ry);
  if (!mask) {
    ctx.save();
    ctx.globalCompositeOperation = "destination-out";
    ctx.fillStyle = "rgba(0,0,0,1)";
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, 2 * Math.PI);
    ctx.fill();
    ctx.restore();
    return;
  }
  if (rx < 1 || ry < 1) return;
  clearMaskedRegion(
    frame,
    mask,
    Math.max(0, Math.floor(cx - rx)),
    Math.max(0, Math.floor(cy - ry)),
    Math.min(width, Math.ceil(cx + rx)),
    Math.min(height, Math.ceil(cy + ry)),
    // Use the same pixel positions and boundary comparison as the live selection rasterizer.
    (x, y) => !(((x - cx) * (x - cx)) / (rx * rx) + ((y - cy) * (y - cy)) / (ry * ry) > 1),
  );
}

export function replayShape(op, kind, frame, kernels) {
  const { ctx, width, height, strokeBuffer } = frame;
  const shape = shapeGeometry(op, kind, frame);
  const mask = frame.mask(op);
  const blendMode = op.blendMode ?? "replace";
  const channels = blendMode === "overlay" ? { rgb: true, alpha: true } : kernels.resolveOpChannelMask(op);
  if (op.fillColor === "transparent" && blendMode === "replace") {
    if (channels.rgb && channels.alpha) {
      if (kind === "rect") clearRect(frame, shape, mask);
      else clearEllipse(frame, shape, mask);
    } else if (kind === "rect") {
      kernels.fillRectPixels(ctx, shape.x, shape.y, shape.w, shape.h, [0, 0, 0, 0], mask, channels);
    } else {
      kernels.fillEllipsePixels(ctx, shape.cx, shape.cy, shape.rx, shape.ry, [0, 0, 0, 0], mask, channels);
    }
    return;
  }
  kernels.drawShapeFill(
    ctx,
    kind,
    shape,
    blendMode,
    kernels.parseFillColor(op.fillColor),
    mask,
    channels,
    width,
    height,
    strokeBuffer.canvas,
    strokeBuffer.set,
  );
}

function strokeGeometry(op, frame) {
  const { width, height, replayCtx } = frame;
  const override = replayCtx?.opCoordOverride?.get(op);
  const usesOverride = override?.kind === "points";
  return {
    radius: (op.brushSize * Math.max(width, height)) / 2,
    points: usesOverride ? override.points : op.points,
    x: usesOverride ? (point) => point.x : (point) => point.nx * width,
    y: usesOverride ? (point) => point.y : (point) => point.ny * height,
  };
}

/** Replay one segment using the same stamp spacing for live and archived strokes. */
export function stampStrokeSegment(startX, startY, endX, endY, radius, stamp) {
  const stepSize = Math.max(1, 0.5 * radius);
  const dx = endX - startX;
  const dy = endY - startY;
  const distance = Math.sqrt(dx * dx + dy * dy);
  if (distance < stepSize) {
    stamp(endX, endY);
    return;
  }
  const count = Math.ceil(distance / stepSize);
  for (let index = 1; index <= count; index++) {
    const t = index / count;
    stamp(startX + dx * t, startY + dy * t);
  }
}

function stampPoints({ points, x, y, radius }, stamp) {
  stamp(x(points[0]), y(points[0]));
  for (let index = 1; index < points.length; index++) {
    const start = points[index - 1];
    const end = points[index];
    stampStrokeSegment(x(start), y(start), x(end), y(end), radius, stamp);
  }
}

export function replayBrush(op, frame, kernels) {
  const { ctx, width, height, strokeBuffer } = frame;
  const color = kernels.parseFillColor(op.fillColor);
  const geometry = strokeGeometry(op, frame);
  const { points, radius, x, y } = geometry;
  if (points.length === 0) return;

  const mask = frame.mask(op);
  const blendMode = op.blendMode ?? "replace";
  const hardness = op.hardness ?? 1;
  const channelMask = blendMode === "overlay" ? { rgb: true, alpha: true } : kernels.resolveOpChannelMask(op);
  const buffered = blendMode !== "replace" || hardness < 1;
  const dest = buffered ? strokeBuffer.clear() : ctx;
  const accumState =
    blendMode === "add" || blendMode === "subtract"
      ? kernels.createStrokeAccumState(width, height, radius)
      : null;
  const tuning = { hardness, blendMode, channelMask };
  if (accumState != null) tuning.accumState = accumState;
  stampPoints(geometry, (px, py) =>
    kernels.stampBrushIntoBuffer(dest, px, py, radius, color, width, height, mask, tuning),
  );
  if (buffered) {
    kernels.compositeBrushStroke({
      targetCtx: ctx,
      strokeCanvas: strokeBuffer.canvas,
      strokeCtx: dest,
      points: blendMode === "overlay" ? null : kernels.mapPointsToXY(points, x, y),
      radius,
      fillColor: color,
      blendMode,
      channelMask,
      accumState,
      mask,
      canvasWidth: width,
      canvasHeight: height,
    });
  }
}

export function replayEraser(op, frame, kernels) {
  const { ctx, width, height, initialSnapshot, originalSnapshot, strokeBuffer } = frame;
  const snapshot =
    op.restoreTarget === "original" && originalSnapshot != null ? originalSnapshot : initialSnapshot;
  if (snapshot == null) return;
  const geometry = strokeGeometry(op, frame);
  const { points, radius, x, y } = geometry;
  if (points.length === 0) return;

  const mask = frame.mask(op);
  const hardness = op.hardness ?? 1;
  const buffered = hardness < 1;
  const dest = buffered ? strokeBuffer.clear() : ctx;
  const tuning = { hardness };
  stampPoints(geometry, (px, py) =>
    kernels.stampEraserIntoBuffer(dest, px, py, radius, snapshot, width, height, mask, tuning),
  );
  if (buffered) {
    kernels.compositeEraserStroke({
      targetCtx: ctx,
      strokeCtx: dest,
      points: kernels.mapPointsToXY(points, x, y),
      radius,
      snapshot,
      canvasWidth: width,
      canvasHeight: height,
    });
  }
}
