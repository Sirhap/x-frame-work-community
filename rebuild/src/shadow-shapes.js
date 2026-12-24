import {
  GROUND_MODE,
  LIGHT_DEFAULTS,
  NY_BOUNDS,
  SHADOW_MODE,
  clamp,
  finiteOr,
  normalizeGroundMode,
  normalizeRgb,
  normalizeShadowShape,
  shadowGeometry,
  validateImageData,
} from "./shadow-geometry.js";
import {
  compositeShadowAlpha,
  cropShadowAlpha,
  projectShadowAlpha,
  sampleAlpha,
  softenAlpha,
} from "./shadow-rasterizers.js";

const identityAlpha = Uint8Array.from({ length: 256 }, (_, alpha) => alpha);

function alphaLookup(value) {
  const threshold = clamp(Math.round(finiteOr(value, 0)), 0, 255);
  return threshold === 0 ? identityAlpha : identityAlpha.map((alpha) => (alpha >= threshold ? alpha : 0));
}

function* extractAlpha(rgba, width, height, lookup = identityAlpha) {
  const alpha = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const offset = y * width;
    for (let x = 0; x < width; x++) alpha[offset + x] = lookup[rgba[4 * (offset + x) + 3]];
    if ((y + 1) % 8 === 0) yield;
  }
  return alpha;
}

function* findAlphaBounds(alpha, width, height) {
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  let peak = 0;
  const rowPeaks = new Uint16Array(height);
  for (let y = 0; y < height; y++) {
    const offset = y * width;
    for (let x = 0; x < width; x++) {
      const value = alpha[offset + x];
      rowPeaks[y] = Math.max(rowPeaks[y], value);
      if (value > 8) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = y;
      }
    }
    peak = Math.max(peak, rowPeaks[y]);
    if ((y + 1) % 8 === 0) yield;
  }

  const threshold = Math.max(128, Math.round(0.75 * peak));
  let solidMinX = width;
  let solidMaxX = -1;
  let solidMinY = height;
  let solidMaxY = -1;
  for (let y = 0; y < height; y++) {
    if (rowPeaks[y] < threshold) continue;
    const offset = y * width;
    let first = 0;
    while (alpha[offset + first] < threshold) first++;
    let last = width - 1;
    while (alpha[offset + last] < threshold) last--;
    solidMinX = Math.min(solidMinX, first);
    solidMaxX = Math.max(solidMaxX, last);
    solidMinY = Math.min(solidMinY, y);
    solidMaxY = y;
    if ((y + 1) % 8 === 0) yield;
  }
  return { minX, maxX, minY, maxY, solidMinX, solidMaxX, solidMinY, solidMaxY };
}

function offsetBounds(bounds, x, y) {
  const solid = bounds.solidMaxX >= 0;
  return {
    minX: bounds.minX + x,
    maxX: bounds.maxX + x,
    minY: bounds.minY + y,
    maxY: bounds.maxY + y,
    solidMinX: solid ? bounds.solidMinX + x : -1,
    solidMaxX: solid ? bounds.solidMaxX + x : -1,
    solidMinY: solid ? bounds.solidMinY + y : -1,
    solidMaxY: solid ? bounds.solidMaxY + y : -1,
  };
}

function rootOf(nodes, id) {
  while (nodes[id] !== id) {
    nodes[id] = nodes[nodes[id]];
    id = nodes[id];
  }
  return id;
}

function* findComponents(alpha, width, height) {
  const parents = [];
  const runsByRow = [];
  let previous = [];
  for (let y = 0; y < height; y++) {
    const row = [];
    const offset = y * width;
    let cursor = 0;
    let previousCursor = 0;
    while (cursor < width) {
      if (alpha[offset + cursor] === 0) {
        cursor++;
        continue;
      }
      const start = cursor++;
      while (cursor < width && alpha[offset + cursor] !== 0) cursor++;
      const end = cursor - 1;
      const id = parents.length;
      parents.push(id);
      row.push({ start, end, id });

      // A one-pixel diagonal contact joins runs from adjacent rows.
      while (previousCursor < previous.length && previous[previousCursor].end < start - 1) previousCursor++;
      for (let i = previousCursor; i < previous.length && previous[i].start <= end + 1; i++) {
        const a = rootOf(parents, id);
        const b = rootOf(parents, previous[i].id);
        parents[Math.max(a, b)] = Math.min(a, b);
      }
    }
    runsByRow.push(row);
    previous = row;
    if ((y + 1) % 8 === 0) yield;
  }

  const labels = new Int32Array(width * height).fill(-1);
  const blocks = [];
  const blockByRoot = new Map();
  for (let y = 0; y < height; y++) {
    for (const { start, end, id } of runsByRow[y]) {
      const root = rootOf(parents, id);
      let block = blockByRoot.get(root);
      if (!block) {
        block = { id: blocks.length, area: 0, minX: start, maxX: end, minY: y, maxY: y };
        blockByRoot.set(root, block);
        blocks.push(block);
      }
      block.area += end - start + 1;
      block.minX = Math.min(block.minX, start);
      block.maxX = Math.max(block.maxX, end);
      block.maxY = y;
      labels.fill(block.id, y * width + start, y * width + end + 1);
    }
    if ((y + 1) % 8 === 0) yield;
  }
  return { labels, blocks };
}

