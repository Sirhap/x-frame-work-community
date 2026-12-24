import { canvasToBlob, releaseCanvas } from "../../../runtime/runtime/canvas-resize.mjs";
import { replayProjectFrame } from "../../../runtime/runtime/editor-project-replay.mjs";
import { collectFrameCounters, defaultLayerRegistry } from "../../../runtime/runtime/project-manifest.mjs";
import { latestProjectUndoIndex, planProjectStructureUndo, restoreLayerStructure } from "../../../runtime/runtime/project-structure-undo.mjs";

/** Decode a saved raster into its archive slot without resampling the source. */
export async function canvasFromProjectImage(blob, targetWidth, targetHeight) {
  const image = await createImageBitmap(blob);
  try {
    const width = targetWidth || image.width;
    const height = targetHeight || image.height;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const offsetX = Math.max(0, Math.floor((width - image.width) / 2));
    const offsetY = Math.max(0, Math.floor((height - image.height) / 2));
    canvas.getContext("2d").drawImage(image, offsetX, offsetY);
    return canvas;
  } finally {
    image.close();
  }
}

/** Set up the state shared by all frames in a versioned project. */
export function archiveEditContext(manifest, resources) {
  const { registry, activeLayerId, nextSeq } = manifest.layers;
  return {
    registry,
    resources,
    activeLayerId,
    layers: manifest.layers,
    batchStack: manifest.batchStack,
    structureDirty: false,
    nextSeq: Math.max(nextSeq, collectFrameCounters(manifest.frames).nextSeq),
  };
}

/** Attach the replayable operation chain and the saved undo entries to a frame. */
export function restoreArchiveEdit(frame, canvas, context) {
  const sequences = new Set(frame.operations.map((op) => op?.seq));
  const ownHistory = Array.isArray(frame.plainUndoSeqs) ? frame.plainUndoSeqs : [];
  return {
    canvas,
    context,
    operations: frame.operations,
    sessionBoundarySeqs: frame.sessionBoundarySeqs,
    undoSeqs: [...new Set(ownHistory)].filter((seq) => Number.isInteger(seq) && sequences.has(seq)),
    redoEntries: [],
    dirty: false,
  };
}

/** Existing organizer resize produces a different raster and cannot use the old slot geometry. */
export function editableArchive(frame) {
  const archive = frame?.archiveEdit;
  return archive && archive.canvas === frame.canvas ? archive : null;
}

async function replayEdit(
  frame,
  archive,
  operations,
  undoSeqs,
  {
    isCurrent = () => true,
    sessionBoundarySeqs = archive.sessionBoundarySeqs,
    resources = archive.context.resources,
  } = {},
) {
  const previous = archive.operations;
  const { layers, resources: previousResources } = archive.context;
  const canvas = await canvasFromProjectImage(archive.originalBlob ?? frame.blob, frame.width, frame.height);
  try {
    await replayProjectFrame(canvas, operations, { ...archiveOptions(archive), sessionBoundarySeqs, resources });
    if (
      !isCurrent() ||
      editableArchive(frame) !== archive ||
      archive.operations !== previous ||
      archive.context.layers !== layers ||
      archive.context.resources !== previousResources
    ) {
      throw new Error("工程在处理期间已更改");
    }
    const ctx = frame.canvas.getContext("2d");
    ctx.clearRect(0, 0, frame.width, frame.height);
    ctx.drawImage(canvas, 0, 0);
  } finally {
    releaseCanvas(canvas);
  }
  archive.operations = operations;
  archive.undoSeqs = undoSeqs;
  archive.sessionBoundarySeqs = sessionBoundarySeqs;
  archive.context.resources = resources;
  archive.dirty = true;
}

export function archiveOptions({ context, sessionBoundarySeqs }) {
  return { registry: context.registry, resources: context.resources, sessionBoundarySeqs };
}

/** Rebuild layer surfaces in display order, using the same merge and mask replay as export. */
export async function renderArchiveEditorLayers(frame, archive, activeLayerId, operations = archive.operations) {
  const { registry } = archive.context;
  const activeIndex = registry.findIndex((layer) => layer?.id === activeLayerId);
  const visibleIds = (layers) =>
    layers.filter((layer) => layer?.id != null && layer.visible !== false).map((layer) => layer.id);
  if (operations === archive.operations && registry.length === 1 && registry[0]?.id === activeLayerId && registry[0].visible !== false) {
    return [null, frame.canvas, null];
  }
  const groups = [
    visibleIds(registry.slice(0, activeIndex)),
    [activeLayerId],
    visibleIds(registry.slice(activeIndex + 1)),
  ];
  const source = await canvasFromProjectImage(archive.originalBlob ?? frame.blob, frame.width, frame.height);
  try {
    return await replayProjectFrame(source, operations, {
      ...archiveOptions(archive),
      layerGroups: groups,
    });
  } finally {
    releaseCanvas(source);
  }
}

