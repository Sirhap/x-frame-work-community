import { readProjectEntries, readProjectMetadata } from "../../../runtime/runtime/project-archive.js";
import {
  buildMaskTable,
  defaultLayerRegistry,
  generateProjectId,
  normalizeProjectManifest,
  opResourceRef,
} from "../../../runtime/runtime/project-manifest.mjs";
import { lookupProjectBlob } from "../../../runtime/runtime/project-layer-composite.mjs";
import { replayProjectFrame } from "../../../runtime/runtime/editor-project-replay.mjs";
import { orderWorksetFrames } from "../../../runtime/runtime/organizer-workset.mjs";
import {
  archiveEditContext,
  archiveOptions,
  canvasFromProjectImage,
  editableArchive,
  restoreArchiveEdit,
} from "./project-edit.mjs";

const projectPngCache = new WeakMap();
const projectPngBudget = new Map();
let projectPngBytes = 0;

// A canvas can be painted in place. Never cache by identity, filename or edit count alone.
function projectRasterDigest(canvas) {
  if (!globalThis.crypto?.subtle || typeof WeakRef !== "function") return null;
  const { width, height } = canvas;
  if (!width || !height || width * height > 4 * 1024 * 1024) return null;
  try {
    const ctx = canvas.getContext?.("2d");
    const attrs = ctx?.getContextAttributes?.();
    if (attrs?.colorSpace !== "srgb" || (attrs.colorType && attrs.colorType !== "unorm8")) return null;
    const pixels = ctx.getImageData(0, 0, width, height).data;
    return globalThis.crypto.subtle.digest("SHA-256", pixels).then(
      (hash) => new Uint8Array(hash),
      () => null,
    );
  } catch {
    // If canvas readback is restricted, use the normal encoder without caching.
    return null;
  }
}

// Keep only the latest compressed PNG per live canvas, without retaining deleted frames or raw RGBA.
function cacheProjectPng(canvas, entry) {
  const previous = projectPngCache.get(canvas);
  if (previous) {
    projectPngBudget.delete(previous.key);
    projectPngCache.delete(canvas);
    projectPngBytes -= previous.blob.size;
  }
  const full = () => projectPngBytes + entry.blob.size > 64 * 1024 * 1024 || projectPngBudget.size >= 512;
  if (full()) {
    // A large sequential save must not evict every earlier hit before the next pass reaches it.
    for (const [key, size] of projectPngBudget) {
      if (key.deref()) continue;
      projectPngBudget.delete(key);
      projectPngBytes -= size;
    }
    if (full()) return;
  }
  entry.key = new WeakRef(canvas);
  projectPngCache.set(canvas, entry);
  projectPngBudget.set(entry.key, entry.blob.size);
  projectPngBytes += entry.blob.size;
}

async function encodeFramePng(canvas) {
  const cached = projectPngCache.get(canvas);
  let digest = projectRasterDigest(canvas);
  if (digest && cached && cached.width === canvas.width && cached.height === canvas.height) {
    const hash = await digest;
    if (hash && hash.every((value, index) => value === cached.hash[index])) return cached.blob;
    // An edit could land while SHA-256 runs. Snapshot both the hash input and toBlob in the same turn.
    digest = projectRasterDigest(canvas);
  }
  const { width, height } = canvas;
  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("无法编码工程帧 PNG"));
    }, "image/png");
  });
  const hash = await digest;
  if (hash) cacheProjectPng(canvas, { width, height, hash, blob });
  return blob;
}

function generateProjectZip(archive) {
  // PNG data is already compressed. Keep DEFLATE for the manifest, masks and other metadata.
  for (const entry of archive.file(/\.png$/i)) entry.options.compression = "STORE";
  return archive.generateAsync({ type: "blob", compression: "DEFLATE" });
}

const globalLayerDirectory = "workspace/global-layers";

/** Persist overlay rasters separately from the per-frame operation chain. */
async function writeWorkspaceGlobalLayers(archive, state) {
  archive.remove(globalLayerDirectory);
  if (!state?.layers.length) return undefined;
  const layers = [];
  for (const [index, layer] of state.layers.entries()) {
    const { id, name, visible, locked, painted, canvas } = layer;
    const record = { id, name, visible, locked };
    if (painted) {
      record.fileName = `${globalLayerDirectory}/${index}.png`;
      archive.file(record.fileName, await encodeFramePng(canvas));
    }
    layers.push(record);
  }
  return { activeId: state.activeId, layerSeq: state.layerSeq, nameSeq: state.nameSeq, layers };
}

