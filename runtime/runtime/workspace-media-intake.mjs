import { decodeApngFrames, decodeGifFrames } from "./animated-image-intake.js";
import { resizeImageToCanvas } from "./canvas-resize.mjs";
import {
  classifyMediaFiles,
  getFileExtensionLower,
  isSvgImageFile,
  ROUTE_APNG,
  ROUTE_GIF,
  ROUTE_IMAGE,
  ROUTE_VIDEO,
  ROUTE_ZIP,
} from "./media-intake.mjs";
import { parseGIF, decompressFrames } from "./vendor/gifuct.mjs";
import { extractWorkspaceVideoFrames } from "./video-frame-intake.mjs";
import { decodeWorkspaceZipFrames } from "./workspace-zip-intake.mjs";
import { decodeStaticSvg, StaticSvgError } from "./static-svg-intake.mjs";

const stillMimeByExtension = new Map([
  ["png", "image/png"],
  ["apng", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["webp", "image/webp"],
  ["bmp", "image/bmp"],
  ["avif", "image/avif"],
  ["gif", "image/gif"],
]);

function withIntakeMime(file) {
  if (file.type !== "" && file.type !== "application/octet-stream" && file.type !== "image/apng") return file;
  const mime = stillMimeByExtension.get(getFileExtensionLower(file.name));
  if (!mime) return file;
  return new File([file], file.name, { type: mime, lastModified: file.lastModified });
}

function canvasFromImageData(image, duration) {
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  canvas.getContext("2d").putImageData(image, 0, 0);
  return { canvas, width: canvas.width, height: canvas.height, duration };
}

async function decodeStill(file) {
  if (isSvgImageFile(file)) return [await decodeStaticSvg(file)];
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d").drawImage(bitmap, 0, 0);
    return [{ canvas, width: canvas.width, height: canvas.height, duration: 0 }];
  } finally {
    bitmap.close();
  }
}

async function decodeFile(file, route, { video, signal, onProgress }) {
  if (route === ROUTE_VIDEO) {
    return extractWorkspaceVideoFrames(file, { ...video, signal, onProgress });
  }
  if (route === ROUTE_ZIP) {
    return decodeWorkspaceZipFrames(file, {
      signal,
      // Without a visible progress bar, the decoder yields for cancellation only.
      onProgress: onProgress && ((done, total) => onProgress(done / total)),
    });
  }
  if (route === ROUTE_IMAGE) return { frames: await decodeStill(file), sourceType: route };
  const decoded =
    route === ROUTE_GIF
      ? await decodeGifFrames(file, async () => ({ parseGIF, decompressFrames }))
      : await decodeApngFrames(file, globalThis.UPNG);
  return {
    frames: decoded.frames.map((image, index) => canvasFromImageData(image, decoded.durations?.[index] ?? 0)),
    sourceType: route,
  };
}

function fitFrame(frame, size, keepRefitSource) {
  if (!size || (frame.width === size.width && frame.height === size.height)) return frame;
  const canvas = resizeImageToCanvas(frame.canvas, size.width, size.height, "smooth", {
    mode: "fit",
    fill: { strategy: "transparent" },
  });
  if (canvas == null) throw new Error("无法将素材适配到当前画布");
  const fitted = { ...frame, canvas, width: canvas.width, height: canvas.height };
  if (keepRefitSource) fitted.refitSource = frame.canvas;
  return fitted;
}

/**
 * Decode the selected intake route without mutating the existing project.
 * `keepRefitSource` retains the original canvas of an adapted frame for interactive refitting.
 */
export async function loadWorkspaceMedia(files, { video, fitTo, keepRefitSource = false, signal, onFile, onProgress }) {
  signal.throwIfAborted();
  const intake = await classifyMediaFiles(Array.from(files, withIntakeMime));
  signal.throwIfAborted();
  if (intake.route == null) throw new Error("没有可导入的文件");

  const frames = [];
  const names = [];
  let fileSize = 0;
  let sourceType = intake.route;
  let ignoredCount = intake.ignoredCount;
  let imageError;
  for (const file of intake.files) {
    signal.throwIfAborted();
    onFile?.(file, intake.route);
    let decoded;
    try {
      decoded = await decodeFile(file, intake.route, { video, signal, onProgress });
    } catch (error) {
      signal.throwIfAborted();
      if (intake.route !== ROUTE_IMAGE) throw error;
      imageError ??= error;
      ignoredCount++;
      continue;
    }
    signal.throwIfAborted();
    const baseName = file.name.replace(/\.[^.]+$/, "");
    for (const [index, item] of decoded.frames.entries()) {
      const name = item.name ? `${item.name}.png` : `${baseName}-${String(index).padStart(4, "0")}.png`;
      frames.push({ ...fitFrame(item, fitTo, keepRefitSource), name, blob: item.blob ?? file, originalIndex: index });
    }
    names.push(file.name);
    fileSize += file.size;
    sourceType = decoded.sourceType;
  }
  if (frames.length === 0) {
    if (imageError instanceof StaticSvgError) throw imageError;
    const error = new Error("素材未生成可用的帧", { cause: imageError });
    if (intake.route === ROUTE_IMAGE) error.code = "IMAGE_LOAD_FAILED";
    throw error;
  }
  return { frames, fileName: names.join(", "), fileSize, sourceType, ignoredCount };
}
