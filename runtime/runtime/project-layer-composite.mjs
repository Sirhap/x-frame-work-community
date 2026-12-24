import { opsNeedOriginalSnapshot } from "./editor-pixel-replay.mjs";

const resetTypes = new Set(["restoreOriginal", "clearLayerContent", "setBase", "bake"]);
const mergeTypes = new Set(["mergeLayers", "flatten"]);

export function lookupProjectBlob(resources, key) {
  const blobs = resources?.blobs;
  if (key == null || !blobs) return null;
  if (typeof blobs.get === "function") return blobs.get(key) ?? null;
  return Object.hasOwn(blobs, key) ? blobs[key] : null;
}

function defaultBase(layerId) {
  return { kind: layerId === "L0" ? "frame" : "empty" };
}

function resetBase(op, layerId, resources, sequences) {
  if (op.type === "restoreOriginal") return defaultBase(layerId);
  if (op.type === "clearLayerContent") return { kind: "empty" };
  if (op.type === "bake") {
    const deps = Array.isArray(op.deps) ? op.deps : [];
    if (deps.some((seq) => Number.isInteger(seq) && !sequences.has(seq))) return null;
  }
  const base = op.type === "bake" ? { kind: "raster", ref: op.ref } : op.base;
  switch (base?.kind) {
    case "empty":
    case "frame":
      return base;
    case "raster":
      return typeof base.ref === "string" && base.ref && lookupProjectBlob(resources, base.ref) ? base : null;
    case "layerContent":
      return typeof base.from === "string" &&
        base.from &&
        (base.mask == null || typeof base.mask.length === "number")
        ? base
        : null;
    default:
      return null;
  }
}

function layerPlan(ops, layerId, cursor, resources, sequences) {
  let base = defaultBase(layerId);
  let reset = 0;
  for (let index = ops.length - 1; index >= 0; index--) {
    const op = ops[index];
    if (!(op.seq <= cursor && resetTypes.has(op.type)) || (op.layerId != null && op.layerId !== layerId))
      continue;
    const next = resetBase(op, layerId, resources, sequences);
    if (!next) continue;
    base = next;
    reset = op.seq;
    break;
  }
  const drawing = ops.filter(
    (op) => op.layerId === layerId && op.seq > reset && op.seq <= cursor && !resetTypes.has(op.type),
  );
  return { base, reset, drawing };
}


export function originalLayerHistory(operations, layerId, resources) {
  if (layerId === "L0") return [];
  const ops = operations.filter((op) => Number.isInteger(op?.seq));
  const first = ops.find((op) => op.layerId === layerId);
  const cutoff = first?.type === "placeImage"
    ? first.seq
    : layerPlan(ops, layerId, Infinity, resources, new Set(ops.map((op) => op.seq))).reset;
  return ops.filter((op) => op.seq <= cutoff);
}

