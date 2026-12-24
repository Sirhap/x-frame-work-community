import { canvasToBlob } from "../../../runtime/runtime/canvas-resize.mjs";
import { defaultLayerRegistry } from "../../../runtime/runtime/project-manifest.mjs";
import { latestProjectUndoIndex } from "../../../runtime/runtime/project-structure-undo.mjs";
import { buildStructureSnapshot } from "../../../runtime/runtime/editor-history.mjs";
import {
  applyArchiveStructure, archiveEditContext, canRedoArchiveEdit, createWorkspaceArchiveEdit,
  editableArchive, redoArchiveEdit, undoArchivedStructure,
} from "./project-edit.mjs";

const ACTION = "frame-to-layer";
const MAX_STAGED_PIXELS = 64 * 1024 * 1024;
const MAX_PLACEMENTS = 5000;
const ids = (layers) => layers.map(({ id }) => id).sort();

function indexOfUndo(context) {
  return latestProjectUndoIndex(context?.batchStack);
}

function topUndo(context) {
  return context?.batchStack?.[indexOfUndo(context)]?.globalLayerOp;
}

/** Prepare a separate shared raster layer for each source frame, retaining all original frames. */
export async function convertFramesToLayers(workspaceFrames, sourceFrames, isCurrent) {
  const sourceSet = new Set(sourceFrames);
  const sources = workspaceFrames.filter((frame) => sourceSet.has(frame));
  if (!sources.length || !isCurrent()) return false;
  const placements = workspaceFrames.length * sources.length;
  const stagedPixels = [...workspaceFrames, ...sources].reduce((sum, { canvas }) =>
    sum + canvas.width * canvas.height, 0);
  if (placements > MAX_PLACEMENTS || stagedPixels > MAX_STAGED_PIXELS) {
    throw new Error("转为图层涉及的素材过多，请减少选中帧或缩小画布");
  }

  const context = workspaceFrames.map(editableArchive).find(Boolean)?.context ?? archiveEditContext({
    frames: [],
    layers: { registry: defaultLayerRegistry(), archived: [], activeLayerId: "L0", nextSeq: 1 },
    batchStack: null,
  }, { blobs: {}, masks: {} });
  const { layers, resources, batchStack, nextSeq } = context;
  const entries = workspaceFrames.map((frame) => ({
    frame, archive: editableArchive(frame), existing: frame.archiveEdit ?? null, sourceCanvas: frame.canvas,
    selected: frame.selected !== false,
  }));
  if (entries.some(({ archive, existing }) => existing && archive?.context !== context)) {
    throw new Error("工程帧已更改，无法安全保留图层历史");
  }
  const stillCurrent = () => isCurrent() && context.layers === layers && context.resources === resources &&
    context.batchStack === batchStack && context.nextSeq === nextSeq && entries.every((entry) =>
      entry.sourceCanvas === entry.frame.canvas && entry.existing === (entry.frame.archiveEdit ?? null) &&
      entry.selected === (entry.frame.selected !== false),
    );
  const layerIds = new Set([...layers.registry, ...layers.archived].map(({ id }) => id));
  const registry = [...layers.registry];
  const blobs = { ...resources.blobs };
  const placementsByLayer = [];
  let layerSeq = Math.max(Number(layers.nextLayerSeq) || 1, 1);
  let blobSeq = 1;
  for (const source of sources) {
    if (!stillCurrent()) return false;
    let layerId;
    do layerId = "L" + layerSeq++;
    while (layerIds.has(layerId));
    let ref;
    do ref = "b" + blobSeq++;
    while (Object.hasOwn(blobs, ref));
    const blob = await canvasToBlob(source.canvas);
    if (!blob) throw new Error("无法保存源帧的图层像素");
    blobs[ref] = blob;
    registry.push({ id: layerId, name: null, visible: true, locked: false, kind: "raster" });
    placementsByLayer.push({ layerId, ref });
  }

  for (const entry of entries) {
    if (!stillCurrent()) return false;
    entry.archive ??= await createWorkspaceArchiveEdit(entry.frame, workspaceFrames, context);
    entry.operations = entry.archive.operations;
  }
  if (!stillCurrent()) return false;

  // The organizer guards against an empty workset. Keep direct callers lossless as well.
  const keepWorkset = !entries.some(({ frame, selected }) => selected && !sourceSet.has(frame));
  const frameFlags = keepWorkset ? [] : entries
    .filter(({ frame, selected }) => selected && sourceSet.has(frame))
    .map(({ frame, selected }) => ({ uid: frame.uid, selected }));
  let seq = nextSeq;
  const added = entries.map(() => []);
  const contentSeqs = [];
  for (const placement of placementsByLayer) {
    for (const group of added) {
      const operation = { type: "placeImage", ...placement, nx: 0, ny: 0, nw: 1, nh: 1, seq: seq++ };
      group.push(operation);
      contentSeqs.push(operation.seq);
    }
  }

  const nextLayers = {
    ...layers, registry, activeLayerId: placementsByLayer.at(-1).layerId, nextLayerSeq: layerSeq,
    compositeRev: (layers.compositeRev ?? 0) + 1,
  };
  const nextBatch = [...(batchStack ?? []), {
    globalLayerOp: {
      action: ACTION, contentSeqs, frameFlags, frameCount: entries.length,
      snapshot: buildStructureSnapshot({ struct: layers.registry, archived: layers.archived }, layers.activeLayerId),
      expected: { structIds: ids(registry), archivedIds: ids(layers.archived) },
      lastPixelSeq: nextSeq - 1,
    },
  }];
  const converted = new Set(frameFlags.map(({ uid }) => uid));
  const nextFrames = entries.map(({ frame, archive }, index) => ({
    uid: frame.uid,
    operations: [...archive.operations, ...added[index]],
    sessionBoundarySeqs: [...archive.sessionBoundarySeqs, ...added[index].map(({ seq }) => seq)],
    ...(converted.has(frame.uid) && { selected: false }),
  }));
  const committed = await applyArchiveStructure(context, entries, {
    frames: nextFrames, layers: nextLayers, batchStack: nextBatch, resources: { ...resources, blobs }, nextSeq: seq,
  }, stillCurrent);
  if (committed) {
    for (const { frame, archive, sourceCanvas } of entries) {
      frame.originalCanvas ??= sourceCanvas;
      archive.redoEntries.length = 0;
    }
  }
  return committed;
}

