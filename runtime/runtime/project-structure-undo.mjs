import {
  buildStructureSnapshot,
  isStructureShape,
  projectSnapshotHistory,
  rebuildHistorySteps,
  sameStructure,
  structureAtStepIndex,
} from "./editor-history.mjs";

const crossFrameTypes = new Set(["mergeLayers", "flatten"]);
const isCrossFrame = (op) => crossFrameTypes.has(op?.type);

function operationSequences(sequences) {
  return (Array.isArray(sequences) ? sequences : []).filter((seq) => Number.isInteger(seq) && seq > 0);
}

function sameList(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function layerIds(layers) {
  return layers.flatMap((layer) => (layer?.id == null ? [] : [String(layer.id)]));
}

function planGlobalStep(globalOp, current) {
  const { snapshot, expected, contentSeq, contentSeqs } = globalOp;
  const structure = buildStructureSnapshot(snapshot, snapshot?.activeLayerId);
  if (
    !isStructureShape(structure) ||
    !Array.isArray(expected?.structIds) ||
    !Array.isArray(expected.archivedIds)
  ) {
    return null;
  }
  if (
    !sameList(layerIds(current.struct).sort(), expected.structIds) ||
    !sameList(layerIds(current.archived).sort(), expected.archivedIds)
  ) {
    return null;
  }

  return {
    structure,
    globalSequences: new Set([...operationSequences(contentSeqs), ...operationSequences([contentSeq])]),
    frameFlags: new Map(globalOp.action === "frame-to-layer" && Array.isArray(globalOp.frameFlags)
      ? globalOp.frameFlags.filter((flag) => typeof flag?.uid === "string" && typeof flag.selected === "boolean")
        .map(({ uid, selected }) => [uid, selected])
      : []),
  };
}

function planSessionStep(edit, frames, current) {
  if (edit?.baked || !Number.isInteger(edit?.floorSeq) || edit.floorSeq < 0) return null;
  const frame = frames.find(({ uid }) => uid === edit.frameUid);
  if (!frame) return null;
  const operations = frame.operations ?? [];
  if (edit.floorSeq > 0 && !operations.some((op) => op?.seq === edit.floorSeq)) return null;

  const sessionOps = operations.filter((op) => Number.isInteger(op?.seq) && op.seq > edit.floorSeq);
  const projected = projectSnapshotHistory(edit);
  if (!projected.history) {
    // Struct-only legacy sessions have two complete snapshots and no ordered pixel steps.
    if (sessionOps.length || !isStructureShape(projected.start) || !sameStructure(projected.top, current)) {
      return null;
    }
    return { frameUid: frame.uid, structure: projected.start };
  }

  const { start, steps } = rebuildHistorySteps(projected.history, sessionOps, current, isCrossFrame);
  if (!steps?.length) return null;
  const step = steps.at(-1);
  const priorSteps = steps.slice(0, -1);
  const carriers = new Set(sessionOps.filter(isCrossFrame).map((op) => op.seq));
  return {
    frameUid: frame.uid,
    structure: structureAtStepIndex(steps, start, priorSteps.length),
    globalSequences: new Set(step.seqs.filter((seq) => carriers.has(seq))),
    frameSequences: new Set(step.seqs.filter((seq) => !carriers.has(seq))),
    editSnapshot: priorSteps.length ? { ...edit, history: { start, steps: priorSteps } } : null,
  };
}

/** Restore registry order and active layer while preserving current lock states. */
export function restoreLayerStructure(layers, structure) {
  const locks = new Map(
    [...layers.registry, ...layers.archived]
      .filter((layer) => layer?.id != null)
      .map(({ id, locked }) => [id, locked === true]),
  );
  const copyLayer = (layer) => {
    if (!layer || !locks.has(layer.id)) return layer && { ...layer };
    const locked = locks.get(layer.id);
    return locked || layer.locked !== undefined ? { ...layer, locked } : { ...layer };
  };
  const registry = structure.struct.map(copyLayer);
  const activeLayerId = registry.some((layer) => layer?.id === structure.activeLayerId)
    ? structure.activeLayerId
    : (registry.findLast((layer) => layer && layer.visible !== false)?.id ?? registry[0]?.id ?? null);
  return { ...layers, registry, archived: structure.archived.map(copyLayer), activeLayerId };
}

/**
 * Plan the latest persisted editor step or global layer rollback in a normalized project manifest.
 * Callers render the listed dirty frames from their original rasters before committing the plan.
 * An unavailable or stale record leaves the input untouched and returns null.
 * @returns {{manifest: object, dirtyFrameUids: string[], frameUid: string|null}|null}
 */
export function planProjectStructureUndo(manifest) {
  const { frames, layers, batchStack } = manifest ?? {};
  if (!Array.isArray(frames) || !Array.isArray(batchStack) || !Array.isArray(layers?.archived)) return null;

  const current = buildStructureSnapshot(
    { struct: layers.registry, archived: layers.archived },
    layers.activeLayerId,
  );
  if (!isStructureShape(current)) return null;
  const index = latestProjectUndoIndex(batchStack);
  if (index < 0) return null;
  const entry = batchStack[index];
  if (hasBatchOperations(entry)) return null;

  const plan = entry.globalLayerOp
    ? planGlobalStep(entry.globalLayerOp, current)
    : planSessionStep(entry.editSnapshot, frames, current);
  if (!plan) return null;

  const nextLayers = sameStructure(current, plan.structure)
    ? layers
    : restoreLayerStructure(layers, plan.structure);
  const visibleIds = (registry) => layerIds(registry.filter((layer) => layer?.visible !== false));
  const compositeChanged = !sameList(visibleIds(layers.registry), visibleIds(nextLayers.registry));
  if (compositeChanged) nextLayers.compositeRev = (layers.compositeRev ?? 0) + 1;

  const dirtyFrameUids = [];
  const nextFrames = frames.map((frame) => {
    const operations = (frame.operations ?? []).filter(
      (op) =>
        !plan.globalSequences?.has(op?.seq) &&
        !(frame.uid === plan.frameUid && plan.frameSequences?.has(op?.seq)),
    );
    const selected = plan.frameFlags?.get(frame.uid);
    if (!compositeChanged && operations.length === (frame.operations ?? []).length && selected === undefined) return frame;

    dirtyFrameUids.push(frame.uid);
    const retained = new Set(operations.map((op) => op?.seq));
    const sessionBoundarySeqs = (frame.sessionBoundarySeqs ?? []).filter((seq) => retained.has(seq));
    const next = {
      ...frame, operations, sessionBoundarySeqs, contentDirty: true, editedBlobKey: null,
      ...(selected !== undefined && { selected }),
    };
    delete next.editedFileName;
    return next;
  });

  const previousEntries = batchStack.slice(0, index);
  if (plan.editSnapshot) previousEntries.push({ ...entry, editSnapshot: plan.editSnapshot });
  return {
    manifest: {
      ...manifest,
      layers: nextLayers,
      frames: nextFrames,
      batchStack: previousEntries.length ? previousEntries : null,
    },
    dirtyFrameUids,
    frameUid: plan.frameUid ?? null,
  };
}

/** Locate the latest saved action that can precede newer workspace pixel edits. */
export function latestProjectUndoIndex(batchStack) {
  return batchStack?.findLastIndex(
    (entry) =>
      entry && !entry.consumed && (entry.editSnapshot || entry.globalLayerOp || hasBatchOperations(entry)),
  ) ?? -1;
}

function hasBatchOperations(entry) {
  const applied = entry?.appliedSeqs;
  if (!applied) return false;
  const groups = applied instanceof Map ? [...applied.values()] : Object.values(applied);
  return groups.some((seqs) => operationSequences(seqs).length > 0);
}
