import { bakeBatchLayer, createBakeAllocator } from "./project-bake.mjs";
import { releaseCanvas } from "../../../runtime/runtime/canvas-resize.mjs";
import { replayProjectFrame } from "../../../runtime/runtime/editor-project-replay.mjs";
import { latestProjectUndoIndex } from "../../../runtime/runtime/project-structure-undo.mjs";
import {
  applyArchiveStructure,
  archiveOptions,
  canvasFromProjectImage,
  createWorkspaceArchiveEdit,
  editableArchive,
} from "./project-edit.mjs";

/** Stage every replay independently and publish the entire batch only after it succeeds. */
async function replayBatch(source, frames, isCurrent, prepare, { signal, onProgress } = {}) {
  const context = editableArchive(source)?.context;
  if (!context || !frames.length) return false;
  const { layers, batchStack, nextSeq, resources } = context;
  const inputs = frames.map((frame) => ({
    frame,
    canvas: frame.canvas,
    archive: editableArchive(frame),
    operations: frame.archiveEdit?.operations,
  }));
  const stillCurrent = () =>
    !signal?.aborted &&
    isCurrent() &&
    editableArchive(source)?.context === context &&
    context.layers === layers &&
    context.resources === resources &&
    context.batchStack === batchStack &&
    context.nextSeq === nextSeq &&
    inputs.every(
      ({ frame, canvas, archive, operations }) =>
        frame.canvas === canvas &&
        editableArchive(frame) === archive &&
        frame.archiveEdit?.operations === operations,
    );

  const staged = [];
  const rasters = {};
  let applied = false;
  try {
    for (const [index, { frame, archive: existing }] of inputs.entries()) {
      if (!stillCurrent()) return false;
      if (existing && existing.context !== context) throw new Error("目标帧不属于当前工程");
      const archive = existing ?? (await createWorkspaceArchiveEdit(frame, [source]));
      if (signal?.aborted) return false;
      const next = await prepare(archive, frame);
      if (signal?.aborted) return false;
      if (!next) {
        onProgress?.(index + 1);
        continue;
      }
      const { operations, sessionBoundarySeqs } = next;
      const canvas = await canvasFromProjectImage(
        archive.originalBlob ?? frame.blob,
        frame.width,
        frame.height,
      );
      const entry = { frame, archive, operations, sessionBoundarySeqs, canvas };
      staged.push(entry);
      if (signal?.aborted) return false;
      const options = { ...archiveOptions(archive), sessionBoundarySeqs };
      if (next.bake) {
        const { ref, seq, layerId } = next.bake;
        rasters[ref] = await bakeBatchLayer(canvas, operations, options, layerId);
        entry.operations = [...archive.operations, next.bake];
        entry.sessionBoundarySeqs = [...archive.sessionBoundarySeqs, seq];
      } else {
        await replayProjectFrame(canvas, operations, options);
      }
      onProgress?.(index + 1);
    }
    if (!staged.length || !stillCurrent()) return false;
    if (Object.keys(rasters).length) {
      context.resources = { ...resources, blobs: { ...resources.blobs, ...rasters } };
    }
    for (const { frame, archive, canvas, operations, sessionBoundarySeqs } of staged) {
      frame.canvas = archive.canvas = canvas;
      frame.archiveEdit = archive;
      archive.operations = operations;
      archive.sessionBoundarySeqs = sessionBoundarySeqs;
      archive.redoEntries.length = 0;
      archive.dirty = true;
    }
    applied = true;
    return true;
  } finally {
    if (!applied) for (const { canvas } of staged) releaseCanvas(canvas);
  }
}

/**
 * Record a pixel batch for the target frames while retaining the source edits.
 * Cancellation before publication releases all staged canvases and leaves target histories intact.
 * @param {(target: object, recorded: object[], archive: object) => object[] | Promise<object[]>} [resolveJournal]
 * @param {{signal?: AbortSignal, onProgress?: (done: number) => void, bake?: boolean}} [task]
 */