/** Expose the current project-wide action without treating unrelated history as frame conversion. */
export function frameLayerHistory(frames) {
  const archive = frames.map(editableArchive).find(Boolean);
  const undo = topUndo(archive?.context);
  const newer = undo?.lastPixelSeq ?? -1;
  const canUndo = undo?.action === ACTION && undo.frameCount === frames.length &&
    frames.every((frame) => {
      const entry = editableArchive(frame);
      return entry?.context === archive.context && !entry.undoSeqs.some((seq) => seq > newer);
    });
  const redo = frames.find((frame) => {
    const entry = editableArchive(frame);
    const structure = entry?.redoEntries.at(-1)?.structure;
    if (!structure) return false;
    const previous = structure.batchStack?.[latestProjectUndoIndex(structure.batchStack)]?.globalLayerOp;
    return previous?.action === ACTION && canRedoArchiveEdit(entry, frames);
  });
  return { undo: canUndo ? frames.find((frame) => editableArchive(frame) === archive) : null, redo };
}

export async function changeFrameLayerHistory(frames, action, isCurrent) {
  const frame = frameLayerHistory(frames)[action];
  if (!frame) return false;
  return action === "undo" ? undoArchivedStructure(frame, frames, isCurrent)
    : redoArchiveEdit(frame, editableArchive(frame), isCurrent, frames);
}
