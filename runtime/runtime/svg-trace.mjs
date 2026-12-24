// Pixel mode lives in svg-frame-export.mjs. These lossy modes only consume RGBA from a canvas.
export const SVG_PRESETS = {
  simple: [8, 2],
  standard: [8, 1.2],
  fine: [48, 0.6],
};

export function vectorSettings(value, count) {
  const preset = typeof value?.preset === "string" && Object.hasOwn(SVG_PRESETS, value.preset) ? value.preset
    : value?.preset === "custom" ? "custom" : "pixel";
  const [colors, tolerance] = SVG_PRESETS[preset] || [
    Number.isFinite(value?.colors) ? Math.round(value.colors) : 48,
    Number.isFinite(value?.tolerance) ? Math.round(value.tolerance * 10) / 10 : 0.6,
  ];
  const keys = Array.isArray(value?.keys) ? value.keys.slice(0, 1000) : [];
  const keyFrameUids = Array.isArray(value?.keyFrameUids)
    ? [...new Set(value.keyFrameUids.slice(0, 1000).filter(uid => typeof uid === "string" && uid.length))]
    : null;
  return {
    preset, colors: Math.max(2, Math.min(256, colors)), tolerance: Math.max(0, Math.min(8, tolerance)),
    curves: preset === "custom" ? value.curves !== false : true,
    smooth: value?.smooth === true,
    keyFrameUids,
    keys: keyFrameUids || !Array.isArray(value?.keys) ? null : [...new Set(keys.filter(n => Number.isInteger(n) && n > 1 && n < count))].sort((a, b) => a - b),
  };
}

const yieldToUI = async signal => {
  await new Promise(resolve => setTimeout(resolve, 0));
  signal?.throwIfAborted();
};

// Weighted median cut over a bounded RGB histogram. The same palette is used for
// every frame so a moving object does not change color as the background changes.
function bin(data, i) {
  return (data[i] >> 3) << 10 | (data[i + 1] >> 3) << 5 | data[i + 2] >> 3;
}

function colorBox(entries) {
  const min = [255, 255, 255], max = [0, 0, 0];
  let weight = 0;
  for (const item of entries) {
    weight += item.weight;
    for (let c = 0; c < 3; c++) {
      min[c] = Math.min(min[c], item.rgb[c]);
      max[c] = Math.max(max[c], item.rgb[c]);
    }
  }
  const ranges = max.map((value, c) => value - min[c]);
  const range = Math.max(...ranges);
  return { entries, weight, axis: ranges.indexOf(range), score: range * Math.sqrt(weight) };
}

async function buildPalette(frames, limit, signal) {
  const histogram = new Map();
  for (const [n, { canvas }] of frames.entries()) {
    if (n % 8 === 0) await yieldToUI(signal);
    const src = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    for (let i = 0; i < src.length; i += 4) {
      if (i && i % 2097152 === 0) await yieldToUI(signal);
      const a = src[i + 3];
      if (!a) continue;
      const key = bin(src, i);
      let item = histogram.get(key);
      if (!item) {
        item = { key, weight: 0, rgb: [0, 0, 0] };
        histogram.set(key, item);
      }
      item.weight += a;
      for (let c = 0; c < 3; c++) item.rgb[c] += src[i + c] * a;
    }
  }
  const result = new Uint32Array(32768);
  if (!histogram.size) return result;
  for (const item of histogram.values()) item.rgb = item.rgb.map(v => v / item.weight);
  const boxes = [colorBox([...histogram.values()])];
  while (boxes.length < limit) {
    const target = boxes.reduce((a, b) => a.score >= b.score ? a : b);
    if (!target.score) break;
    const { entries, axis, weight } = target;
    entries.sort((a, b) => a.rgb[axis] - b.rgb[axis]);
    let split = 0;
    for (let sum = 0; split < entries.length - 1 && sum < weight / 2; split++) sum += entries[split].weight;
    boxes.splice(boxes.indexOf(target), 1, colorBox(entries.slice(0, split)), colorBox(entries.slice(split)));
  }
  for (const { entries, weight } of boxes) {
    let paint = 0;
    for (let c = 0; c < 3; c++) {
      const total = entries.reduce((sum, item) => sum + item.rgb[c] * item.weight, 0);
      paint = paint * 256 + Math.round(total / weight);
    }
    for (const item of entries) result[item.key] = paint;
  }
  return result;
}

