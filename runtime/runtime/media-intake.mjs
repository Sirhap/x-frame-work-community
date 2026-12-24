import { isAnimatedPng } from "./animated-image-intake.js";

export const ROUTE_PROJECT = "project";
export const ROUTE_VIDEO = "video";
export const ROUTE_GIF = "gif";
export const ROUTE_APNG = "apng";
export const ROUTE_ZIP = "zip";
export const ROUTE_IMAGE = "image";

const videoExtensions = new Set([
  "mp4",
  "m4v",
  "mov",
  "qt",
  "webm",
  "ogv",
  "ogg",
  "avi",
  "mkv",
  "flv",
  "f4v",
  "wmv",
  "asf",
  "ts",
  "m2ts",
  "mts",
  "rmvb",
  "rm",
  "3gp",
  "3g2",
  "mpg",
  "mpeg",
  "mpe",
]);
const SVG_MIME = "image/svg+xml";
const stillImageTypes = new Set(["image/png", "image/jpeg", "image/webp", "image/bmp", "image/avif", SVG_MIME]);
export const IMAGE_ACCEPT_MIME_LIST = [...stillImageTypes].join(",");
export const FILE_PICKER_ACCEPT = [
  "video/*",
  ...[...videoExtensions].map((extension) => "." + extension),
  ...stillImageTypes,
  ".svg",
  "image/gif",
  "application/zip",
  ".zip",
  ".fp.html",
  ".html",
].join(",");
export const FILE_PICKER_TYPE_DESCRIPTORS = [
  {
    description: "Media & Project Files",
    accept: {
      "video/mp4": [".mp4", ".m4v"],
      "video/quicktime": [".mov", ".qt"],
      "video/webm": [".webm"],
      "video/ogg": [".ogv", ".ogg"],
      "image/png": [".png"],
      "image/jpeg": [".jpg", ".jpeg"],
      "image/webp": [".webp"],
      "image/bmp": [".bmp"],
      "image/avif": [".avif"],
      [SVG_MIME]: [".svg"],
      "image/gif": [".gif"],
      "application/zip": [".zip"],
      "text/html": [".fp.html", ".html"],
    },
  },
];

export function getFileExtensionLower(name) {
  if (typeof name !== "string") return "";
  return name.match(/\.([^.]+)$/)?.[1].toLowerCase() ?? "";
}

/** Recognize browser video MIME types and videos with a generic MIME type. */
export function isVideoFile(file) {
  const type = file.type;
  if (typeof type === "string" && type.startsWith("video/")) return true;
  const generic = typeof type !== "string" || type === "" || type === "application/octet-stream";
  return generic && videoExtensions.has(getFileExtensionLower(file.name));
}

export function isSvgImageFile(file) {
  return file?.type === SVG_MIME ||
    ((!file?.type || file.type === "application/octet-stream" || file.type === "text/xml" || file.type === "application/xml") &&
      getFileExtensionLower(file?.name) === "svg");
}

export function isImageFile(file) {
  return stillImageTypes.has(file?.type) || isSvgImageFile(file);
}

function isProjectFile(name) {
  if (!name) return false;
  const lowerName = name.toLowerCase();
  return [".fp.html", ".fphtml", ".fpproj", ".html"].some((extension) => lowerName.endsWith(extension));
}

export function isZipFile(file) {
  return file?.type === "application/zip" || file?.type === "application/x-zip-compressed"
    || Boolean(file?.name?.toLowerCase().endsWith(".zip"));
}

async function detectRoute(file, projectEnabled) {
  if (!file) return null;
  if (projectEnabled && isProjectFile(file.name)) return ROUTE_PROJECT;
  if (isVideoFile(file)) return ROUTE_VIDEO;
  if (file.type === "image/gif") return ROUTE_GIF;
  if (isZipFile(file)) return ROUTE_ZIP;
  if (file.type === "image/png" && (await isAnimatedPng(file))) return ROUTE_APNG;
  return isImageFile(file) ? ROUTE_IMAGE : null;
}

/** Select the first supported intake route, retaining all still images when the route is an image sequence. */
export async function classifyMediaFiles(input, { projectEnabled = false } = {}) {
  const inputFiles = input == null ? [] : Array.from(input);
  let route = null;
  let firstFileIndex = -1;
  const files = [];
  for (const [index, file] of inputFiles.entries()) {
    let detected;
    try {
      detected = await detectRoute(file, projectEnabled);
    } catch {
      // A corrupt or unreadable file should not hide the remaining supported items.
      continue;
    }
    if (detected == null) continue;
    if (route == null) {
      route = detected;
      firstFileIndex = index;
    }
    if (detected === route) files.push(file);
    if (route !== ROUTE_IMAGE) break;
  }
  return {
    route,
    firstFile: inputFiles[firstFileIndex] ?? null,
    firstFileIndex,
    files,
    ignoredCount: inputFiles.length - files.length,
  };
}

export function measureCanvas(canvases) {
  let width = 0;
  let height = 0;
  for (const canvas of canvases || []) {
    const w = Number(canvas?.width);
    const h = Number(canvas?.height);
    if (w > 0 && h > 0) {
      width = Math.max(width, w);
      height = Math.max(height, h);
    }
  }
  let mismatchCount = 0;
  for (const canvas of canvases || []) {
    const w = Number(canvas?.width);
    const h = Number(canvas?.height);
    if (w > 0 && h > 0 && (w !== width || h !== height)) mismatchCount++;
  }
  return { width, height, mismatchCount };
}

