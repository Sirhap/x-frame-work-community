import { createBakeAllocator } from "./project-bake.mjs";
import { backfillSelection } from "../../../runtime/runtime/editor-selection-transform.mjs";
import { canvasToBlob, releaseCanvas } from "../../../runtime/runtime/canvas-resize.mjs";
import { buildStructureSnapshot } from "../../../runtime/runtime/editor-history.mjs";
import { replayProjectFrame } from "../../../runtime/runtime/editor-project-replay.mjs";
import {
  canvasFromProjectImage,
  createWorkspaceArchiveEdit,
  editableArchive,
  renderArchiveEditorLayers,
} from "./project-edit.mjs";

/** Match the labels for unnamed base and numbered raster layers in a project. */
export function archivedLayerName(layer) {
  if (!layer || layer.id === "L0") return layer?.name || "默认";
  return layer.name || `图层 ${layer.id.replace(/^L(?=\d+$)/, "")}`;
}

const visible = (layer) => layer?.id != null && layer.visible !== false;
const visibleIds = (registry) => registry.filter(visible).map(({ id }) => id);
const sortedIds = (registry) =>
  registry
    .filter(Boolean)
    .map(({ id }) => id)
    .sort();

/** Plan an archive registry change without mutating live canvases or history. */
function layerChange(layers, selection, { type, id = selection, name, delta, mask }, nextSeq) {
  let registry = layers.registry.filter(Boolean);
  const index = registry.findIndex((layer) => layer?.id === id);
  const layer = registry[index];
  if (!layer && type !== "add") return null;
  let activeLayerId = selection;
  let nextLayerSeq = layers.nextLayerSeq ?? 1;
  let archived = layers.archived;
  let contentOp = null;

  switch (type) {
    case "rename": {
      const nextName = name.trim().slice(0, 24) || null;
      if (id === "L0" || (layer.name ?? null) === nextName) return null;
      registry[index] = { ...layer, name: nextName };
      break;
    }
    case "visibility": {
      const nextVisible = !visible(layer);
      registry[index] = { ...layer, visible: nextVisible };
      if (id === selection && !nextVisible) activeLayerId = registry.findLast(visible)?.id ?? id;
      if (nextVisible && !registry.some((entry) => entry?.id === selection && visible(entry))) {
        activeLayerId = id;
      }
      break;
    }
    case "lock":
      registry[index] = { ...layer, locked: !layer.locked };
      break;
    case "add":
    case "split":
    case "duplicate": {
      if (type === "split" && (!visible(layer) || layer.locked)) return null;
      const usedIds = new Set([...registry, ...archived].filter(Boolean).map((entry) => entry.id));
      while (usedIds.has(`L${nextLayerSeq}`)) nextLayerSeq++;
      activeLayerId = `L${nextLayerSeq++}`;
      const insertAt = index < 0 ? registry.length : index + 1;
      registry.splice(insertAt, 0, {
        id: activeLayerId,
        name: null,
        kind: "raster",
        visible: true,
        locked: false,
      });
      if (type === "duplicate" || type === "split") {
        contentOp = {
          type: "setBase",
          layerId: activeLayerId,
          seq: nextSeq,
          base: { kind: "layerContent", from: id, ...(mask && { mask }) },
        };
      }
      break;
    }
    case "delete":
      if (id === "L0" || registry.filter(Boolean).length <= 1) return null;
      registry.splice(index, 1);
      archived = [...archived, { ...layer, order: index, archivedBy: null }];
      if (id === selection) activeLayerId = registry[index]?.id ?? registry.findLast(Boolean)?.id;
      break;
    case "move": {
      const target = index + delta;
      if (target < 0 || target >= registry.length) return null;
      registry.splice(index, 1);
      registry.splice(target, 0, layer);
      activeLayerId = id;
      break;
    }
    case "mergeDown":
    case "mergeVisible":
    case "flatten": {
      let order = visibleIds(registry);
      if (type === "mergeDown") {
        if (index === 0) return null;
        order = [registry[index - 1].id, id];
      }
      if (type === "mergeVisible" && (!visible(layer) || order.length < 2)) return null;
      if (type === "flatten" && order.length < 2) return null;

      activeLayerId =
        order.includes("L0") || type === "flatten" ? "L0" : type === "mergeDown" ? order[0] : id;
      const included = new Set(type === "flatten" ? registry.map(({ id }) => id) : order);
      included.delete(activeLayerId);
      if (!included.size) return null;
      archived = [
        ...archived,
        ...registry.flatMap((entry, order) =>
          included.has(entry.id) ? [{ ...entry, order, archivedBy: nextSeq }] : [],
        ),
      ];
      registry = registry.filter((entry) => !included.has(entry.id));
      contentOp = {
        type: type === "flatten" ? "flatten" : "mergeLayers",
        layerId: activeLayerId,
        seq: nextSeq,
        order,
      };
      break;
    }
    default:
      return null;
  }
  return { next: { ...layers, registry, archived, activeLayerId, nextLayerSeq }, contentOp };
}

/** Snapshot the source before publishing either half of a cut. Other frames get only the empty layer. */
async function prepareLayerCut(frame, archive, layerId, action, seq) {
  const { mask, fillColor } = action;
  if (!mask) return { operation: { type: "clearLayerContent", layerId, seq } };
  const surfaces = await renderArchiveEditorLayers(frame, archive, layerId);
  const raster = document.createElement("canvas");
  try {
    const layer = surfaces[1];
    raster.width = layer.width;
    raster.height = layer.height;
    const image = layer.getContext("2d").getImageData(0, 0, layer.width, layer.height);
    backfillSelection(image, mask, fillColor);
    raster.getContext("2d").putImageData(image, 0, 0);
    const blob = await canvasToBlob(raster);
    if (!blob) throw new Error("无法保存拆分后的源图层");
    const allocate = createBakeAllocator({ ...archive.context, nextSeq: seq }, layerId);
    const operation = allocate(archive.operations, []);
    const { resources } = archive.context;
    return {
      operation,
      resources: { ...resources, blobs: { ...resources.blobs, [operation.ref]: blob } },
    };
  } finally {
    releaseCanvas(raster);
    for (const surface of surfaces) if (surface && surface !== frame.canvas) releaseCanvas(surface);
  }
}