/** Apply to the archive's active layer, then update its visible composite. */
export function applyArchiveEdit(frame, archive, operation) {
  return commitArchiveEditorSession(frame, archive, [operation]);
}

/** Give an edited import a PNG baseline independent of its original container. */
export async function createWorkspaceArchiveEdit(frame, frames, suppliedContext) {
  const sibling = frames.map(editableArchive).find(Boolean);
  const context =
    suppliedContext ?? sibling?.context ??
    archiveEditContext(
      {
        frames: [],
        layers: { registry: defaultLayerRegistry(), archived: [], activeLayerId: "L0", nextSeq: 1 },
        batchStack: null,
      },
      { blobs: {}, masks: {} },
    );
  const originalBlob = await canvasToBlob(frame.canvas);
  if (!originalBlob) throw new Error("无法保存未编辑的帧像素");
  return {
    ...restoreArchiveEdit({ operations: [], sessionBoundarySeqs: [] }, frame.canvas, context),
    originalBlob,
  };
}

/** Append an editor session as one atomic render while retaining individual undo steps. */
export async function commitArchiveEditorSession(
  frame,
  archive,
  journal,
  isCurrent,
  layerId = archive.context.activeLayerId,
  newBlobs = {},
) {
  if (!journal.length) return;
  if (journal.some((op) => !op?.type)) throw new Error("此编辑类型暂不支持写入工程历史");
  const { context } = archive;
  const layer = context.registry.find((candidate) => candidate?.id === layerId);
  if (!layer || layer.locked || layer.visible === false) throw new Error("当前图层不可编辑");
  const recorded = journal.map((op) => ({ ...op, seq: context.nextSeq++, layerId: layer.id }));
  const lastSeq = archive.operations.at(-1)?.seq;
  const sessionBoundarySeqs =
    recorded.some(({ restoreTarget }) => restoreTarget === "saved") &&
    Number.isInteger(lastSeq) &&
    !archive.sessionBoundarySeqs.includes(lastSeq)
      ? [...archive.sessionBoundarySeqs, lastSeq]
      : archive.sessionBoundarySeqs;
  const resources = Object.keys(newBlobs).length
    ? { ...context.resources, blobs: { ...context.resources.blobs, ...newBlobs } }
    : context.resources;
  await replayEdit(
    frame,
    archive,
    [...archive.operations, ...recorded],
    [...archive.undoSeqs, ...recorded.map(({ seq }) => seq)],
    { isCurrent, sessionBoundarySeqs, resources },
  );
  archive.redoEntries.length = 0;
  if (context.activeLayerId !== layerId) {
    context.activeLayerId = layerId;
    context.layers = { ...context.layers, activeLayerId: layerId };
    context.structureDirty = true;
  }
}

/** A light and its shadow share one undo step only when the author committed them together. */
function startsWithLighting(archive, index) {
  const shadow = archive.operations[index];
  const light = archive.operations[index - 1];
  return (
    shadow.type === "castShadow" &&
    shadow.plainUndoWithPrevious === true &&
    light?.type === "lighting" &&
    light.layerId === shadow.layerId &&
    light.seq === archive.undoSeqs.at(-2) &&
    !archive.sessionBoundarySeqs.includes(light.seq)
  );
}

/** Undo a saved workspace edit and rebuild the composite from the preserved source and history. */
export async function undoArchiveEdit(frame, archive, isCurrent) {
  const seq = archive.undoSeqs.at(-1);
  if (seq == null) return false;
  const end = archive.operations.findIndex((operation) => operation?.seq === seq);
  if (end < 0) return false;
  const index = startsWithLighting(archive, end) ? end - 1 : end;
  const firstSeq = archive.operations[index].seq;
  const { batchStack } = archive.context;
  const savedStep = batchStack?.[latestProjectUndoIndex(batchStack)];
  if (firstSeq <= savedStep?.globalLayerOp?.lastPixelSeq || firstSeq < savedStep?.firstPixelSeq) return false;

  const operations = archive.operations.slice();
  const removed = operations.splice(index, end - index + 1);
  const sessionBoundary = archive.sessionBoundarySeqs.includes(seq);
  await replayEdit(frame, archive, operations, archive.undoSeqs.slice(0, -removed.length), {
    isCurrent,
    sessionBoundarySeqs: archive.sessionBoundarySeqs.filter((boundary) => boundary !== seq),
  });
  archive.redoEntries.push({ index, removed, sessionBoundary });
  return true;
}