export function centerOffset(innerWidth, innerHeight, outerWidth, outerHeight) {
  return { x: Math.round((outerWidth - innerWidth) / 2), y: Math.round((outerHeight - innerHeight) / 2) };
}

export class ZipIntakeError extends Error {
  constructor(reason, message) {
    super(message);
    this.name = "ZipIntakeError";
    this.reason = reason;
  }
}

function loadZipLibrary(loadZip, getLibrary) {
  const library = getLibrary();
  if (library) return Promise.resolve(library);
  return new Promise((resolve, reject) => {
    loadZip((status) => {
      const library = status === "loaded" ? getLibrary() : null;
      if (library) resolve(library);
      else if (status === "failed") reject(new ZipIntakeError("jszip_unavailable", "JSZip CDN load failed"));
    });
  });
}

async function readAtlasEntries(zip, entries, decodeAtlas, encodeFrame, { onProgress, signal }) {
  let decoded;
  try {
    // The workbench keeps canvas crops. An older caller that still encodes
    // each crop reports progress during encoding instead.
    decoded = await decodeAtlas(zip, entries, { signal, onProgress: encodeFrame ? undefined : onProgress });
  } catch (error) {
    signal?.throwIfAborted();
    throw new ZipIntakeError("zip_parse_failed", "Atlas decode failed: " + (error?.message || error));
  }
  const frames = Array.isArray(decoded?.frames) ? decoded.frames : [];
  const items = [];
  try {
    for (const frame of frames) {
      signal?.throwIfAborted();
      const natW = frame?.width;
      const natH = frame?.height;
      if (!(natW > 0 && natH > 0)) continue;
      const raster = encodeFrame ? { blob: await encodeFrame(frame) } : { canvas: frame };
      signal?.throwIfAborted();
      items.push({ ...raster, name: "", hasOwnName: false, natW, natH, source: "zip" });
      if (!decoded?.reportsProgress) onProgress?.(items.length, frames.length);
    }
    signal?.throwIfAborted();
    if (items.length === 0) throw new ZipIntakeError("zip_parse_failed", "Atlas has no valid frames");
    return items;
  } finally {
    if (signal?.aborted) {
      for (const frame of frames) {
        if (frame) frame.width = 0;
      }
    }
  }
}

const archiveImageTypes = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["webp", "image/webp"],
]);

async function readImageEntries(zip, decodeImage, isMacOsResourceForkPath, acceptWebp, { onProgress, signal }) {
  const paths = [];
  zip.forEach((path, entry) => {
    if (entry.dir || isMacOsResourceForkPath(path)) return;
    const extension = getFileExtensionLower(path);
    if (archiveImageTypes.has(extension) && (extension !== "webp" || acceptWebp)) paths.push(path);
  });
  paths.sort();
  if (paths.length === 0) throw new ZipIntakeError("zip_no_images", "ZIP contains no image files");
  const items = [];
  try {
    for (const path of paths) {
      signal?.throwIfAborted();
      const bytes = await zip.file(path).async("arraybuffer");
      signal?.throwIfAborted();
      const blob = new Blob([bytes], {
        type: archiveImageTypes.get(getFileExtensionLower(path)),
      });
      let image;
      try {
        image = await decodeImage(blob, { signal });
      } catch {
        signal?.throwIfAborted();
        throw new ZipIntakeError("zip_image_decode_failed", "Image decode failed: " + path);
      }
      const { naturalWidth: natW, naturalHeight: natH } = image;
      if (!(natW > 0 && natH > 0))
        throw new ZipIntakeError("zip_image_decode_failed", "Invalid image size: " + path);
      const item = {
        blob,
        name: path.slice(path.lastIndexOf("/") + 1),
        hasOwnName: true,
        natW,
        natH,
        source: "zip",
      };
      if (image.canvas) item.canvas = image.canvas;
      items.push(item);
      signal?.throwIfAborted();
      onProgress?.(items.length, paths.length);
    }
    signal?.throwIfAborted();
    return items;
  } finally {
    if (signal?.aborted) {
      for (const { canvas } of items) {
        if (canvas) canvas.width = 0;
      }
    }
  }
}

/** Load a ZIP as an atlas or a name-sorted PNG/JPEG sequence, without mutating the workset. */
export function createZipMediaDecoder({
  loadZip,
  collectAtlasEntries,
  decodeAtlas,
  encodeAtlasFrame,
  decodeImage,
  isMacOsResourceForkPath,
  acceptWebp = false,
  getLibrary = () => globalThis.JSZip,
}) {
  return async (file, { onProgress, signal } = {}) => {
    signal?.throwIfAborted();
    const library = await loadZipLibrary(loadZip, getLibrary);
    signal?.throwIfAborted();
    let archive;
    try {
      archive = await library.loadAsync(file);
    } catch (error) {
      signal?.throwIfAborted();
      throw new ZipIntakeError("zip_load_failed", "ZIP load failed: " + (error?.message || error));
    }

    signal?.throwIfAborted();
    const atlasEntries = await collectAtlasEntries(archive, { signal });
    signal?.throwIfAborted();
    const atlasMode = atlasEntries.length > 0;
    if (atlasMode) {
      const items = await readAtlasEntries(archive, atlasEntries, decodeAtlas, encodeAtlasFrame, { onProgress, signal });
      return { items, atlasMode, splitSources: null };
    }
    const items = await readImageEntries(
      archive,
      decodeImage,
      isMacOsResourceForkPath,
      acceptWebp,
      { onProgress, signal },
    );
    return { items, atlasMode, splitSources: items.map(({ blob }) => blob) };
  };
}
