import { releaseCanvas } from "../../../runtime/runtime/canvas-resize.mjs";
import { renderTransform } from "../../../runtime/runtime/editor-selection-transform.mjs";
import { lookupProjectBlob } from "../../../runtime/runtime/project-layer-composite.mjs";

// A placed image has two different shapes: the (possibly transparent) rectangle
// for its handles and the source's alpha support for picking and pixel edits.
function coverage(rgba) {
  const bits = new Uint8Array(Math.ceil(rgba.length / 32));
  for (let i = 0; i < rgba.length / 4; ++i) {
    if (rgba[i * 4 + 3]) bits[i >> 3] |= 1 << (i & 7);
  }
  return bits;
}

function contains(bits, pixel) {
  return Boolean(bits[pixel >> 3] & (1 << (pixel & 7)));
}

function rectangle(x, y, w, h) {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
}

function projected(points, { pivotX, pivotY, offsetX, offsetY, scaleX, scaleY, rotation }) {
  const angle = (rotation * Math.PI) / 180;
  const cos = Math.cos(angle),
    sin = Math.sin(angle);
  return points.map(({ x, y }) => {
    const u = (x - pivotX) * scaleX,
      v = (y - pivotY) * scaleY;
    return { x: pivotX + offsetX + u * cos - v * sin, y: pivotY - offsetY + u * sin + v * cos };
  });
}

/** Active layer only. Position follows explicit project references, not color or
 * connected component guesses. A flattened image with no placement stays raster. */
export function createPlacedSelection() {
  const stored = new WeakMap();
  const transformed = new WeakMap();
  let width, height, layerId;
  let archived = new Map();
  let current = new Map();
  let selected = new Set();

  function surface() {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }

  function register(operation, image) {
    const { nx, ny, nw, nh } = operation;
    if (![nx, ny, nw, nh].every(Number.isFinite) || !nw || !nh) return;
    const target = surface();
    try {
      const ctx = target.getContext("2d");
      const x = nx * width,
        y = ny * height,
        w = nw * width,
        h = nh * height;
      ctx.translate(x, y);
      ctx.scale(Math.sign(w), Math.sign(h));
      ctx.drawImage(image, 0, 0, Math.abs(w), Math.abs(h));
      stored.set(operation, {
        corners: rectangle(x, y, w, h),
        bits: coverage(ctx.getImageData(0, 0, width, height).data),
      });
    } finally {
      releaseCanvas(target);
    }
  }

  // Reuse the same filtered raster transform as operation replay. Storing one
  // bit per pixel also preserves disconnected islands, holes and clipped edges.
  function moved(source, operation) {
    let cache = transformed.get(operation);
    if (!cache) {
      cache = new WeakMap();
      transformed.set(operation, cache);
    }
    if (cache.has(source)) return cache.get(source);
    const target = surface();
    try {
      const marker = new ImageData(width, height);
      for (let i = 0; i < width * height; i++) if (contains(source.bits, i)) marker.data[4 * i + 3] = 255;
      target.getContext("2d").putImageData(marker, 0, 0);
      const geometry = {
        width,
        height,
        offsetX: operation.nox * width,
        offsetY: operation.noy * height,
        rotation: operation.rotation,
        scaleX: operation.scaleX,
        scaleY: operation.scaleY,
        pivotX: operation.pivotNx * width,
        pivotY: operation.pivotNy * height,
      };
      const record = {
        corners: projected(source.corners, geometry),
        bits: coverage(renderTransform(target, geometry)),
      };
      cache.set(source, record);
      return record;
    } finally {
      releaseCanvas(target);
    }
  }

  function apply(index, operation) {
    if (!operation) return;
    if (operation.type === "placeImage") {
      // A resource may be shared by multiple legacy placements. Its ref
      // cannot identify which instance moved; don't invent an identity.
      if (index.has(operation.ref)) index.set(operation.ref, null);
      else index.set(operation.ref, stored.get(operation));
    } else if (operation.type === "transform" && Array.isArray(operation.placementRefs)) {
      for (const ref of new Set(operation.placementRefs)) {
        const source = index.get(ref);
        if (source) index.set(ref, moved(source, operation));
      }
    } else if (
      [
        "transform",
        "selectionMove",
        "restoreOriginal",
        "clearLayerContent",
        "setBase",
        "bake",
        "mergeLayers",
        "flatten",
      ].includes(operation.type)
    ) {
      index.clear();
    }
  }

  function sync(journal) {
    current = new Map(archived);
    for (const operation of journal) apply(current, operation);
    for (const ref of selected) if (!current.get(ref)) selected.delete(ref);
  }

  async function load(archive, id, w, h) {
    if (id !== layerId || w !== width || h !== height) selected.clear();
    width = w;
    height = h;
    layerId = id;
    archived = new Map();
    for (const operation of archive?.operations ?? []) {
      if (!operation || (operation.layerId ?? "L0") !== id) continue;
      if (operation.type === "placeImage" && !stored.has(operation)) {
        const blob = lookupProjectBlob(archive.context.resources, operation.ref);
        if (!blob) continue;
        const bitmap = await createImageBitmap(blob);
        try {
          register(operation, bitmap);
        } finally {
          bitmap.close();
        }
      }
      apply(archived, operation);
    }
    sync([]);
  }

  function pick(image, point, modifier) {
    if (point.x >= width || point.y >= height) return false;
    const pixel = Math.floor(point.y) * width + Math.floor(point.x);
    if (!image.data[pixel * 4 + 3]) return false;
    // Later placements are on top. Repeated clicks must not cycle into the backing layer.
    let hit;
    for (const [ref, object] of current) if (object && contains(object.bits, pixel)) hit = ref;
    if (!hit) return false;
    if (modifier === "replace") selected.clear();
    if (modifier === "subtract") selected.delete(hit);
    else selected.add(hit);
    return true;
  }

  function bounds() {
    if (!selected.size) return null;
    const corners = [...selected].flatMap((ref) => current.get(ref).corners);
    const xs = corners.map((p) => p.x),
      ys = corners.map((p) => p.y);
    return {
      minX: Math.min(...xs),
      minY: Math.min(...ys),
      maxX: Math.max(...xs) - 1,
      maxY: Math.max(...ys) - 1,
    };
  }

  return {
    load,
    register,
    sync,
    pick,
    bounds,
    get size() {
      return selected.size;
    },
    get refs() {
      return [...selected];
    },
    clear: () => selected.clear(),
    // Once selected, the entire transparent rectangle can be dragged. Initial
    // selection still requires a hit on an actual source pixel.
    inside({ x, y }) {
      const box = bounds();
      return box && x >= box.minX && x < box.maxX + 1 && y >= box.minY && y < box.maxY + 1;
    },
    mask() {
      const mask = new Uint8Array(width * height);
      for (const ref of selected) {
        const { bits } = current.get(ref);
        for (let i = 0; i < mask.length; i++) if (contains(bits, i)) mask[i] = 255;
      }
      return mask;
    },
  };
}
