import { releaseCanvas } from "../../../runtime/runtime/canvas-resize.mjs";
import { diffuseGlobalCandidateMask, diffuseToCandidateMask } from "../../../runtime/runtime/candidate-mask.mjs";

// 选区模型：以 0/1 的 Uint8Array 掩码记录选中像素，只依赖原生 Canvas 2D 与 ImageData。
// 掩码按行优先存放，索引为 y * width + x，值为 1 表示选中。

/**
 * 创建选区。width/height 为文档尺寸，掩码尺寸与之绑定，
 * 传入尺寸不符的画布会在 magicWand/applyToCanvas 中直接报错。
 */
export function createSelection(width, height) {
  const w = Math.max(0, Math.floor(width) || 0);
  const h = Math.max(0, Math.floor(height) || 0);
  const mask = new Uint8Array(w * h);
  // 选中像素数随每次修改同步维护，避免 isEmpty/getOutline 反复全量扫描
  let count = 0;
  // Repeated strokes share one immutable 0/255 snapshot. History may retain
  // it after the selection changes, so invalidate references, never refill it.
  let replayMask = null;
  let outline = null;
  function invalidateDerived() {
    replayMask = null;
    outline = null;
  }

  function getReplayMask() {
    if (!count) return null;
    if (!replayMask) {
      replayMask = new Uint8Array(mask.length);
      for (let i = 0; i < mask.length; i++) replayMask[i] = mask[i] * 255;
    }
    return replayMask;
  }

  function selects(x, y) {
    return x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x] === 1;
  }

  function assertCanvas(canvas) {
    if (!canvas || canvas.width !== w || canvas.height !== h) {
      throw new Error("选区尺寸与画布尺寸不一致");
    }
  }

  function resetMask() {
    invalidateDerived();
    mask.fill(0);
    count = 0;
  }

  /** 矩形选区；宽高为负时按起点翻转，超出画布的部分裁掉。返回选中像素数。 */
  function setRect(x, y, rectWidth, rectHeight) {
    resetMask();
    const left = Math.max(0, Math.floor(Math.min(x, x + rectWidth)));
    const top = Math.max(0, Math.floor(Math.min(y, y + rectHeight)));
    const right = Math.min(w, Math.ceil(Math.max(x, x + rectWidth)));
    const bottom = Math.min(h, Math.ceil(Math.max(y, y + rectHeight)));
    if (left >= right || top >= bottom) return 0;
    const span = right - left;
    for (let row = top; row < bottom; row++) {
      const offset = row * w + left;
      mask.fill(1, offset, offset + span);
    }
    count = span * (bottom - top);
    return count;
  }

  /** 手工套索包括抗锯齿边缘触及的像素。只分配路径包围盒，不读写图层。 */
  function fillCoveredPixels(vertices) {
    let left = w, top = h, right = 0, bottom = 0;
    for (const point of vertices) {
      left = Math.min(left, Math.floor(point.x));
      top = Math.min(top, Math.floor(point.y));
      right = Math.max(right, Math.ceil(point.x));
      bottom = Math.max(bottom, Math.ceil(point.y));
    }
    left = Math.max(0, left);
    top = Math.max(0, top);
    const width = Math.min(w, right) - left;
    const height = Math.min(h, bottom) - top;
    if (width <= 0 || height <= 0) return 0;
    const surface = document.createElement("canvas");
    try {
      surface.width = width;
      surface.height = height;
      const ctx = surface.getContext("2d");
      ctx.beginPath();
      ctx.moveTo(vertices[0].x - left, vertices[0].y - top);
      for (let i = 1; i < vertices.length; i++) {
        ctx.lineTo(vertices[i].x - left, vertices[i].y - top);
      }
      ctx.fill("evenodd");
      const data = ctx.getImageData(0, 0, width, height).data;
      for (let y = 0; y < height; y++) {
        const row = (top + y) * w + left;
        for (let x = 0; x < width; x++) {
          if (data[4 * (y * width + x) + 3]) {
            mask[row + x] = 1;
            count++;
          }
        }
      }
      return count;
    } finally {
      releaseCanvas(surface);
    }
  }

  /** 自动选择和本地扩展的相交模式仍按像素中心扫描，不扩大交集边界。 */
  function setLasso(points, { includeEdges = false } = {}) {
    resetMask();
    const vertices = Array.isArray(points)
      ? points.filter((point) => Number.isFinite(point?.x) && Number.isFinite(point?.y))
      : [];
    if (vertices.length < 3) return 0;
    if (includeEdges) return fillCoveredPixels(vertices);

    let minY = Infinity;
    let maxY = -Infinity;
    for (const point of vertices) {
      minY = Math.min(minY, point.y);
      maxY = Math.max(maxY, point.y);
    }
    const firstRow = Math.max(0, Math.floor(minY));
    const lastRow = Math.min(h, Math.ceil(maxY) + 1);
    const crossings = []; // 复用同一数组，避免逐行分配

    for (let y = firstRow; y < lastRow; y++) {
      const sampleY = y + 0.5;
      crossings.length = 0;
      for (let i = 0; i < vertices.length; i++) {
        const a = vertices[i];
        const b = vertices[(i + 1) % vertices.length];
        // 半开区间判定，保证顶点只被计数一次
        if ((a.y <= sampleY && b.y > sampleY) || (b.y <= sampleY && a.y > sampleY)) {
          const t = (sampleY - a.y) / (b.y - a.y);
          crossings.push(a.x + t * (b.x - a.x));
        }
      }
      if (crossings.length < 2) continue;
      crossings.sort((left, right) => left - right);
      for (let i = 0; i + 1 < crossings.length; i += 2) {
        const from = Math.max(0, Math.ceil(crossings[i] - 0.5));
        const to = Math.min(w, Math.ceil(crossings[i + 1] - 0.5));
        if (from >= to) continue;
        const offset = y * w + from;
        mask.fill(1, offset, offset + (to - from));
        count += to - from;
      }
    }
    return count;
  }

  /** Select by RGBA distance, optionally limiting the match to the seed's four-connected region. */
  function magicWand(canvas, x, y, tolerance = 0, contiguous = true) {
    assertCanvas(canvas);
    const image = canvas.getContext("2d").getImageData(0, 0, w, h);
    return magicWandPixels(image, x, y, tolerance, contiguous);
  }

  /** Selection masks store 0/1, while the shared candidate kernels produce 0/255. */
  function magicWandPixels({ data }, x, y, tolerance = 0, contiguous = true) {
    const seedX = Math.round(x);
    const seedY = Math.round(y);
    if (!(seedX >= 0 && seedX < w && seedY >= 0 && seedY < h)) return count;
    const offset = 4 * (seedY * w + seedX);
    const color = data.subarray(offset, offset + 4);
    const region = contiguous
      ? diffuseToCandidateMask(data, seedX, seedY, color, tolerance, w, h)
      : diffuseGlobalCandidateMask(data, color, tolerance, w, h);
    if (!region) {
      resetMask();
      return 0;
    }
    return combine(region, "replace");
  }

  function clear() {
    resetMask();
  }

  /** 反选：未选中变选中，选中变未选中。 */
  function invert() {
    invalidateDerived();
    for (let index = 0; index < mask.length; index++) {
      mask[index] = mask[index] === 1 ? 0 : 1;
    }
    count = mask.length - count;
  }

  function isEmpty() {
    return count === 0;
  }

  /** 返回掩码副本，调用方随意读写都不会影响内部选区状态。 */
  function getMask() {
    return mask.slice();
  }

  /** A selection snapshot uses one bit per pixel and never retains the source raster. */
  function pack() {
    if (!count) return null;
    const bits = new Uint8Array(Math.ceil(mask.length / 8));
    for (let i = 0; i < mask.length; i++) {
      if (mask[i]) bits[i >> 3] |= 1 << (i & 7);
    }
    return bits;
  }

  function unpack(bits) {
    if (!bits) return clear();
    invalidateDerived();
    count = 0;
    for (let i = 0; i < mask.length; i++) {
      mask[i] = (bits[i >> 3] >> (i & 7)) & 1;
      count += mask[i];
    }
  }

  /** Combine a mask in the current canvas coordinates with the active selection. */
  function combine(incoming, modifier) {
    if (incoming.length !== mask.length) throw new Error("选区尺寸与画布尺寸不一致");
    invalidateDerived();
    count = 0;
    for (let index = 0; index < mask.length; index++) {
      const selected = mask[index] === 1;
      const added = incoming[index] !== 0;
      let keep;
      switch (modifier) {
        case "add": keep = selected || added; break;
        case "subtract": keep = selected && !added; break;
        case "intersect": keep = selected && added; break;
        default: keep = added;
      }
      mask[index] = keep ? 1 : 0;
      count += mask[index];
    }
    return count;
  }

  /**
   * 对选区内的像素执行 fn(r, g, b, a)，fn 需返回 [r, g, b, a] 新颜色。
   * 选区为空时对整幅画布执行。返回处理过的像素数。
   */
  function applyToCanvas(canvas, fn) {
    if (typeof fn !== "function") throw new TypeError("applyToCanvas 需要图像处理回调");
    assertCanvas(canvas);
    const ctx = canvas.getContext("2d");
    const image = ctx.getImageData(0, 0, w, h);
    const data = image.data;
    const whole = count === 0;
    let processed = 0;
    for (let index = 0; index < mask.length; index++) {
      if (!whole && mask[index] === 0) continue;
      const offset = 4 * index;
      const next = fn(data[offset], data[offset + 1], data[offset + 2], data[offset + 3]);
      data[offset] = next[0];
      data[offset + 1] = next[1];
      data[offset + 2] = next[2];
      data[offset + 3] = next[3];
      processed++;
    }
    ctx.putImageData(image, 0, 0);
    return processed;
  }

  /**
   * 追踪选区边界：把每个选中像素朝向未选中邻居的边收集成有向线段
   * （选中区域始终在线段右侧），再按顶点首尾相接串成闭合环。
   * 返回 [{x, y}] 数组的数组，每条路径首尾相邻即闭合，坐标落在像素网格线上。
   */
  function getOutline() {
    if (count === 0) return [];
    // These paths use image coordinates. Reuse them as read-only data at every zoom.
    if (outline) return outline;
    const edges = [];
    const byStart = new Map();

    function pushEdge(ax, ay, bx, by) {
      const index = edges.push({ ax, ay, bx, by }) - 1;
      const key = `${ax},${ay}`;
      const list = byStart.get(key);
      if (list) list.push(index);
      else byStart.set(key, [index]);
    }

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (mask[y * w + x] === 0) continue;
        if (!selects(x, y - 1)) pushEdge(x, y, x + 1, y);
        if (!selects(x + 1, y)) pushEdge(x + 1, y, x + 1, y + 1);
        if (!selects(x, y + 1)) pushEdge(x + 1, y + 1, x, y + 1);
        if (!selects(x - 1, y)) pushEdge(x, y + 1, x, y);
      }
    }

    const used = new Uint8Array(edges.length);

    // 优先右转，使斜角相接（仅共享一个角点）的两块区域各自成环，不被串成一条路径
    function nextEdge(edge) {
      const candidates = byStart.get(`${edge.bx},${edge.by}`);
      if (!candidates) return -1;
      const dx = edge.bx - edge.ax;
      const dy = edge.by - edge.ay;
      const preferences = [
        [-dy, dx],
        [dx, dy],
        [dy, -dx],
        [-dx, -dy],
      ];
      for (const [wantX, wantY] of preferences) {
        for (const index of candidates) {
          if (used[index] === 1) continue;
          const candidate = edges[index];
          if (candidate.bx - candidate.ax === wantX && candidate.by - candidate.ay === wantY) {
            return index;
          }
        }
      }
      return -1;
    }

    // 三点共线判定：相邻线段方向一致时叉积为 0
    function cross(a, b, c) {
      return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    }

    // 去掉同方向上的中间点，只保留拐角
    function simplify(points) {
      if (points.length < 3) return points;
      const result = [];
      for (const point of points) {
        while (
          result.length >= 2 &&
          cross(result[result.length - 2], result[result.length - 1], point) === 0
        ) {
          result.pop();
        }
        result.push(point);
      }
      // 环的起止接缝处也可能留下共线点，从首尾两侧各检查一次
      if (result.length >= 3) {
        if (cross(result[result.length - 1], result[0], result[1]) === 0) result.shift();
        else if (cross(result[result.length - 2], result[result.length - 1], result[0]) === 0) result.pop();
      }
      return result;
    }

    const paths = [];
    for (let start = 0; start < edges.length; start++) {
      if (used[start] === 1) continue;
      const points = [];
      let current = start;
      while (current >= 0 && used[current] === 0) {
        used[current] = 1;
        const edge = edges[current];
        points.push({ x: edge.ax, y: edge.ay });
        current = nextEdge(edge);
      }
      paths.push(simplify(points));
    }
    outline = paths;
    return outline;
  }

  return {
    contains: (x, y) => selects(Math.floor(x), Math.floor(y)),
    setRect,
    setLasso,
    magicWand,
    magicWandPixels,
    clear,
    invert,
    isEmpty,
    getCount: () => count,
    getMask,
    getReplayMask,
    pack,
    unpack,
    combine,
    applyToCanvas,
    getOutline,
  };
}