function canvasOf(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function maskLayer(ctx, mask, width, height) {
  if (mask == null) return;
  const image = ctx.getImageData(0, 0, width, height);
  const pixels = Math.min(mask.length, width * height);
  for (let index = 0; index < pixels; index++) {
    if (!mask[index]) image.data.fill(0, 4 * index, 4 * index + 4);
  }
  ctx.putImageData(image, 0, 0);
}

function splitSessions(drawing, boundaries, reset, before) {
  const segments = [];
  let lastStart = -1;
  for (const op of drawing) {
    const preceding = before(op.seq);
    let start = reset;
    for (const boundary of boundaries) {
      if (boundary <= preceding && boundary > start) start = boundary;
    }
    if (start !== lastStart) {
      lastStart = start;
      segments.push([]);
    }
    segments.at(-1).push(op);
  }
  return segments;
}

/** Restore the archive's visible layer stack from its original frame and saved operation chain. */
export async function compositeProjectLayers(
  canvas,
  { operations, registry, resources, replay, sessionBoundarySeqs = [], layerGroups },
) {
  const { width, height } = canvas;
  const ops = operations.filter((op) => Number.isInteger(op?.seq));
  const sequences = new Set(ops.map(({ seq }) => seq));
  const sorted = [...sequences].sort((left, right) => left - right);
  const visible = registry.filter((layer) => layer?.id != null && layer.visible !== false);
  const cache = new Map();
  const visiting = new Set();

  function before(seq) {
    let lower = 0;
    for (const current of sorted) {
      if (current >= seq) break;
      lower = current;
    }
    return lower;
  }

  async function drawBase(ctx, base, reset) {
    switch (base.kind) {
      case "frame":
        ctx.drawImage(canvas, 0, 0);
        break;
      case "raster": {
        const image = await createImageBitmap(lookupProjectBlob(resources, base.ref));
        try {
          ctx.drawImage(image, 0, 0, width, height);
        } finally {
          image.close();
        }
        break;
      }
      case "layerContent": {
        const cursor = before(reset);
        ctx.drawImage(await renderLayer(base.from, cursor, cursor), 0, 0);
        maskLayer(ctx, base.mask, width, height);
        break;
      }
    }
  }

  async function readOriginalSnapshot(layerId, cursor, surface, drawing) {
    if (!opsNeedOriginalSnapshot(drawing)) return null;
    if (layerId === "L0") return canvas.getContext("2d").getImageData(0, 0, width, height);
    const first = ops.find((op) => op.layerId === layerId && op.seq <= cursor);
    const original =
      first?.type === "placeImage" && first.seq < cursor
        ? await renderLayer(layerId, first.seq, first.seq)
        : surface;
    return original.getContext("2d").getImageData(0, 0, width, height);
  }

  async function drawSession(surface, operations, layerId, liveCursor, originalSnapshot) {
    const ctx = surface.getContext("2d");
    const initialSnapshot = operations.some((op) => op.restoreTarget === "saved")
      ? ctx.getImageData(0, 0, width, height)
      : null;
    const options = { resources, initialSnapshot, originalSnapshot };
    let pending = [];
    for (const op of operations) {
      if (!mergeTypes.has(op.type)) {
        pending.push(op);
        continue;
      }
      if (pending.length) await replay(surface, pending, options);
      pending = [];
      if (!Array.isArray(op.order) || !op.order.length) continue;
      ctx.clearRect(0, 0, width, height);
      for (const id of op.order) {
        if (id == null) continue;
        // The target is replayed immediately before the merge. Other layers follow the live cursor.
        const sourceCursor = id === layerId ? before(op.seq) : liveCursor;
        const source = await renderLayer(id, sourceCursor, liveCursor);
        ctx.drawImage(source, 0, 0);
      }
    }
    if (pending.length) await replay(surface, pending, options);
  }

  async function renderLayer(layerId, cursor, liveCursor) {
    const visit = JSON.stringify([layerId, String(cursor)]);
    const key = JSON.stringify([visit, String(liveCursor)]);
    const saved = cache.get(key);
    if (saved) return saved;
    const surface = canvasOf(width, height);
    if (visiting.has(visit)) return surface;
    visiting.add(visit);
    try {
      const { base, reset, drawing } = layerPlan(ops, layerId, cursor, resources, sequences);
      const ctx = surface.getContext("2d");
      await drawBase(ctx, base, reset);
      const originalSnapshot = await readOriginalSnapshot(layerId, cursor, surface, drawing);
      for (const session of splitSessions(drawing, sessionBoundarySeqs, reset, before)) {
        await drawSession(surface, session, layerId, liveCursor, originalSnapshot);
      }
      cache.set(key, surface);
      return surface;
    } finally {
      visiting.delete(visit);
    }
  }

  const rendered = new Map();
  for (const layer of visible) rendered.set(layer.id, await renderLayer(layer.id, Infinity, Infinity));
  if (layerGroups) {
    return layerGroups.map((ids) => {
      if (!ids.length) return null;
      const surface = canvasOf(width, height);
      const context = surface.getContext("2d");
      for (const id of ids) {
        const layer = rendered.get(id);
        if (layer) context.drawImage(layer, 0, 0);
      }
      return surface;
    });
  }
  // Keep the source available to recursive base references until every layer is finished.
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, width, height);
  for (const layer of rendered.values()) ctx.drawImage(layer, 0, 0);
}