export async function commitArchiveBatch(
  source,
  targets,
  journal,
  isCurrent,
  layerId,
  resolveJournal = (_target, recorded) => recorded,
  task,
) {
  if (!journal.length || !targets.length) return false;
  const context = editableArchive(source)?.context;
  const layer = context?.registry.find((entry) => entry?.id === layerId);
  if (!layer || layer.locked || layer.visible === false) throw new Error("当前图层不可编辑");
  if (
    targets.some(
      (target) => target === source || target.width !== source.width || target.height !== source.height,
    )
  ) {
    throw new Error("目标帧与源帧不匹配");
  }
  const recorded = journal.map((operation, index) => ({
    ...operation,
    layerId,
    seq: context.nextSeq + index,
  }));
  const usesSavedPixels = recorded.some(({ restoreTarget }) => restoreTarget === "saved");
  const allocateBake = task?.bake ? createBakeAllocator(context, layerId) : null;
  const appliedSeqs = new Map();
  const prepare = async (archive, target) => {
    const targetOperations = await resolveJournal(target, recorded, archive);
    if (!targetOperations.length) return null;
    const boundary = archive.operations.at(-1)?.seq;
    const sessionBoundarySeqs =
      usesSavedPixels && Number.isInteger(boundary) && !archive.sessionBoundarySeqs.includes(boundary)
        ? [...archive.sessionBoundarySeqs, boundary]
        : archive.sessionBoundarySeqs;
    const bake = allocateBake?.(archive.operations, targetOperations);
    appliedSeqs.set(target.uid, bake ? [bake.seq] : targetOperations.map(({ seq }) => seq));
    return { operations: [...archive.operations, ...targetOperations], sessionBoundarySeqs, bake };
  };
  const applied = await replayBatch(source, targets, isCurrent, prepare, task);
  if (!applied) return false;
  context.nextSeq += allocateBake ? appliedSeqs.size : recorded.length;
  context.batchStack = [
    ...(context.batchStack ?? []),
    {
      appliedSeqs: Object.fromEntries(appliedSeqs),
      firstPixelSeq: recorded[0].seq,
    },
  ];
  context.structureDirty = true;
  return true;
}

function retractableBatchIndex(stack) {
  const index = latestProjectUndoIndex(stack);
  const batch = stack?.[index];
  if (!batch?.appliedSeqs || batch.globalLayerOp) return -1;
  return Object.values(batch.appliedSeqs).some((seqs) => Array.isArray(seqs) && seqs.length > 0) ? index : -1;
}

/** Whether the latest saved archive action has a retractable group of target edits. */
export function hasRetractableArchiveBatch(archive) {
  return retractableBatchIndex(archive?.context.batchStack) >= 0;
}

function withoutBatchEdits(archive, localSequences, globalSequences) {
  const operations = archive.operations.filter(
    (operation) => !globalSequences.has(operation?.seq) && !localSequences?.has(operation?.seq),
  );
  const retained = operations.map(({ seq }) => seq).sort((a, b) => a - b);
  const boundaries = [...archive.sessionBoundarySeqs].sort((a, b) => a - b);
  const sessionBoundarySeqs = new Set();
  let index = 0;
  // A removed batch operation can mark the start of a later saved-eraser session.
  for (const boundary of boundaries) {
    while (index < retained.length && retained[index] <= boundary) index++;
    if (index > 0) sessionBoundarySeqs.add(retained[index - 1]);
  }
  return { operations, sessionBoundarySeqs: [...sessionBoundarySeqs] };
}

/** A merge is recorded on every frame even when the batch references only one of them. */
function restoreMergedLayers(layers, sequences) {
  const registry = layers.registry.slice();
  const archived = layers.archived.filter((layer) => !sequences.has(layer?.archivedBy));
  for (const seq of [...sequences].sort((a, b) => b - a)) {
    const sources = layers.archived.filter((layer) => layer?.archivedBy === seq);
    sources.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    for (const { order, ...layer } of sources) {
      if (registry.some((existing) => existing?.id === layer.id)) continue;
      registry.splice(Math.max(0, order ?? registry.length), 0, layer);
    }
  }
  return { ...layers, registry, archived, compositeRev: (layers.compositeRev ?? 0) + 1 };
}