/** Structure redo belongs to the frame that undid it. Reject stale branches or missing target frames. */
export function canRedoArchiveEdit(archive, workspaceFrames) {
  const entry = archive?.redoEntries.at(-1);
  if (!entry) return false;
  if (!entry.structure) return true;
  const { context } = archive;
  const { expectedStack, nextSeq, records, frameCount } = entry.structure;
  if (workspaceFrames.length !== frameCount) return false;
  if (context.batchStack !== expectedStack || context.nextSeq !== nextSeq) return false;
  const current = new Map(workspaceFrames.map((frame) => [frame.uid, frame]));
  return records.every(({ uid, expectedOperations, expectedSelected }) => {
    const frame = current.get(uid);
    const target = editableArchive(frame);
    return (
      target?.context === context &&
      (expectedSelected === undefined || (frame.selected !== false) === expectedSelected) &&
      target.operations.length === expectedOperations.length &&
      target.operations.every((operation, index) => operation === expectedOperations[index])
    );
  });
}

/** Reapply a saved operation group or the affected frames of an undone structure change. */
export async function redoArchiveEdit(frame, archive, isCurrent, workspaceFrames = [frame]) {
  if (!canRedoArchiveEdit(archive, workspaceFrames)) return false;
  const entry = archive.redoEntries.at(-1);
  if (entry.structure) {
    const { snapshot, batchStack, records } = entry.structure;
    const { context } = archive;
    const targets = new Map(workspaceFrames.map((frame) => [frame.uid, frame]));
    const entries = records.map(({ uid }) => {
      const frame = targets.get(uid);
      const archive = editableArchive(frame);
      return { frame, archive, operations: archive.operations };
    });
    const next = {
      layers: restoreLayerStructure(context.layers, snapshot),
      batchStack,
      frames: records,
    };
    if (records.length) next.layers.compositeRev = (context.layers.compositeRev ?? 0) + 1;
    const committed = await applyArchiveStructure(context, entries, next, isCurrent);
    if (committed) archive.redoEntries.pop();
    return committed;
  }
  const { index, removed, sessionBoundary } = entry;
  const operations = archive.operations.slice();
  operations.splice(index, 0, ...removed);
  const sessionBoundarySeqs = sessionBoundary
    ? [...archive.sessionBoundarySeqs, removed.at(-1).seq]
    : archive.sessionBoundarySeqs;
  const undoSeqs = [...archive.undoSeqs, ...removed.map(({ seq }) => seq)];
  await replayEdit(frame, archive, operations, undoSeqs, {
    isCurrent,
    sessionBoundarySeqs,
  });
  archive.redoEntries.pop();
  return true;
}

/**
 * Undo a saved editor action or global layer action in the current workspace.
 * Stage all changed canvases first and commit the operation chain and pixels together.
 * @param {object} frame
 * @param {object[]} workspaceFrames
 * @param {() => boolean} isCurrent
 * @returns {Promise<boolean>}
 */
