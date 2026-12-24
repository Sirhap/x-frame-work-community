import { canvasToBlob, releaseCanvas } from "../../../runtime/runtime/canvas-resize.mjs";
import { replayProjectFrame } from "../../../runtime/runtime/editor-project-replay.mjs";

/** Reserve raster keys in the project's b1, b2, ... namespace without publishing provisional blobs. */
export function createBakeAllocator(context, layerId) {
  let resourceIndex = context.bakeResourceHighWater ?? 0;
  for (const key of Object.keys(context.resources.blobs)) {
    const match = /^b(\d+)$/.exec(key);
    if (match && Number.isSafeInteger(Number(match[1])))
      resourceIndex = Math.max(resourceIndex, Number(match[1]));
  }
  let nextSeq = context.nextSeq;
  return (previous, resolved) => {
    const deps = new Set();
    for (const op of previous) {
      if (
        (op.type === "mergeLayers" || op.type === "flatten") &&
        Number.isInteger(op.seq) &&
        op.seq < nextSeq
      )
        deps.add(op.seq);
    }
    // Resolved edits document the tracking result. Only the bake itself participates in replay.
    const resolvedOperations = resolved.map(({ seq, ...operation }) => operation);
    return {
      type: "bake",
      seq: nextSeq++,
      ref: "b" + ++resourceIndex,
      layerId,
      deps: [...deps],
      resolvedOperations,
    };
  };
}

/**
 * Render the existing chain and matched edits once. The project stores the active layer alone,
 * while the displayed canvas also includes every other visible layer.
 */
export async function bakeBatchLayer(canvas, operations, options, layerId) {
  const visible = options.registry.filter((layer) => layer && layer.visible !== false).map(({ id }) => id);
  let layer;
  let composite;
  try {
    if (visible.length === 1) {
      await replayProjectFrame(canvas, operations, options);
    } else {
      [layer, composite] = await replayProjectFrame(canvas, operations, {
        ...options,
        layerGroups: [[layerId], visible],
      });
      const ctx = canvas.getContext("2d");
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(composite, 0, 0);
    }
    const blob = await canvasToBlob(layer ?? canvas);
    if (!blob) throw new Error("无法编码智能批量图层");
    return blob;
  } finally {
    releaseCanvas(layer);
    releaseCanvas(composite);
  }
}
