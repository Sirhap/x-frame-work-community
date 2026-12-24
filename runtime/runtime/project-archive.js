import {
  buildManifest,
  buildMaskTable,
  forEachOperation,
  hasEditedBlob,
  normalizeProjectManifest,
  toUint8,
} from "./project-manifest.mjs";

const frameReadBatchSize = 16;
const archiveWriteTimeout = 120_000;
const maxMaskPixels = 0x10000000;

function decodeMaskRle(value) {
  const bytes = toUint8(value);
  if (!bytes?.length || bytes.length % 3 !== 0) return null;
  let length = 0;
  for (let index = 0; index < bytes.length; index += 3) {
    length += bytes[index] | (bytes[index + 1] << 8);
    if (length > maxMaskPixels) return null;
  }
  if (!length) return null;
  const mask = new Uint8Array(length);
  let offset = 0;
  for (let index = 0; index < bytes.length; index += 3) {
    const count = bytes[index] | (bytes[index + 1] << 8);
    mask.fill(bytes[index + 2], offset, offset + count);
    offset += count;
  }
  return mask;
}

function restoreMasks(frames, maskFiles, warnings) {
  const decoded = new Map();
  let orphanCount = 0;
  function maskForKey(key) {
    if (decoded.has(key)) return decoded.get(key);
    const mask = decodeMaskRle(maskFiles[key]);
    decoded.set(key, mask);
    if (!mask) warnings.push("mask resource unusable: " + key);
    return mask;
  }
  forEachOperation(frames, (operation) => {
    if (operation.maskKey != null) {
      operation.mask = maskForKey(operation.maskKey);
      delete operation.maskKey;
    } else if (operation.mask == null && operation.maskId != null) {
      orphanCount++;
    }
    const base = operation.base;
    if (base?.maskKey != null) {
      base.mask = maskForKey(base.maskKey);
      delete base.maskKey;
    }
  });
  if (orphanCount) warnings.push(`mask payload orphan: ${orphanCount} op(s) 带 maskId 但无 payload`);
}

/** Pack the frames, mask resources and manifest using the existing project ZIP contract. */
export async function writeProjectArchive(loadZip, state, onProgress) {
  const report = typeof onProgress === "function" ? onProgress : () => {};
  report("prepare", 0);
  const Zip = await loadZip();
  const maskTable = buildMaskTable(state.frames);
  const manifest = buildManifest(state, { maskTable });
  report("prepare", 100);

  const archive = new Zip();
  archive.file("manifest.json", JSON.stringify(manifest, null, 2));
  for (const frame of state.frames) {
    if (!frame?.blob) continue;
    archive.file(`frames/${frame.uid}.png`, frame.blob);
    if (hasEditedBlob(frame)) archive.file(`frames/${frame.uid}.e.png`, frame.editedBlob);
  }
  const blobs = state.resources?.blobs;
  if (blobs != null) {
    const entries = typeof blobs.entries === "function" ? [...blobs.entries()] : Object.entries(blobs);
    for (const [key, value] of entries) {
      const fileName = manifest.resources.blobs[key]?.fileName;
      if (fileName == null) continue;
      const blob = value && typeof value === "object" && "blob" in value ? value.blob : value;
      if (blob != null) archive.file(fileName, blob);
    }
  }
  for (const { fileName, data } of maskTable.files) archive.file(fileName, data);

  report("pack", 0);
  let timer;
  try {
    const zip = await Promise.race([
      archive.generateAsync({ type: "blob", compression: "DEFLATE" }, ({ percent }) =>
        report("pack", percent),
      ),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`zip.generateAsync timeout after ${archiveWriteTimeout}ms`)),
          archiveWriteTimeout,
        );
      }),
    ]);
    report("pack", 100);
    return zip;
  } finally {
    clearTimeout(timer);
  }
}

/** Read a project ZIP. Older projects are migrated before resolving their entries. */
export async function readProjectArchive(loadZip, file) {
  const Zip = await loadZip();
  const archive = await Zip.loadAsync(file);
  return readProjectEntries(archive, await readProjectMetadata(archive));
}

/** Read metadata before choosing which editor representation to restore. */
export async function readProjectMetadata(archive) {
  const manifestEntry = archive.file("manifest.json");
  if (!manifestEntry) throw new Error("manifest.json missing");
  try {
    return JSON.parse(await manifestEntry.async("string"));
  } catch (error) {
    throw new Error("manifest.json corrupt: " + (error?.message || String(error)), { cause: error });
  }
}

/** Resolve the original images, saved composites and operation resources of a versioned project. */
export async function readProjectEntries(archive, metadata) {
  const { manifest, warnings } = normalizeProjectManifest(metadata);
  const frameBlobs = new Map();
  for (let start = 0; start < manifest.frames.length; start += frameReadBatchSize) {
    const frames = manifest.frames.slice(start, start + frameReadBatchSize);
    await Promise.all(
      frames.map(async (frame) => {
        const original = archive.file(frame.fileName);
        if (!original) throw new Error("frame blob missing: " + frame.fileName);
        const blob = await original.async("blob");
        let editedBlob = null;
        if (frame.editedFileName) {
          const edited = archive.file(frame.editedFileName);
          if (edited) editedBlob = await edited.async("blob");
          else warnings.push("edited frame blob missing: " + frame.editedFileName + ", degraded to original");
        }
        frameBlobs.set(frame.uid, { blob, editedBlob });
      }),
    );
  }
  const resources = { blobs: {}, masks: {} };
  for (const [key, resource] of Object.entries(manifest.resources.blobs)) {
    const fileName = resource?.fileName;
    if (fileName == null) continue;
    const entry = archive.file(fileName);
    if (entry) resources.blobs[key] = await entry.async("blob");
    else warnings.push("resource blob missing: " + fileName);
  }
  for (const [key, resource] of Object.entries(manifest.resources.masks)) {
    const fileName = resource?.fileName;
    if (fileName == null) continue;
    const entry = archive.file(fileName);
    if (entry) resources.masks[key] = new Uint8Array(await entry.async("arraybuffer"));
    else warnings.push("mask resource missing: " + fileName);
  }
  restoreMasks(manifest.frames, resources.masks, warnings);
  return { manifest, frameBlobs, resources, warnings };
}