function keepComponents(blocks, options, width, height) {
  const minArea = Math.round(clamp(finiteOr(options.minObjectRatio, 0), 0, 1) * width * height);
  return blocks.filter(({ area }) => area >= minArea).sort((a, b) => b.area - a.area);
}

function* findGround(rgba, width, height, options) {
  const alpha = yield* extractAlpha(
    rgba,
    width,
    height,
    identityAlpha.map((value) => (value > 8 ? 1 : 0)),
  );
  const { labels, blocks } = yield* findComponents(alpha, width, height);
  const kept = keepComponents(blocks, options, width, height);
  if (kept.length === 0) return null;

  let floorY = -1;
  if (options.groundMode === GROUND_MODE.MANUAL && Number.isFinite(options.groundNy)) {
    floorY = Math.round(clamp(options.groundNy, 0, 1) * (height - 1));
  } else {
    const crop = yield* cropShadowAlpha(rgba, width, height, identityAlpha, kept[0], labels, 0, false);
    if (crop) {
      const bounds = yield* findAlphaBounds(crop.alpha, crop.w, crop.h);
      if (bounds.maxX >= 0) floorY = (bounds.solidMaxY >= 0 ? bounds.solidMaxY : bounds.maxY) + crop.y0;
    }
  }
  return floorY >= 0 ? { alpha, labels, blocks, kept, floorY: Math.min(height - 1, floorY) } : null;
}

function* rasterizeEllipse(output, width, height, cx, cy, ux, uy, vx, vy) {
  const extentX = Math.sqrt(ux * ux + vx * vx);
  const extentY = Math.sqrt(uy * uy + vy * vy);
  const left = Math.max(0, Math.floor(cx - extentX) - 1);
  const right = Math.min(width - 1, Math.ceil(cx + extentX) + 1);
  const top = Math.max(0, Math.floor(cy - extentY) - 1);
  const bottom = Math.min(height - 1, Math.ceil(cy + extentY) + 1);
  if (left > right || top > bottom) return;
  const determinant = ux * vy - uy * vx;
  if (!(Math.abs(determinant) > 1e-9)) return;
  const inverse = 1 / determinant;
  const edgeScale = Math.min(Math.sqrt(ux * ux + uy * uy), Math.sqrt(vx * vx + vy * vy));
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const u = (vy * dx - vx * dy) * inverse;
      const v = (ux * dy - uy * dx) * inverse;
      const coverage = 0.5 + (1 - Math.sqrt(u * u + v * v)) * edgeScale;
      if (coverage <= 0) continue;
      const alpha = coverage >= 1 ? 255 : Math.round(255 * coverage);
      const index = y * width + x;
      if (alpha > output[index]) output[index] = alpha;
    }
    if ((y + 1) % 8 === 0) yield;
  }
}

function* drawProjectedEllipse(output, width, height, cx, cy, dx, dy, mu, halfWidth, options) {
  const length = Math.sqrt(dx * dx + dy * dy);
  const directionX = length > 0.000001 ? dx / length : 1;
  const directionY = length > 0.000001 ? dy / length : 0;
  const along = Math.max(length / 2, 0.6 * halfWidth);
  const across = Math.max(1, 0.95 * halfWidth);
  const shift = Math.max(0, finiteOr(options.nd, 0)) * Math.sqrt(width * width + height * height);
  let shiftX = 0;
  let shiftY = 0;
  if (shift > 0) {
    const groundDy = -mu * dy;
    const groundLength = Math.sqrt(dx * dx + groundDy * groundDy);
    shiftX = groundLength > 0.000001 ? (dx / groundLength) * shift : shift;
    shiftY = groundLength > 0.000001 ? (groundDy / groundLength) * shift : 0;
  }
  yield* rasterizeEllipse(
    output,
    width,
    height,
    cx + shiftX,
    cy + shiftY,
    along * directionX,
    -mu * along * directionY,
    -across * directionY,
    -mu * across * directionX,
  );
}