/** Reclaim only this undone batch's known allocations, not arbitrary archived resources. */
export function reclaimUndoneBakes(context, refs, frames) {
  if (!refs.size) return;
  const seen = new WeakSet();
  function visit(value) {
    if (!refs.size || !value || typeof value !== "object" || seen.has(value) ||
        value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return;
    seen.add(value);
    if (typeof value.ref === "string") refs.delete(value.ref);
    for (const entry of Object.values(value)) visit(entry);
  }
  visit(context.batchStack);
  visit(context.layers);
  for (const frame of frames) {
    const archive = frame?.archiveEdit;
    if (archive?.context !== context) continue;
    visit(archive.operations);
    visit(archive.redoEntries);
  }
  if (!refs.size) return;
  const blobs = { ...context.resources.blobs };
  for (const ref of refs) {
    if (!Object.hasOwn(blobs, ref)) continue;
    // Do not reassign a resource key while older archive versions are still open.
    context.bakeResourceHighWater = Math.max(context.bakeResourceHighWater ?? 0, Number(ref.slice(1)));
    delete blobs[ref];
  }
  context.resources = { ...context.resources, blobs };
}

/** Remove the latest batch's recorded operations across all surviving targets. */
export async function undoArchiveBatch(source, frames, isCurrent, retainedFrames = () => []) {
  const context = editableArchive(source)?.context;
  const stack = context?.batchStack;
  const index = retractableBatchIndex(stack);
  if (index < 0) return false;
  const batch = stack[index];
  const sequences = new Map(
    Object.entries(batch.appliedSeqs).map(([uid, seqs]) => [uid, new Set(Array.isArray(seqs) ? seqs : [])]),
  );
  const remaining = stack.slice();
  if (batch.editSnapshot) {
    // A v3 batch can also carry the source's own edit session, which is undone separately.
    const sourceSession = { ...batch };
    delete sourceSession.appliedSeqs;
    delete sourceSession.firstPixelSeq;
    remaining[index] = sourceSession;
  } else remaining.splice(index, 1);
  const nextStack = remaining.length ? remaining : null;
  const targets = frames.filter(({ uid }) => sequences.get(uid)?.size);
  const globalSequences = new Set();
  const detachedBakes = new Set();
  for (const target of targets) {
    for (const op of editableArchive(target)?.operations ?? []) {
      if (!sequences.get(target.uid).has(op?.seq)) continue;
      if (op.type === "mergeLayers" || op.type === "flatten") globalSequences.add(op.seq);
      if (op.type === "bake" && Array.isArray(op.resolvedOperations) && /^b\d+$/.test(op.ref)) {
        detachedBakes.add(op.ref);
      }
    }
  }

  if (globalSequences.size) {
    const entries = [];
    const records = [];
    for (const frame of frames) {
      const archive = editableArchive(frame);
      if (!archive) continue;
      if (archive.context !== context) return false;
      entries.push({ frame, archive, operations: archive.operations });
      records.push(withoutBatchEdits(archive, sequences.get(frame.uid), globalSequences));
    }
    const next = {
      layers: restoreMergedLayers(context.layers, globalSequences),
      frames: records,
      batchStack: nextStack,
    };
    if (!(await applyArchiveStructure(context, entries, next, isCurrent))) return false;
    for (const { archive } of entries) {
      archive.redoEntries.length = 0;
      const retained = new Set(archive.operations.map(({ seq }) => seq));
      archive.undoSeqs = archive.undoSeqs.filter((seq) => retained.has(seq));
    }
    reclaimUndoneBakes(context, detachedBakes, [...frames, ...retainedFrames()]);
    return true;
  }

  // A deleted final target still needs its batch history cleared.
  if (targets.length) {
    const undone = await replayBatch(source, targets, isCurrent, (archive, { uid }) =>
      withoutBatchEdits(archive, sequences.get(uid), globalSequences),
    );
    if (!undone) return false;
  } else if (!isCurrent()) return false;
  context.batchStack = nextStack;
  reclaimUndoneBakes(context, detachedBakes, [...frames, ...retainedFrames()]);
  context.structureDirty = true;
  return true;
}
