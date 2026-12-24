import {
  collectAtlasZipEntries,
  decodeAtlasZipEntries,
  isMacOsResourceForkPath,
} from "./atlas-zip-intake.mjs";
import { createZipMediaDecoder } from "./media-intake.mjs";

async function decodeImageCanvas(blob, { signal } = {}) {
  const bitmap = await createImageBitmap(blob);
  try {
    signal?.throwIfAborted();
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d").drawImage(bitmap, 0, 0);
    return { canvas, naturalWidth: bitmap.width, naturalHeight: bitmap.height };
  } finally {
    bitmap.close();
  }
}

const decodeZip = createZipMediaDecoder({
  loadZip: (onStatus) => onStatus("failed"),
  collectAtlasEntries: collectAtlasZipEntries,
  decodeAtlas: decodeAtlasZipEntries,
  decodeImage: decodeImageCanvas,
  isMacOsResourceForkPath,
  acceptWebp: true,
});

/** Return the editor's canvas frame records for a ZIP sequence or an atlas. */
export async function decodeWorkspaceZipFrames(file, options) {
  const { items, atlasMode } = await decodeZip(file, options);
  return {
    frames: items.map(({ canvas, name, natW, natH }) => ({
      canvas,
      width: natW,
      height: natH,
      name: name.replace(/\.[^.]+$/, ""),
      duration: 0,
    })),
    sourceType: atlasMode ? "atlas" : "zip",
    fileName: file.name,
    fileSize: file.size,
  };
}