function* drawObjectEllipse(output, width, height, bounds, geometry, options) {
  const { base, cx, lx, lz, mu, tMax } = geometry;
  const dx = lx * (1 - tMax);
  const dy = lz * (1 - tMax);
  const halfWidth = Math.max(1, (bounds.maxX - bounds.minX + 1) / 2);
  yield* drawProjectedEllipse(
    output,
    width,
    height,
    cx + dx / 2,
    base - mu * (dy / 2),
    dx,
    dy,
    mu,
    halfWidth,
    options,
  );
}

function* drawFloorEllipse(output, width, height, bounds, geometry, options) {
  const { base, ly, lz, mu } = geometry;
  if (bounds.minY > base) return;
  const halfWidth = Math.max(1, (bounds.maxX - bounds.minX + 1) / 2);
  const centerX = (bounds.minX + bounds.maxX) / 2;
  const solidTop = bounds.solidMinY >= 0 && bounds.solidMinY < height ? bounds.solidMinY : bounds.minY;
  const solidBottom = bounds.solidMaxY >= 0 ? bounds.solidMaxY : bounds.maxY;
  const bottomDistance = Math.max(0, base - solidBottom);
  const bottomScale = ly / (ly - bottomDistance);
  const topScale = ly / (ly - Math.max(bottomDistance, base - solidTop + 1));
  const anchor = finiteOr(options.nx, 0) * width;
  const bottomX = anchor + (centerX - anchor) * bottomScale;
  const topX = anchor + (centerX - anchor) * topScale;
  const bottomY = lz * (1 - bottomScale);
  const topY = lz * (1 - topScale);
  yield* drawProjectedEllipse(
    output,
    width,
    height,
    (bottomX + topX) / 2,
    base - mu * ((bottomY + topY) / 2),
    topX - bottomX,
    topY - bottomY,
    mu,
    halfWidth,
    options,
  );
}

function* objectsMask(rgba, width, height, options, ellipse) {
  const lookup = alphaLookup(options.alphaCut);
  const binary = yield* extractAlpha(
    rgba,
    width,
    height,
    lookup.map((value) => (value > 0 ? 1 : 0)),
  );
  const { labels, blocks } = yield* findComponents(binary, width, height);
  let output = null;
  for (const block of keepComponents(blocks, options, width, height)) {
    const crop = yield* cropShadowAlpha(
      rgba,
      width,
      height,
      lookup,
      block,
      labels,
      Math.max(0, options.blurPx ?? 0),
      !ellipse,
    );
    if (!crop) continue;
    const local = yield* findAlphaBounds(crop.alpha, crop.w, crop.h);
    if (local.maxX < 0) continue;
    const bounds = offsetBounds(local, crop.x0, crop.y0);
    const geometry = shadowGeometry(bounds, width, height, options);
    if (!geometry) continue;
    if (ellipse) {
      output ??= new Uint8Array(width * height);
      yield* drawObjectEllipse(output, width, height, bounds, geometry, options);
    } else {
      output = yield* projectShadowAlpha(crop, bounds, geometry, options, width, height, output);
    }
  }
  return output;
}

function* floorMask(rgba, width, height, options, ellipse) {
  const ground = yield* findGround(rgba, width, height, options);
  if (!ground) return null;
  const { floorY, labels, alpha, blocks, kept } = ground;
  const lookup = alphaLookup(options.alphaCut);
  let minX = width;
  let maxX = -1;
  let minY = height;
  const objectBounds = [];

  if (ellipse) {
    for (const block of kept) {
      const crop = yield* cropShadowAlpha(rgba, width, height, lookup, block, labels, 0, false);
      if (!crop) continue;
      const local = yield* findAlphaBounds(crop.alpha, crop.w, crop.h);
      if (local.maxX < 0) continue;
      const bounds = offsetBounds(local, crop.x0, crop.y0);
      objectBounds.push(bounds);
      minX = Math.min(minX, bounds.minX);
      maxX = Math.max(maxX, bounds.maxX);
      minY = Math.min(
        minY,
        bounds.solidMinY >= 0 && bounds.solidMinY < height ? bounds.solidMinY : bounds.minY,
      );
    }
  } else {
    const included = new Uint8Array(blocks.length);
    for (const block of kept) included[block.id] = 1;
    for (let y = 0; y <= floorY; y++) {
      for (let x = 0; x < width; x++) {
        const index = y * width + x;
        const value = included[labels[index]] === 1 ? lookup[rgba[4 * index + 3]] : 0;
        alpha[index] = value;
        if (value > 0) {
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
          minY = Math.min(minY, y);
        }
      }
      if ((y + 1) % 8 === 0) yield;
    }
    alpha.fill(0, (floorY + 1) * width);
  }

  if (maxX < 0) return null;
  const bounds = {
    minX,
    maxX,
    minY,
    maxY: floorY,
    solidMinX: minX,
    solidMaxX: maxX,
    solidMinY: minY,
    solidMaxY: floorY,
  };
  const geometry = shadowGeometry(bounds, width, height, options);
  if (!geometry) return null;
  if (ellipse) {
    const output = new Uint8Array(width * height);
    for (const object of objectBounds)
      yield* drawFloorEllipse(output, width, height, object, geometry, options);
    return output;
  }
  const soft = yield* softenAlpha(alpha.slice(), width, height, options.blurPx);
  return yield* projectShadowAlpha(
    { alpha, soft, x0: 0, y0: 0, w: width, h: height },
    bounds,
    geometry,
    options,
    width,
    height,
    null,
  );
}