/**
 * Commit one global registry change after all affected frames can replay the new composite.
 * @param {object} frame Frame whose editor is displaying the controls.
 * @param {object[]} workspaceFrames Entire workset, including unselected frames.
 * @param {string} selection Current editor layer, which can differ from the last saved selection.
 * @param {{type: "add"|"delete"|"duplicate"|"split"|"flatten"|"lock"|"mergeDown"|"mergeVisible"|"move"|"rename"|"visibility", id?: string, name?: string, delta?: number, mask?: Uint8Array, cut?: boolean, fillColor?: string}} action
 * @param {() => boolean} isCurrent Check the invoking editor is still active.
 * @returns {Promise<boolean>}
 */
export async function applyArchivedLayerChange(frame, workspaceFrames, selection, action, isCurrent) {
  const current = editableArchive(frame);
  if (!current) return false;
  const { context } = current;
  const { layers, batchStack, nextSeq, resources } = context;
  const change = layerChange(layers, selection, action, nextSeq);
  if (!change) return false;
  const { next, contentOp } = change;
  const before = visibleIds(layers.registry);
  const after = visibleIds(next.registry);
  const baseChanged = before.includes("L0") !== after.includes("L0");
  const orderChanged = (left, right) =>
    left.length !== right.length || left.some((id, index) => id !== right[index]);
  let compositeChanged = Boolean(contentOp) || baseChanged;
  if (!compositeChanged && orderChanged(before, after)) {
    // Non-base layers start transparent. A reset with no target may affect every layer.
    const used = new Set(["L0"]);
    for (const item of workspaceFrames) {
      for (const op of item.archiveEdit?.operations ?? []) used.add(op?.layerId ?? null);
    }
    const painted = (id) => used.has(id);
    compositeChanged = used.has(null) || orderChanged(before.filter(painted), after.filter(painted));
  }
  if (compositeChanged) next.compositeRev = (layers.compositeRev ?? 0) + 1;
  const entries = workspaceFrames.map((frame) => ({
    frame,
    archive: editableArchive(frame),
    existing: frame.archiveEdit,
    operations: frame.archiveEdit?.operations,
    canvas: frame.canvas,
  }));
  if (entries.some(({ existing, archive }) => existing && archive?.context !== context)) {
    throw new Error("当前帧尺寸或工程已更改，无法调整图层");
  }
  const stillCurrent = () =>
    isCurrent() &&
    context.layers === layers &&
    context.resources === resources &&
    context.batchStack === batchStack &&
    context.nextSeq === nextSeq &&
    entries.every(
      ({ frame, existing, operations, canvas }) =>
        frame.archiveEdit === existing && existing?.operations === operations && frame.canvas === canvas,
    );

  const split = action.type === "split";
  const cut =
    split && action.cut ? await prepareLayerCut(frame, current, selection, action, nextSeq + 1) : null;
  const edits = [contentOp, cut?.operation].filter(Boolean);
  const staged = [];
  let committed = false;
  try {
    if (compositeChanged) {
      for (const entry of entries) {
        if (!stillCurrent()) return false;
        if (split && entry.archive !== current) continue;
        if (!entry.archive && !baseChanged && !contentOp) continue;
        const archive = entry.archive ?? (await createWorkspaceArchiveEdit(entry.frame, workspaceFrames));
        const { frame } = entry;
        const canvas = await canvasFromProjectImage(
          archive.originalBlob ?? frame.blob,
          frame.width,
          frame.height,
        );
        const operations = edits.length ? [...archive.operations, ...edits] : archive.operations;
        staged.push({ frame, archive, canvas, operations });
        await replayProjectFrame(canvas, operations, {
          registry: next.registry,
          resources: cut?.resources ?? resources,
          sessionBoundarySeqs: archive.sessionBoundarySeqs,
        });
      }
    }
    if (!stillCurrent()) return false;

    for (const { frame, archive, canvas, operations } of staged) {
      frame.canvas = archive.canvas = canvas;
      frame.archiveEdit = archive;
      archive.operations = operations;
      archive.dirty = true;
    }
    if (action.type !== "lock") {
      context.batchStack = [
        ...(batchStack ?? []),
        {
          globalLayerOp: {
            action: action.type,
            snapshot: buildStructureSnapshot(
              { struct: layers.registry, archived: layers.archived },
              selection,
            ),
            expected: { structIds: sortedIds(next.registry), archivedIds: sortedIds(next.archived) },
            frameCount: workspaceFrames.length,
            contentSeqs: edits.map(({ seq }) => seq),
            lastPixelSeq: nextSeq - 1,
          },
        },
      ];
      for (const { frame } of entries) {
        if (frame.archiveEdit) frame.archiveEdit.redoEntries = [];
      }
    }
    context.registry = next.registry;
    context.layers = next;
    context.activeLayerId = next.activeLayerId;
    if (cut?.resources) context.resources = cut.resources;
    context.nextSeq = nextSeq + edits.length;
    context.structureDirty = true;
    committed = true;
    return true;
  } finally {
    if (!committed) for (const { canvas } of staged) releaseCanvas(canvas);
  }
}