async function readWorkspaceGlobalLayers(archive, saved, width, height) {
  if (saved == null) return undefined;
  if (!Array.isArray(saved.layers)) throw new Error("工程全局图层清单无效");
  const layers = [];
  const ids = new Set();
  for (const { id, name, visible, locked, fileName } of saved.layers) {
    if (typeof id !== "string" || ids.has(id)) throw new Error("工程全局图层标识无效");
    ids.add(id);
    let canvas;
    if (fileName == null) {
      canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
    } else {
      if (typeof fileName !== "string" || !fileName.startsWith(`${globalLayerDirectory}/`)) {
        throw new Error("工程全局图层图片路径无效");
      }
      const entry = archive.file(fileName);
      if (!entry) throw new Error("工程全局图层图片缺失");
      canvas = await canvasFromProjectImage(await entry.async("blob"));
    }
    layers.push({
      id,
      name: typeof name === "string" ? name : "默认",
      visible: visible !== false,
      locked: locked === true,
      painted: fileName != null,
      canvas,
    });
  }
  const counter = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : 0);
  const layerSeq = layers.reduce((next, { id }) => {
    const suffix = /^L(\d+)$/.exec(id);
    return suffix ? Math.max(next, counter(Number(suffix[1]) + 1)) : next;
  }, counter(saved.layerSeq));
  return {
    layers,
    activeId: ids.has(saved.activeId) ? saved.activeId : (layers.at(-1)?.id ?? null),
    layerSeq,
    nameSeq: counter(saved.nameSeq),
  };
}

async function writeNewFrame(archive, frame, compositeRev) {
  const { uid, canvas, duration, name, originalIndex, selected } = frame;
  const edit = editableArchive(frame);
  let fileName = `frames/${uid}.png`;
  let suffix = 1;
  while (archive.file(fileName)) fileName = `frames/${uid}-${suffix++}.png`;
  // A frame restored by organizer undo can outlive its record in the last on-disk save.
  const original = edit?.originalBlob ?? (edit ? frame.blob : null);
  archive.file(fileName, original ?? (await encodeFramePng(canvas)));
  const record = {
    uid,
    fileName,
    name,
    width: canvas.width,
    height: canvas.height,
    delayMs: duration ?? 0,
    sourceIndex: originalIndex >= 0 && !frame.organizerUnnumbered ? originalIndex : null,
    ...(frame.organizerUnnumbered ? { source: "image" } : {}),
    ...(frame.organizerBlank ? { source: "blank" } : {}),
    ...(frame.copyIndex ? { copyIndex: frame.copyIndex } : {}),
    selected: selected !== false,
    tagColor: frame.tagColor ?? null,
    operations: [],
  };
  if (!edit || !original) return record;
  const saved = updateArchivedFrame(record, selected, { ...edit, dirty: true });
  if (compositeRev != null) {
    // Some older projects carry an edited raster not fully described by their operation journal.
    saved.editedFileName = fileName.replace(/\.png$/, ".e.png");
    let editedSuffix = 1;
    while (archive.file(saved.editedFileName)) {
      saved.editedFileName = fileName.replace(/\.png$/, `-${editedSuffix++}.e.png`);
    }
    saved.savedCompositeRev = compositeRev;
    archive.file(saved.editedFileName, await encodeFramePng(canvas));
  }
  return saved;
}

function updateArchivedFrame(original, selected, archiveEdit) {
  const record = { ...original, selected: selected !== false };
  if (!archiveEdit.dirty) return record;

  const originalOperations = new Map((record.operations ?? []).filter(Boolean).map((op) => [op.seq, op]));
  record.operations = archiveEdit.operations.map((op) => originalOperations.get(op?.seq) ?? op);
  const retainedSeqs = new Set(record.operations.map((op) => op?.seq));
  record.sessionBoundarySeqs = archiveEdit.sessionBoundarySeqs.filter((seq) => retainedSeqs.has(seq));
  record.plainUndoSeqs = archiveEdit.undoSeqs;
  delete record.editedFileName;
  delete record.editedBlobKey;
  delete record.savedCompositeRev;
  delete record.contentDirty;
  delete record._layersDirty;
  return record;
}