function* affineGroundMask(rgba, width, height, { angle, distPx, blurPx, flatten }) {
  const raw = yield* extractAlpha(rgba, width, height);
  const bounds = yield* findAlphaBounds(raw, width, height);
  if (bounds.maxX < 0) return null;
  const floor = bounds.solidMaxY >= 0 ? bounds.solidMaxY : bounds.maxY;
  const subjectHeight = floor - bounds.minY + 1;
  if (subjectHeight <= 0) return null;
  const soft = yield* softenAlpha(yield* extractAlpha(rgba, width, height), width, height, blurPx);
  const shear = (Math.cos(angle) * distPx) / subjectHeight;
  let vertical = Math.max(0.02, 1 - flatten / 100) + (Math.sin(angle) * distPx * 0.35) / subjectHeight;
  if (Math.abs(vertical) < 0.02) vertical = vertical < 0 ? -0.02 : 0.02;
  const padX = blurPx * (1 + Math.abs(shear)) + 2;
  const padY = Math.abs(vertical) * blurPx + 2;
  const left = Math.max(0, Math.floor(Math.min(bounds.minX, bounds.minX + shear * subjectHeight) - padX));
  const right = Math.min(
    width - 1,
    Math.ceil(Math.max(bounds.maxX, bounds.maxX + shear * subjectHeight) + padX),
  );
  let top = Math.max(0, Math.floor(Math.min(floor, floor + vertical * subjectHeight) - padY));
  let bottom = Math.min(height - 1, Math.ceil(Math.max(floor, floor + vertical * subjectHeight) + padY));
  if (vertical > 0) top = Math.max(top, floor);
  else bottom = Math.min(bottom, floor);
  if (left > right || top > bottom) return null;

  const output = new Uint8Array(width * height);
  const invHeight = 1 / subjectHeight;
  for (let y = top; y <= bottom; y++) {
    const distance = (y - floor) / vertical;
    const fraction = clamp(distance * invHeight, 0, 1);
    const mix = fraction * fraction * (3 - 2 * fraction);
    const fade = 1 - 0.35 * fraction;
    const sourceY = floor - distance;
    const shiftX = shear * distance;
    for (let x = left; x <= right; x++) {
      const sourceX = x - shiftX;
      const alpha =
        (sampleAlpha(raw, width, height, sourceX, sourceY) * (1 - mix) +
          sampleAlpha(soft, width, height, sourceX, sourceY) * mix) *
        fade;
      if (alpha >= 0.5) output[y * width + x] = Math.min(255, Math.round(alpha));
    }
    if ((y + 1) % 8 === 0) yield;
  }
  return output;
}

function* affineEllipseMask(rgba, width, height, { angle, distPx, flatten }) {
  let left = width;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (rgba[4 * (y * width + x) + 3] <= 8) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      bottom = y;
    }
    if ((y + 1) % 8 === 0) yield;
  }
  if (right < 0) return null;

  const cx = (left + right) / 2 + Math.cos(angle) * distPx * 0.6;
  const cy = bottom + Math.sin(angle) * distPx * 0.35;
  const rx = ((right - left + 1) / 2) * 0.95;
  const ry = Math.max(2, rx * (1 - flatten / 100));
  const edgeScale = Math.min(rx, ry);
  const extent = 1 + 0.5 / edgeScale;
  const minX = Math.max(0, Math.floor(cx - (rx * extent + 1)));
  const maxX = Math.min(width - 1, Math.ceil(cx + (rx * extent + 1)));
  const minY = Math.max(0, Math.floor(cy - (ry * extent + 1)));
  const maxY = Math.min(height - 1, Math.ceil(cy + (ry * extent + 1)));
  const output = new Uint8Array(width * height);
  for (let y = minY; y <= maxY; y++) {
    const dy = (y - cy) / ry;
    for (let x = minX; x <= maxX; x++) {
      const dx = (x - cx) / rx;
      const alpha = 0.5 + (1 - Math.sqrt(dx * dx + dy * dy)) * edgeScale;
      if (alpha > 0) output[y * width + x] = alpha >= 1 ? 255 : Math.round(255 * alpha);
    }
  }
  return output;
}