const distance2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;

// Split a closed contour at its diameter, then simplify each open arc iteratively.
function simplify(points, epsilon) {
  if (!epsilon || points.length <= 4) return points;
  let far = 1;
  for (let i = 2; i < points.length; i++) {
    if (distance2(points[0], points[i]) > distance2(points[0], points[far])) far = i;
  }
  const keep = new Set([0, far]);
  const stack = [[0, far], [far, points.length]];
  let work = 0;
  while (stack.length) {
    const [start, end] = stack.pop();
    if ((work += end - start) > points.length * 64) return points;
    const [x, y] = points[start], [u, v] = points[end % points.length];
    const dx = u - x, dy = v - y, length2 = dx * dx + dy * dy || 1;
    let best = epsilon * epsilon;
    let at = -1;
    for (let i = start + 1; i < end; i++) {
      const px = points[i][0] - x, py = points[i][1] - y;
      const t = Math.max(0, Math.min(1, (px * dx + py * dy) / length2));
      const d = (px - t * dx) ** 2 + (py - t * dy) ** 2;
      if (d > best) { best = d; at = i; }
    }
    if (at !== -1) {
      keep.add(at);
      stack.push([start, at], [at, end]);
    }
  }
  return keep.size < 3 ? points : points.filter((_, i) => keep.has(i));
}

const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1];
const tooComplex = () => new Error("SVG 轮廓过多，请减少颜色、缩小分辨率或改用位图动画");

// Walk clockwise with the painted cell on the right. Turning right at diagonal
// contacts keeps disconnected islands separate. Even-odd filling preserves holes.
function traceRing(pixels, seen, stride, start, side, budget) {
  const color = pixels[start], points = [];
  let at = start, dir = side;
  do {
    if (++budget.edges > 4000000 || points.length > 120000) throw tooComplex();
    seen[at] |= 1 << dir;
    const ahead = at + DX[dir] + DY[dir] * stride;
    const outside = ahead + DY[dir] - DX[dir] * stride;
    if (pixels[ahead] === color && pixels[outside] !== color) {
      at = ahead;
      continue;
    }
    const x = at % stride - 1, y = Math.floor(at / stride) - 1;
    if (++budget.corners > 700000) throw tooComplex();
    points.push([x + Number(dir < 2), y + Number(dir === 1 || dir === 2)]);
    if (pixels[ahead] !== color) dir = (dir + 1) % 4;
    else { at = outside; dir = (dir + 3) % 4; }
  } while (at !== start || dir !== side);
  return points;
}

async function traceFrame(canvas, palette, tolerance, budget, signal) {
  const { width, height } = canvas;
  const stride = width + 2;
  const pixels = new Uint32Array(stride * (height + 2));
  const seen = new Uint8Array(pixels.length);
  const rgba = canvas.getContext("2d").getImageData(0, 0, width, height).data;
  const rings = [];
  for (let y = 0; y < height; y++) {
    if (y && y % 256 === 0) await yieldToUI(signal);
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (rgba[i + 3]) pixels[(y + 1) * stride + x + 1] = palette[bin(rgba, i)] * 256 + rgba[i + 3];
    }
  }
  const offsets = [-stride, 1, stride, -1];
  for (let y = 1; y <= height; y++) {
    if (y % 64 === 0) await yieldToUI(signal);
    for (let at = y * stride + 1; at <= y * stride + width; at++) {
      const color = pixels[at];
      if (!color) continue;
      for (let side = 0; side < 4; side++) {
        if ((seen[at] & (1 << side)) || pixels[at + offsets[side]] === color) continue;
        const points = traceRing(pixels, seen, stride, at, side, budget);
        rings.push({ color, points: simplify(points, tolerance) });
      }
    }
  }
  return rings;
}

/** Resolve saved pins against the current workset; endpoints are always anchors. */
export function keyIndices(frames, options) {
  const count = frames.length;
  if (!count) return [];
  const selected = new Set([1, count]);
  if (options.keyFrameUids) {
    const pinned = new Set(options.keyFrameUids);
    frames.forEach(({ uid }, i) => { if (pinned.has(uid)) selected.add(i + 1); });
  } else if (options.keys) {
    for (const n of options.keys) selected.add(n);
  } else {
    for (let n = 4; n < count; n += 3) selected.add(n);
  }
  return [...selected].sort((a, b) => a - b);
}