/** Resolved smart edits are metadata and share the project's normal mask and image resources. */
function projectResourceOperations(frame) {
  return (frame.operations ?? []).flatMap((op) =>
    op?.type === "bake" && Array.isArray(op.resolvedOperations) ? [op, ...op.resolvedOperations] : [op],
  );
}

/** Pack new selections without replacing mask keys retained from the loaded archive. */
function writeProjectMasks(archive, frames, resources) {
  const operations = frames
    .flatMap(projectResourceOperations)
    .filter((op) => op?.mask instanceof Uint8Array || op?.base?.mask instanceof Uint8Array);
  if (!operations.length) return resources;
  const table = buildMaskTable([{ operations }]);
  const masks = { ...resources?.masks };
  const keys = new Map();
  for (const [key, metadata] of Object.entries(table.entries)) {
    let unique = key;
    let fileName = metadata.fileName;
    let suffix = 0;
    while (Object.hasOwn(masks, unique) || archive.file(fileName)) {
      unique = `${key}~${++suffix}`;
      fileName = `resources/masks/${unique}.rle`;
    }
    keys.set(key, { unique, fileName });
    masks[unique] = { ...metadata, fileName };
  }
  const paths = new Map(
    Object.entries(table.entries).map(([key, { fileName }]) => [fileName, keys.get(key).fileName]),
  );
  for (const { fileName, data } of table.files) archive.file(paths.get(fileName), data);
  const packField = (op) => {
    if (!(op?.mask instanceof Uint8Array)) return op;
    const { mask, ...record } = op;
    return { ...record, maskKey: keys.get(table.keyOf(mask)).unique };
  };
  const packMask = (op) => {
    const record = packField(op);
    return record?.base?.mask instanceof Uint8Array ? { ...record, base: packField(record.base) } : record;
  };
  for (const frame of frames) {
    if (!frame.operations) continue;
    frame.operations = frame.operations.map((op) =>
      op?.type === "bake" && Array.isArray(op.resolvedOperations)
        ? { ...op, resolvedOperations: op.resolvedOperations.map(packMask) }
        : packMask(op),
    );
  }
  return { ...resources, masks };
}

/** Include the raster bases used by setBase as well as direct image edits. */
function projectImageRefs(operation) {
  return [opResourceRef(operation), operation?.base?.ref].filter(
    (ref) => typeof ref === "string" && ref.length > 0,
  );
}

/** Copy newly referenced image resources while preserving existing archive keys and paths. */
function writeProjectImageResources(archive, frames, resources, frameSources) {
  const blobs = { ...resources?.blobs };
  for (const [index, frame] of frames.entries()) {
    const source = editableArchive(frameSources[index])?.context.resources;
    for (const operation of projectResourceOperations(frame)) {
      for (const ref of projectImageRefs(operation)) {
        if (Object.hasOwn(blobs, ref)) continue;
        const blob = lookupProjectBlob(source, ref);
        if (!blob) continue;
        let fileName = `resources/${ref}.png`;
        let suffix = 0;
        while (archive.file(fileName)) fileName = `resources/${ref}~${++suffix}.png`;
        archive.file(fileName, blob);
        blobs[ref] = { fileName };
      }
    }
  }
  return { ...resources, blobs };
}

function hasCurrentProjectComposite(frame, layers) {
  const revision = Number.isInteger(frame.savedCompositeRev) ? frame.savedCompositeRev : 0;
  return revision === (layers?.compositeRev ?? 0) && !frame.contentDirty && !frame._layersDirty;
}

