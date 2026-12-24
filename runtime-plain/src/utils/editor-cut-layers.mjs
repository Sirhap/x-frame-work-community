import { canvasToBlob } from "../../../runtime/runtime/canvas-resize.mjs";
import { buildStructureSnapshot } from "../../../runtime/runtime/editor-history.mjs";
import { applyArchiveStructure, createWorkspaceArchiveEdit, editableArchive } from "./project-edit.mjs";

const ids = (layers) => layers.map(({ id }) => id).sort();

/** Publish every tile as one undoable structure change, placing content on this frame only. */
export async function insertCutLayers(frame, workspace, tiles, activeId, isCurrent) {
  const original = frame.canvas;
  const existing = editableArchive(frame);
  if (frame.archiveEdit && !existing) throw new Error("当前帧尺寸或工程已更改，无法安全保留图层历史");
  const archive = existing ?? (await createWorkspaceArchiveEdit(frame, workspace));
  const { context, operations } = archive;
  const { layers, resources, batchStack, nextSeq } = context;
  if (workspace.some((item) => item.archiveEdit && editableArchive(item)?.context !== context))
    throw new Error("工程帧已更改，无法安全保留图层历史");
  const current = () =>
    isCurrent() &&
    frame.canvas === original &&
    context.layers === layers &&
    context.batchStack === batchStack &&
    context.resources === resources &&
    context.nextSeq === nextSeq &&
    (frame.archiveEdit ?? null) === existing &&
    archive.operations === operations;
  const registry = [...layers.registry];
  const reserved = new Set(ids([...registry, ...layers.archived]));
  const blobs = { ...resources.blobs };
  const added = [];
  let layerSeq = Math.max(1, Number(layers.nextLayerSeq) || 1);
  let blobSeq = 1;
  for (const { canvas, cellX, cellY } of tiles) {
    if (!current()) return false;
    let layerId;
    do layerId = "L" + layerSeq++;
    while (reserved.has(layerId));
    let ref;
    do ref = "b" + blobSeq++;
    while (Object.hasOwn(blobs, ref));
    blobs[ref] = await canvasToBlob(canvas);
    if (!blobs[ref]) throw new Error("无法保存切割图层像素");
    registry.push({ id: layerId, name: null, visible: true, locked: false, kind: "raster" });
    added.push({
      type: "placeImage",
      layerId,
      ref,
      seq: nextSeq + added.length,
      nx: cellX / frame.width,
      ny: cellY / frame.height,
      nw: canvas.width / frame.width,
      nh: canvas.height / frame.height,
    });
  }
  const contentSeqs = added.map(({ seq }) => seq);
  const globalLayerOp = {
    action: "split",
    contentSeqs,
    frameCount: workspace.length,
    lastPixelSeq: nextSeq - 1,
    snapshot: buildStructureSnapshot(
      { struct: layers.registry, archived: layers.archived },
      activeId ?? context.activeLayerId,
    ),
    expected: { structIds: ids(registry), archivedIds: ids(layers.archived) },
  };
  const entry = { frame, archive, operations, existing, sourceCanvas: original };
  const committed = await applyArchiveStructure(
    context,
    [entry],
    {
      frames: [
        {
          uid: frame.uid,
          operations: [...operations, ...added],
          sessionBoundarySeqs: [...archive.sessionBoundarySeqs, ...contentSeqs],
        },
      ],
      layers: {
        ...layers,
        registry,
        activeLayerId: registry.at(-1).id,
        nextLayerSeq: layerSeq,
        compositeRev: (layers.compositeRev ?? 0) + 1,
      },
      batchStack: [...(batchStack ?? []), { globalLayerOp }],
      resources: { ...resources, blobs },
      nextSeq: nextSeq + added.length,
    },
    current,
  );
  if (committed) {
    frame.originalCanvas ??= original;
    for (const item of workspace) if (item.archiveEdit) item.archiveEdit.redoEntries.length = 0;
  }
  return committed;
}