function* projectSingleMask(rgba, width, height, options, ellipse) {
  const lookup = alphaLookup(options.alphaCut);
  const crop = yield* cropShadowAlpha(
    rgba,
    width,
    height,
    lookup,
    null,
    null,
    Math.max(0, options.blurPx),
    !ellipse,
  );
  if (!crop) return null;
  const bounds = yield* findAlphaBounds(crop.alpha, crop.w, crop.h);
  const geometry = shadowGeometry(bounds, width, height, options);
  if (!geometry) return null;
  if (!ellipse) return yield* projectShadowAlpha(crop, bounds, geometry, options, width, height, null);
  const output = new Uint8Array(width * height);
  yield* drawObjectEllipse(output, width, height, bounds, geometry, options);
  return output;
}

/** Render and composite an entire silhouette, ellipse, or ground shadow. */
export function* applyShadow(imageData, params, width, height) {
  const rgba = validateImageData(imageData, width, height);
  const opacity = clamp(finiteOr(params?.opacity, LIGHT_DEFAULTS.shadowOpacity), 0, 100);
  if (opacity <= 0) return false;
  const shape = normalizeShadowShape(params?.shape);
  const color = normalizeRgb(params?.color, LIGHT_DEFAULTS.shadowColor);
  const nx = clamp(finiteOr(params?.nx, LIGHT_DEFAULTS.nx), ...NY_BOUNDS);
  const ny = clamp(finiteOr(params?.ny, LIGHT_DEFAULTS.ny), ...NY_BOUNDS);
  const nd = finiteOr(params?.nd, 0);
  const diagonal = Math.sqrt(width * width + height * height);
  const distPx = nd * diagonal;
  const blurPx = finiteOr(params?.nb, 0) * diagonal;
  const lightX = (0.5 - nx) * width;
  const lightY = (0.5 - ny) * height;
  const angle = Math.abs(lightX) < 0.000001 && Math.abs(lightY) < 0.000001 ? 0 : Math.atan2(lightY, lightX);
  const version = finiteOr(params?.version, SHADOW_MODE.AFFINE);
  const options = {
    nx,
    ny,
    nd,
    distPx,
    blurPx,
    angle,
    height: finiteOr(params?.height, LIGHT_DEFAULTS.height),
    flatten: clamp(finiteOr(params?.flatten, LIGHT_DEFAULTS.shadowFlatten), 0, 100),
    alphaCut: clamp(finiteOr(params?.alphaCut, 0), 0, 255),
    minObjectRatio: clamp(finiteOr(params?.minObjectRatio, 0), 0, 1),
    groundMode: normalizeGroundMode(params?.groundMode),
    groundNy: finiteOr(params?.groundNy, NaN),
  };

  let mask;
  const ellipse = shape === "ellipse";
  if (shape === "silhouette") {
    mask = yield* extractAlpha(rgba, width, height, alphaLookup(options.alphaCut));
  } else if (version === SHADOW_MODE.OBJECTS) {
    mask = yield* objectsMask(rgba, width, height, options, ellipse);
  } else if (version === SHADOW_MODE.GROUND_LINE) {
    mask = yield* floorMask(rgba, width, height, options, ellipse);
  } else if (version === SHADOW_MODE.PROJECTIVE) {
    mask = yield* projectSingleMask(rgba, width, height, options, ellipse);
  } else {
    mask = ellipse
      ? yield* affineEllipseMask(rgba, width, height, options)
      : yield* affineGroundMask(rgba, width, height, options);
  }
  if (!mask) return false;

  if (shape !== "ground") yield* softenAlpha(mask, width, height, blurPx);
  const offsetX = shape === "silhouette" ? Math.round(Math.cos(angle) * distPx) : 0;
  const offsetY = shape === "silhouette" ? Math.round(Math.sin(angle) * distPx) : 0;
  return yield* compositeShadowAlpha(rgba, width, height, mask, offsetX, offsetY, opacity / 100, color);
}