/** Share the current project without leaking removed frames or opaque backups from its input ZIP. */
function compactProjectEntries(archive, manifest) {
  const { frames, resources } = manifest;
  const paths = new Set(["manifest.json"]);
  const blobRefs = new Set();
  const maskRefs = new Set();
  function markFiles(record) {
    if (!record) return;
    if (typeof record.fileName === "string") paths.add(record.fileName);
    if (typeof record.editedFileName === "string") paths.add(record.editedFileName);
    // Preserve explicit raster references in legacy layer records.
    if (Array.isArray(record.parts)) record.parts.forEach(markFiles);
  }
  for (const frame of frames) {
    if (frame.fileName == null) paths.add(`frames/${frame.uid}.png`);
    if (
      frame.editedFileName &&
      manifest.schemaVersion >= 3 &&
      !hasCurrentProjectComposite(frame, manifest.layers)
    ) {
      delete frame.editedFileName;
      delete frame.editedBlobKey;
    }
    markFiles(frame);
    if (Array.isArray(frame.layers)) frame.layers.forEach(markFiles);
    for (const operation of projectResourceOperations(frame)) {
      for (const ref of projectImageRefs(operation)) blobRefs.add(ref);
      if (operation?.maskKey != null) maskRefs.add(operation.maskKey);
      if (operation?.base?.maskKey != null) maskRefs.add(operation.base.maskKey);
    }
  }
  manifest.layers?.registry?.forEach(markFiles);
  manifest.layers?.archived?.forEach(markFiles);
  manifest.workspaceGlobalLayers?.layers?.forEach(markFiles);

  // Work on new tables, not the live editor resources that a pending undo/redo can still need.
  const packedResources = { ...resources };
  for (const [table, refs] of [
    ["blobs", blobRefs],
    ["masks", maskRefs],
  ]) {
    packedResources[table] = Object.fromEntries(
      Object.entries(resources[table] ?? {}).filter(([key]) => manifest.schemaVersion < 3 || refs.has(key)),
    );
    Object.values(packedResources[table]).forEach(markFiles);
  }
  for (const [name, entry] of Object.entries(archive.files)) {
    if (!entry.dir && !paths.has(name)) archive.remove(name);
  }
  return { ...manifest, resources: packedResources };
}

async function saveOriginalProject(Zip, state, frames) {
  const source = state.projectArchiveSource;
  const archiveFrame = frames.find(editableArchive);
  if (!source || !archiveFrame || frames.some((frame) => frame.archiveEdit && !editableArchive(frame))) {
    return null;
  }

  const archive = await Zip.loadAsync(source);
  const rawManifest = await readProjectMetadata(archive);
  const { context } = archiveFrame.archiveEdit;
  const changed =
    context.structureDirty ||
    frames.some(
      ({ archiveEdit }) =>
        !archiveEdit || archiveEdit.dirty || archiveEdit.sourceFrameUid || archiveEdit.originalBlob,
    );
  const manifest =
    changed && rawManifest.schemaVersion < 3 ? normalizeProjectManifest(rawManifest).manifest : rawManifest;
  const originalFrames = new Map(manifest.frames.map((frame) => [frame.uid, frame]));
  const layerState = context.structureDirty ? context.layers : manifest.layers;
  let layers = changed ? { ...layerState, nextSeq: context.nextSeq } : layerState;
  if (manifest.schemaVersion >= 3 && (!Number.isInteger(layers?.compositeRev) || layers.compositeRev < 0)) {
    // Match the revision inferred at open, even if the frame that supplied it is being removed.
    layers = { ...layers, compositeRev: context.layers.compositeRev };
  }
  const batchStack = context.structureDirty ? context.batchStack : manifest.batchStack;
  const nextFrames = [];
  for (const frame of frames) {
    const edit = editableArchive(frame);
    if (!edit || edit.originalBlob) {
      nextFrames.push(await writeNewFrame(archive, frame));
      continue;
    }
    // After an overwrite the copy may be the only remaining record for its shared raster.
    const original = originalFrames.get(frame.uid) ?? originalFrames.get(edit.sourceFrameUid);
    if (!original) {
      nextFrames.push(await writeNewFrame(archive, frame, layers?.compositeRev ?? 0));
      continue;
    }
    const record = updateArchivedFrame(original, frame.selected, edit);
    record.tagColor = frame.tagColor ?? null;
    if (edit.sourceFrameUid) {
      record.uid = frame.uid;
      record.name = frame.name;
      if (frame.copyIndex) {
        record.sourceIndex = frame.originalIndex;
        record.copyIndex = frame.copyIndex;
      }
    }
    nextFrames.push(record);
  }
  const resources = writeProjectImageResources(
    archive,
    nextFrames,
    writeProjectMasks(archive, nextFrames, manifest.resources),
    frames,
  );
  const workspaceGlobalLayers =
    state.workspaceGlobalLayers === undefined
      ? manifest.workspaceGlobalLayers
      : await writeWorkspaceGlobalLayers(archive, state.workspaceGlobalLayers);
  const packed = compactProjectEntries(archive, {
    ...manifest,
    projectId: state.projectId || manifest.projectId,
    ...(state.savedProjectName && { name: state.savedProjectName }),
    step3: state.step3 ?? manifest.step3,
    updatedAt: new Date().toISOString(),
    frames: nextFrames,
    layers,
    batchStack,
    resources,
    workspaceGlobalLayers,
  });
  archive.file("manifest.json", JSON.stringify(packed, null, 2));
  return packVersionedProject(archive);
}