export async function undoArchivedStructure(frame, workspaceFrames, isCurrent = () => true) {
  const currentArchive = editableArchive(frame);
  if (!currentArchive || !isCurrent() || !workspaceFrames.includes(frame)) {
    return false;
  }

  const { context } = currentArchive;
  const { layers, batchStack } = context;
  const savedStructure = batchStack?.[latestProjectUndoIndex(batchStack)]?.globalLayerOp;
  const lastPixelSeq = savedStructure?.lastPixelSeq ?? -1;
  const hasNewerPixelEdit = ({ undoSeqs }) => undoSeqs.some((seq) => seq > lastPixelSeq);
  if (hasNewerPixelEdit(currentArchive)) return false;
  const entries = [];
  let containsNewFrames = false;
  for (const workspaceFrame of workspaceFrames) {
    const archive = editableArchive(workspaceFrame);
    if (archive?.context === context) {
      entries.push({ frame: workspaceFrame, archive, operations: archive.operations });
    } else if (workspaceFrame.archiveEdit) {
      return false;
    } else {
      containsNewFrames = true;
    }
  }

  const plan = planProjectStructureUndo({
    layers,
    batchStack,
    frames: entries.map(({ frame, archive, operations }) => ({
      uid: frame.uid,
      operations,
      sessionBoundarySeqs: archive.sessionBoundarySeqs,
      selected: frame.selected !== false,
    })),
  });
  if (!plan || (plan.frameUid != null && plan.frameUid !== frame.uid)) return false;

  const next = plan.manifest;
  const dirty = new Set(plan.dirtyFrameUids);
  const affectsOtherFrames =
    plan.frameUid == null || next.layers !== layers || plan.dirtyFrameUids.some((uid) => uid !== frame.uid);
  if (affectsOtherFrames && entries.some(({ archive }) => hasNewerPixelEdit(archive))) return false;

  // A freshly appended raster has no editable archive yet. It can retain its canvas unless L0 visibility changes.
  const hasVisibleBase = (registry) =>
    registry.some((layer) => layer?.id === "L0" && layer.visible !== false);
  if (containsNewFrames && hasVisibleBase(layers.registry) !== hasVisibleBase(next.layers.registry))
    return false;

  // Retain only the immutable operation chains required for replay.
  const dirtyEntries = entries.filter(({ frame }) => dirty.has(frame.uid));
  const changedFrames = next.frames.filter((record) => dirty.has(record.uid));
  const records = dirtyEntries.map(({ frame, archive, operations }, index) => ({
    uid: frame.uid,
    operations,
    sessionBoundarySeqs: archive.sessionBoundarySeqs,
    expectedOperations: changedFrames[index].operations,
    ...(changedFrames[index].selected === (frame.selected !== false) ? {} : {
      selected: frame.selected !== false,
      expectedSelected: changedFrames[index].selected,
    }),
  }));
  const structure = {
    snapshot: { struct: layers.registry, archived: layers.archived, activeLayerId: layers.activeLayerId },
    frameCount: workspaceFrames.length,
    batchStack,
    records,
    expectedStack: next.batchStack,
    nextSeq: context.nextSeq,
  };
  const committed = await applyArchiveStructure(context, dirtyEntries, { ...next, frames: changedFrames }, isCurrent);
  if (!committed) return false;
  currentArchive.redoEntries.push({ structure });
  return true;
}

/** Stage composites before publishing the shared registry and the affected layer histories. */
export async function applyArchiveStructure(context, entries, next, isCurrent) {
  const { layers, resources, batchStack, nextSeq } = context;
  const selection = new Map(entries.map(({ frame }) => [frame, frame.selected]));
  const stillCurrent = () =>
    isCurrent() &&
    context.layers === layers &&
    context.resources === resources &&
    context.batchStack === batchStack &&
    context.nextSeq === nextSeq &&
    entries.every(
      ({ frame, archive, operations, existing = archive, sourceCanvas = archive.canvas }) =>
        (frame.archiveEdit ?? null) === existing && frame.canvas === sourceCanvas &&
        archive.operations === operations && frame.selected === selection.get(frame),
    );

  const staged = [];
  let committed = false;
  try {
    for (const [index, record] of next.frames.entries()) {
      if (!stillCurrent()) return false;
      const { frame, archive } = entries[index];
      const canvas = await canvasFromProjectImage(
        archive.originalBlob ?? frame.blob,
        frame.width,
        frame.height,
      );
      staged.push({ frame, archive, record, canvas });
      await replayProjectFrame(canvas, record.operations, {
        registry: next.layers.registry,
        resources: next.resources ?? resources,
        sessionBoundarySeqs: record.sessionBoundarySeqs,
      });
    }
    if (!stillCurrent()) return false;

    for (const { frame, archive, record, canvas } of staged) {
      frame.canvas = canvas;
      frame.archiveEdit = archive;
      archive.canvas = canvas;
      if (typeof record.selected === "boolean") frame.selected = record.selected;
      archive.operations = record.operations;
      archive.sessionBoundarySeqs = record.sessionBoundarySeqs;
      archive.dirty = true;
    }
    context.registry = next.layers.registry;
    context.activeLayerId = next.layers.activeLayerId;
    context.layers = next.layers;
    context.batchStack = next.batchStack;
    if (next.resources) context.resources = next.resources;
    if (next.nextSeq != null) context.nextSeq = next.nextSeq;
    context.structureDirty = true;
    committed = true;
    return true;
  } finally {
    if (!committed) for (const { canvas } of staged) releaseCanvas(canvas);
  }
}