/** Interpret legacy positions once, in the saved order, before the workset is edited. */
export function migrateSvgKeyFrames(step3, frames) {
  const value = step3?.svgVector;
  if (Array.isArray(value?.keyFrameUids) || !Array.isArray(value?.keys)) return step3;
  const { keys, ...options } = vectorSettings(value, frames.length);
  return { ...step3, svgVector: { ...options, keyFrameUids: keys.map(n => frames[n - 1].uid) } };
}

// Smooth only unambiguous contours. Never morph a hole into an island or
// invent missing components: complex or incompatible frames stay independent.
function matched(rings) {
  if (rings.length > 64) return null;
  const byColor = new Map();
  for (const { color, points } of rings) {
    if (byColor.has(color) || points.length > 96) return null;
    byColor.set(color, points);
  }
  return byColor;
}

function inBetween(rings, left, right, t) {
  const current = matched(rings);
  if (!left || !right || !current || current.size !== left.size || current.size !== right.size) return rings;
  const output = [];
  for (const [color, middle] of current) {
    const a = left.get(color), b = right.get(color);
    if (!a || !b || a.length !== b.length || a.length !== middle.length) return rings;
    // Find corresponding vertices even when the first raster edge changed.
    let best = Infinity, offset = 0;
    for (let shift = 0; shift < a.length; shift++) {
      let cost = 0;
      for (let i = 0; i < a.length; i++) cost += distance2(a[i], b[(i + shift) % b.length]);
      if (cost < best) { best = cost; offset = shift; }
    }
    const points = a.map(([x, y], i) => {
      const [u, v] = b[(i + offset) % b.length];
      return [x + t * (u - x), y + t * (v - y)];
    });
    output.push({ color, points });
  }
  return output;
}

const coord = n => Math.round(n * 100) / 100;
function pathData(points, curves) {
  if (!curves) return "M" + points.map(([x, y]) => coord(x) + " " + coord(y)).join("L") + "Z";
  // Round each vertex locally; long edges stay straight instead of bowing.
  const near = ([x, y], [u, v]) => {
    const t = Math.min(0.4, 2 / (Math.hypot(u - x, v - y) || 1));
    return coord(x + t * (u - x)) + " " + coord(y + t * (v - y));
  };
  let path = "";
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    path += (i ? "L" : "M") + near(p, points.at(i - 1));
    path += "Q" + coord(p[0]) + " " + coord(p[1]) + " " + near(p, points[(i + 1) % points.length]);
  }
  return path + "Z";
}

function serialize(rings, curves) {
  const byColor = new Map();
  for (const { color, points } of rings) {
    if (!byColor.has(color)) byColor.set(color, []);
    byColor.get(color).push(pathData(points, curves));
  }
  return Array.from(byColor, ([color, parts]) => {
    const fill = (color >>> 8).toString(16).padStart(6, "0");
    const opacity = color & 255;
    const alpha = opacity === 255 ? "" : ' fill-opacity="' + (opacity / 255).toFixed(6) + '"';
    return '<path fill="#' + fill + '"' + alpha + ' fill-rule="evenodd" d="' + parts.join("") + '"/>';
  }).join("\n");
}

export async function* traceVectorFrames(frames, options, signal) {
  const palette = await buildPalette(frames, options.colors, signal);
  const budget = { edges: 0, corners: 0 };
  const trace = async index => {
    signal?.throwIfAborted();
    if (index % 8 === 0) await yieldToUI(signal);
    return traceFrame(frames[index].canvas, palette, options.tolerance, budget, signal);
  };
  if (!options.smooth || frames.length < 3) {
    for (let i = 0; i < frames.length; i++) yield serialize(await trace(i), options.curves);
    return;
  }
  const anchors = keyIndices(frames, options);
  let start = 0;
  let first = await trace(0);
  yield serialize(first, options.curves);
  for (const frame of anchors.slice(1)) {
    const end = frame - 1;
    const last = await trace(end);
    const left = matched(first), right = matched(last);
    for (let n = start + 1; n < end; n++) {
      yield serialize(inBetween(await trace(n), left, right, (n - start) / (end - start)), options.curves);
    }
    yield serialize(last, options.curves);
    first = last;
    start = end;
  }
}