async function packVersionedProject(archive) {
  const zip = await generateProjectZip(archive);
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'"><title>FramePacker 工程</title>
</head><body><p>请在 FramePacker 工作台中打开此工程文件。</p></body></html>\n`;
  return new Blob([html, zip], { type: "text/html" });
}

async function saveNewVersionedProject(Zip, state, frames, name) {
  const archive = new Zip();
  const oldArchive = state.projectArchiveSource ? await Zip.loadAsync(state.projectArchiveSource) : null;
  const oldProject = oldArchive
    ? normalizeProjectManifest(await readProjectMetadata(oldArchive)).manifest
    : null;
  const { intake } = state;
  const savedFrames = [];
  for (const frame of frames) savedFrames.push(await writeNewFrame(archive, frame));
  const resources = writeProjectImageResources(
    archive,
    savedFrames,
    writeProjectMasks(archive, savedFrames, { blobs: {}, masks: {} }),
    frames,
  );
  const initial = new Date().toISOString();
  const editContext = frames.map(editableArchive).find(Boolean)?.context;
  // Refitting bakes the visible composite into a new base. Only edits made on that base can persist.
  const layers = editContext?.layers;
  // The plain workspace may rebuild a project without editing the next shell's overlays.
  const workspaceGlobalLayers =
    state.workspaceGlobalLayers === undefined && oldProject?.workspaceGlobalLayers
      ? await readWorkspaceGlobalLayers(
          oldArchive,
          oldProject.workspaceGlobalLayers,
          frames[0].width,
          frames[0].height,
        )
      : state.workspaceGlobalLayers;
  archive.file(
    "manifest.json",
    JSON.stringify(
      {
        ...oldProject,
        schemaVersion: 3,
        name: state.savedProjectName ?? oldProject?.name ?? name,
        projectId: state.projectId || oldProject?.projectId || generateProjectId(),
        step3: state.step3 ?? oldProject?.step3,
        createdAt: oldProject?.createdAt ?? initial,
        updatedAt: initial,
        source: {
          ...oldProject?.source,
          name: intake.fileName,
          type: intake.sourceType,
          width: frames[0].width,
          height: frames[0].height,
        },
        frames: savedFrames,
        layers: {
          ...layers,
          registry: layers?.registry ?? defaultLayerRegistry(),
          archived: layers?.archived ?? [],
          nextSeq: editContext?.nextSeq ?? 1,
          nextMaskId: 1,
          compositeRev: layers?.compositeRev ?? 0,
        },
        resources,
        batchStack: editContext?.batchStack ?? null,
        workspaceGlobalLayers: await writeWorkspaceGlobalLayers(archive, workspaceGlobalLayers),
      },
      null,
      2,
    ),
  );
  return packVersionedProject(archive);
}

/** Write processed rasters as fresh versioned bases without an editor session or download. */
export function saveRasterProject(frames, name, step3) {
  if (!frames.length) throw new Error("没有可保存的帧");
  return saveNewVersionedProject(globalThis.JSZip, {
    intake: { fileName: name, sourceType: "image" },
    step3,
  }, frames, name);
}

/** Save versioned projects with their original rasters, layers and replayable operations. */
export async function saveProject(state, opts = {}) {
  const JSZip = globalThis.JSZip;
  if (!JSZip) throw new Error("JSZip 未加载");
  const frames = orderWorksetFrames(state.frames, state.organize?.sortMode);
  if (
    frames.length &&
    (state.organize?.refitted || (!state.projectArchiveSource && frames.some(editableArchive)))
  ) {
    return saveNewVersionedProject(JSZip, state, frames, opts.name || "framepacker-project");
  }
  const original = await saveOriginalProject(JSZip, state, frames);
  if (original) return original;
  if (frames.length && state.workspaceGlobalLayers?.layers.length) {
    return saveNewVersionedProject(JSZip, state, frames, opts.name || "framepacker-project");
  }

  const zip = new JSZip();

  // manifest
  const framesMeta = [];
  const pngBlobs = [];

  for (const frame of frames) {
    const blob = await encodeFramePng(frame.canvas);
    framesMeta.push({
      uid: frame.uid,
      fileName: `frames/${frame.uid}.png`,
      width: frame.width,
      height: frame.height,
      duration: frame.duration || 0,
      name: frame.name,
      sourceIndex: frame.originalIndex >= 0 && !frame.organizerUnnumbered ? frame.originalIndex : null,
      ...(frame.organizerUnnumbered ? { source: "image" } : {}),
      ...(frame.organizerBlank ? { source: "blank" } : {}),
      ...(frame.copyIndex ? { copyIndex: frame.copyIndex } : {}),
      selected: frame.selected !== false,
      tagColor: frame.tagColor ?? null,
    });
    pngBlobs.push({ uid: frame.uid, blob });
  }

  const manifest = {
    version: 1,
    type: "framepacker-project",
    name: opts.name || "framepacker-project",
    projectId: state.projectId,
    step3: state.step3,
    createdAt: new Date().toISOString(),
    frames: framesMeta,
    source: {
      fileName: state.intake?.fileName || "",
      sourceType: state.intake?.sourceType || "",
      originalWidth: state.intake?.originalWidth || 0,
      originalHeight: state.intake?.originalHeight || 0,
      frameCount: state.frames.length,
    },
  };

  zip.file("manifest.json", JSON.stringify(manifest, null, 2));
  const framesFolder = zip.folder("frames");
  for (const { uid, blob } of pngBlobs) {
    framesFolder.file(`${uid}.png`, blob);
  }

  return generateProjectZip(zip);
}

function restoredFrame(frame, canvas, blob, duration) {
  return {
    uid: frame.uid,
    canvas,
    width: canvas.width,
    height: canvas.height,
    duration,
    name: frame.name || `${frame.uid}.png`,
    selected: frame.selected !== false,
    tagColor: frame.tagColor ?? null,
    originalIndex: Number.isSafeInteger(frame.sourceIndex) && frame.sourceIndex >= 0 ? frame.sourceIndex : -1,
    copyIndex: Number.isSafeInteger(frame.copyIndex) && frame.copyIndex > 0 ? frame.copyIndex : null,
    organizerBlank: frame.source === "blank",
    organizerUnnumbered: frame.source === "image" && frame.sourceIndex == null,
    blob,
  };
}

async function restoreVersionedProject(archive, metadata) {
  const { manifest, frameBlobs, resources } = await readProjectEntries(archive, metadata);
  const context = archiveEditContext(manifest, resources);
  const frames = [];
  for (const frame of manifest.frames) {
    const { blob, editedBlob } = frameBlobs.get(frame.uid);
    const usableComposite = hasCurrentProjectComposite(frame, manifest.layers) ? editedBlob : null;
    const canvas = await canvasFromProjectImage(usableComposite ?? blob, frame.width, frame.height);
    const archiveEdit = restoreArchiveEdit(frame, canvas, context);
    if (usableComposite == null)
      await replayProjectFrame(canvas, archiveEdit.operations, archiveOptions(archiveEdit));
    frames.push({
      ...restoredFrame(frame, canvas, blob, frame.delayMs ?? frame.duration ?? 0),
      archiveEdit,
    });
  }
  return {
    frames,
    workspaceGlobalLayers: await readWorkspaceGlobalLayers(
      archive,
      metadata.workspaceGlobalLayers,
      frames[0]?.width ?? 0,
      frames[0]?.height ?? 0,
    ),
    source: {
      fileName: manifest.source.name,
      sourceType: manifest.source.type,
      originalWidth: manifest.source.width,
      originalHeight: manifest.source.height,
    },
  };
}

/** Read both the versioned FramePacker archive and the plain workspace's earlier PNG-only saves. */
export async function loadProject(file) {
  const JSZip = globalThis.JSZip;
  if (!JSZip) throw new Error("JSZip 未加载");
  const archive = await JSZip.loadAsync(file);
  const metadata = await readProjectMetadata(archive);
  if (metadata.schemaVersion != null) {
    const project = await restoreVersionedProject(archive, metadata);
    return { ...project, projectId: metadata.projectId, step3: metadata.step3, archiveSource: file };
  }

  const frames = [];
  for (const frame of metadata.frames) {
    const entry = archive.file(frame.fileName);
    if (!entry) continue;
    const blob = await entry.async("blob");
    const canvas = await canvasFromProjectImage(blob);
    frames.push(restoredFrame(frame, canvas, blob, frame.duration ?? 0));
  }
  return { frames, projectId: metadata.projectId, step3: metadata.step3, source: metadata.source || {} };
}
