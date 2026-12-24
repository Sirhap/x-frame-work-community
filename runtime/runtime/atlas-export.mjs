import { buildSpriteSheetDescriptors, computeTrimBox } from "../assets/local-independent-atlas.js";
import { renderFrameFileNameTemplate } from "../assets/local-frame-name-template.js";
import { planAtlasPages } from "./atlas-layout.js";
import { canvasToBlob, releaseCanvas } from "./canvas-resize.mjs";
import { godotAtlasWriter } from "./local-export-options.js";
import { quantizeCanvasToPng8 } from "./png8-quantize.mjs";

const canvasSizes = [16384, 8192, 4096];
const defaultCanvasSize = canvasSizes.at(-1);
const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

let canvasLimit = null;
let canvasLimitProbe = null;

function createCanvas(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function supportsCanvas(width, height) {
  const canvas = createCanvas(width, height);
  try {
    const context = canvas.getContext("2d");
    if (!context) return false;
    context.fillStyle = "#ff00ff";
    context.fillRect(0, 0, width, height);
    const isMagenta = ([red, green, blue]) => red === 255 && green === 0 && blue === 255;
    return (
      isMagenta(context.getImageData(0, 0, 1, 1).data) &&
      isMagenta(context.getImageData(width - 1, height - 1, 1, 1).data)
    );
  } catch {
    return false;
  } finally {
    releaseCanvas(canvas);
  }
}

function supportsCanvasSize(size) {
  // Test the side limit and a large area. Some browsers accept canvas dimensions that cannot be drawn.
  return supportsCanvas(size, 1) && supportsCanvas(size / 2, size / 2);
}

export const hasDetectedMaxCanvasSize = () => canvasLimit !== null;

/** A capped export within the fallback size needs no large allocation to probe the browser. */
export function detectMaxCanvasSize(requestedLimit) {
  if (requestedLimit > 0 && requestedLimit <= defaultCanvasSize) return defaultCanvasSize;
  if (!hasDetectedMaxCanvasSize()) {
    canvasLimit =
      typeof document === "undefined"
        ? defaultCanvasSize
        : (canvasSizes.find(supportsCanvasSize) ?? defaultCanvasSize);
  }
  return canvasLimit;
}

async function probeCanvasLimit() {
  for (const size of canvasSizes) {
    await nextTask();
    if (hasDetectedMaxCanvasSize()) break;
    if (supportsCanvasSize(size)) return (canvasLimit = size);
  }
  return (canvasLimit ??= defaultCanvasSize);
}

/** Share the browser limit probe between the editor and both atlas paths. */
export function detectMaxCanvasSizeAsync() {
  if (hasDetectedMaxCanvasSize() || typeof document === "undefined") {
    return Promise.resolve(detectMaxCanvasSize());
  }
  canvasLimitProbe ??= probeCanvasLimit().finally(() => {
    canvasLimitProbe = null;
  });
  return canvasLimitProbe;
}

export function alphaBoundingBox(canvas) {
  if (!canvas?.width || !canvas.height) return null;
  const context = canvas.getContext("2d");
  return computeTrimBox(context.getImageData(0, 0, canvas.width, canvas.height));
}

export function maxTrimCellSize(trimRects) {
  let cellW = 0;
  let cellH = 0;
  for (const rectangle of trimRects ?? []) {
    if (!rectangle) continue;
    cellW = Math.max(cellW, rectangle.w);
    cellH = Math.max(cellH, rectangle.h);
  }
  return cellW && cellH ? { cellW, cellH } : null;
}

export function releaseAtlasCanvases(canvases, blobs) {
  for (const canvas of canvases) releaseCanvas(canvas);
  canvases.length = 0;
  if (blobs) blobs.length = 0;
}

function drawAtlasFrame(context, image, placement, { frameW, frameH, trimData }) {
  const trim = trimData?.[placement.index];
  if (trim) {
    context.drawImage(image, trim.x, trim.y, trim.w, trim.h, placement.x, placement.y, trim.w, trim.h);
  } else {
    context.drawImage(image, placement.x, placement.y, frameW, frameH);
  }
}

function buildUnityDescriptor({
  layoutPage,
  sheetImageName,
  cellW,
  cellH,
  sourceW,
  sourceH,
  trimBoxes,
  formatFrameName,
}) {
  const lines = [
    "#",
    "# Sprite sheet data for Unity.",
    "#",
    '# To import these sprites into your Unity project, download "TexturePackerImporter":',
    "# https://www.codeandweb.com/texturepacker/unity",
    "#",
    "# $TexturePacker:SmartUpdate:a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6:b1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6:c1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6$",
    "#",
    ":format=40300",
    `:texture=${sheetImageName}`,
    `:size=${layoutPage.sheetW}x${layoutPage.sheetH}`,
    ":pivotpoints=enabled",
    ":borders=disabled",
    ":alphahandling=ClearTransparentPixels",
  ];
  if (trimBoxes) lines.push(`# FramePacker:sourceSize=${sourceW}x${sourceH}`);
  lines.push("");
  for (const { index, x, y } of layoutPage.frames) {
    const trim = trimBoxes?.[index];
    // The default export uses the full cell for Unity, even when its rendered sprite is trimmed.
    const bottom = layoutPage.sheetH - y - cellH;
    const pivotX = (sourceW / 2 - (trim?.x ?? 0)) / cellW;
    const pivotY = (cellH - sourceH + (trim?.y ?? 0)) / cellH;
    const rectangle = `${x};${bottom};${cellW};${cellH}`;
    const vertices = `0;0;${cellW};0;${cellW};${cellH};0;${cellH}`;
    lines.push(
      `${formatFrameName(index)};${rectangle}; ${pivotX};${pivotY}; 0;0;0;0; 4;${vertices}; 2;0;1;2;0;2;3`,
    );
  }
  return lines.join("\n");
}

function writeAtlasDescriptors(zip, pageBaseName, options, config) {
  const {
    sheetDescJson: json,
    sheetDescTpsheet: tpsheet,
    sheetDescTpsheetUnity: unity,
    sheetDescPlist: plist,
  } = config;
  const descriptors = buildSpriteSheetDescriptors({ ...options, formats: { json, tpsheet, plist } });
  // Preserve the original ZIP entry order, including both engine variants when requested.
  for (const descriptor of descriptors) {
    if (descriptor.format === "plist") continue;
    const suffix = descriptor.format === "tpsheet" && unity ? "-Godot" : "";
    zip.file(`${pageBaseName}${suffix}.${descriptor.ext}`, descriptor.text);
  }
  if (unity) {
    zip.file(`${pageBaseName}${tpsheet ? "-Unity" : ""}.tpsheet`, buildUnityDescriptor(options));
  }
  const plistDescriptor = descriptors.find(({ format }) => format === "plist");
  if (plistDescriptor) zip.file(`${pageBaseName}.plist`, plistDescriptor.text);
}

function writeAtlasPage(zip, blob, options) {
  const {
    pageBaseName,
    frameName,
    atlasPage,
    cellW,
    cellH,
    sourceW,
    sourceH,
    trimBoxes,
    writeGodot,
    config,
  } = options;
  const imageFileName = `${pageBaseName}.png`;
  zip.file(imageFileName, blob);
  writeGodot?.(zip, pageBaseName, atlasPage, cellW, cellH, sourceW, sourceH, trimBoxes);
  writeAtlasDescriptors(
    zip,
    pageBaseName,
    {
      layoutPage: atlasPage,
      sheetImageName: imageFileName,
      cellW,
      cellH,
      sourceW,
      sourceH,
      trimBoxes,
      formatFrameName: frameName,
    },
    config,
  );
}

async function encodeAtlasPages(canvases, { pngBitDepth, isCancelled, onProgress }) {
  const blobs = [];
  let downgraded = false;
  for (const [pageIndex, canvas] of canvases.entries()) {
    if (isCancelled()) return null;
    let blob = null;
    if (pngBitDepth === "8") {
      blob = await quantizeCanvasToPng8(canvas, window);
      if (!blob) downgraded = true;
    }
    blob ??= await canvasToBlob(canvas);
    releaseCanvas(canvas);
    if (!blob) return null;
    blobs.push(blob);
    onProgress?.(pageIndex + 1, canvases.length);
  }
  return { blobs, downgraded };
}

async function compressAtlasPages(blobs, { level, isCancelled, onProgress, compressPngBlob, log }) {
  let compressionFailed = false;
  for (let index = 0; index < blobs.length; index += 1) {
    if (isCancelled()) return null;
    try {
      const result = await compressPngBlob(blobs[index], level);
      blobs[index] = result.blob;
      if (result.compressionFailed) compressionFailed = true;
    } catch (error) {
      log(`[doSheetExport] zopfli failed for page ${index}, keeping original:`, error?.message);
      compressionFailed = true;
    }
    onProgress?.(index + 1, blobs.length);
  }
  return compressionFailed;
}

function reportZipProgress(progress, onProgress) {
  const percent = Number.isFinite(progress?.percent) ? progress.percent : 0;
  onProgress?.(Math.max(0, Math.min(100, percent)), 100);
}

/** Create the renderer shared by the sheet preview and the ZIP exporter. */
export function createAtlasExporter(deps) {
  const { resolveExportFrame, decodeImage, resizeFrameBlob } = deps;
  let activeExport = null;

  /** Scan in workset order, retaining empty frames as null slots. */
  async function scanFrameTrimRects(frames, forceOriginalFrames, onProgress, isCancelled) {
    if (typeof document === "undefined") return null;
    const trimRects = [];
    for (const [index, frame] of frames.entries()) {
      if (isCancelled?.()) return null;
      const source = resolveExportFrame(frame, { preferEdited: !forceOriginalFrames });
      let canvas;
      let trimRect = null;
      if (source != null) {
        try {
          const image = await decodeImage(source);
          canvas = createCanvas(image.naturalWidth, image.naturalHeight);
          canvas.getContext("2d").drawImage(image, 0, 0);
          trimRect = alphaBoundingBox(canvas);
        } catch {
          // A frame that cannot be scanned keeps its untrimmed slot.
        } finally {
          releaseCanvas(canvas);
        }
      }
      trimRects.push(trimRect);
      onProgress?.(index + 1, frames.length);
      if ((index + 1) % 10 === 0) await nextTask();
    }
    return trimRects;
  }

  /** Render each page in plan order. The caller owns the returned canvases. */
  async function renderAtlasPages(frames, { pages }, options, onProgress, isCancelled) {
    if (typeof document === "undefined") return null;
    const canvases = [];
    let renderedFrames = 0;
    let completed = false;
    const sourceOptions = { preferEdited: options.forceOriginalFrames !== true };
    try {
      for (const page of pages) {
        if (isCancelled?.()) return null;
        const canvas = createCanvas(page.sheetW, page.sheetH);
        canvases.push(canvas);
        const context = canvas.getContext("2d");
        if (!context) return null;
        for (const placement of page.frames) {
          if (isCancelled?.()) return null;
          const blob = resolveExportFrame(frames[placement.index], sourceOptions);
          if (blob != null) {
            const image = await decodeImage(blob);
            if (isCancelled?.()) return null;
            drawAtlasFrame(context, image, placement, options);
          }
          renderedFrames += 1;
          onProgress?.(renderedFrames, frames.length);
          if (blob != null) await nextTask();
        }
      }
      completed = !isCancelled?.();
      return completed ? canvases : null;
    } catch (error) {
      deps.log("[doSheetExport] could not render atlas textures:", error?.message);
      return null;
    } finally {
      if (!completed) releaseAtlasCanvases(canvases);
    }
  }

  async function prepareAtlasFrames(frames, options, isCancelled) {
    const { forceOriginalFrames, resolutionOptions } = options;
    const sourceOptions = { preferEdited: !forceOriginalFrames };
    const prepared = [];
    for (const frame of frames) {
      if (isCancelled()) return null;
      let blob = resolveExportFrame(frame, sourceOptions);
      if (blob != null && resolutionOptions?.width && resolutionOptions.height) {
        const { width, height, algorithm, mode, scaleX, scaleY, fill, offset, flipX, flipY } =
          resolutionOptions;
        try {
          blob = await resizeFrameBlob(blob, width, height, algorithm || "pixel", {
            mode,
            scaleX,
            scaleY,
            fill,
            offset,
            flipX,
            flipY,
          });
        } catch (error) {
          deps.log("[doSheetExport] frame resize failed, keeping original:", error?.message);
        }
      }
      prepared.push({ blob, editedBlob: null });
    }
    return prepared;
  }

  async function createAtlasLayout(prepared, { config, resolutionOptions, isCancelled, onCanvasLimit }) {
    const sourceW = resolutionOptions?.width || config.videoWidth;
    const sourceH = resolutionOptions?.width ? resolutionOptions.height : config.videoHeight;
    let trimBoxes = null;
    let cellW = sourceW;
    let cellH = sourceH;
    if (config.sheetTrim) {
      const scanned = await scanFrameTrimRects(prepared, false, null, isCancelled);
      if (scanned == null) return null;
      const trimCells = maxTrimCellSize(scanned);
      if (trimCells) {
        trimBoxes = scanned;
        ({ cellW, cellH } = trimCells);
      }
    }
    if (isCancelled()) return null;
    const browserMax = detectMaxCanvasSize(onCanvasLimit || config.sheetMaxSizeMax ? undefined : config.sheetMaxSize);
    onCanvasLimit?.(browserMax);
    const plan = planAtlasPages(prepared.length, cellW, cellH, {
      browserMax,
      columns: config.sheetColumnsAuto ? null : config.sheetColumns,
      padding: config.sheetPadding,
      maxSize: config.sheetMaxSizeMax ? null : config.sheetMaxSize,
      pot: config.sheetPotAlign,
    });
    if (!plan.pages.length) return null;
    return { plan, sourceW, sourceH, cellW, cellH, trimBoxes };
  }

  async function packageAtlas(Zip, textures, layout, options) {
    const { config, fileName, frameNamingTemplate, isCancelled, onProgress, setStage, zopfliLevel } = options;
    const { plan, sourceW, sourceH, cellW, cellH, trimBoxes } = layout;
    const { blobs, downgraded } = textures;
    const pageCount = plan.pages.length;
    const level = deps.normalizeCompressionLevel(zopfliLevel);
    let compressionFailed = false;
    if (deps.isZopfliEnabled(level)) {
      setStage("compressing", pageCount);
      compressionFailed = await compressAtlasPages(blobs, {
        level,
        isCancelled,
        onProgress,
        compressPngBlob: deps.compressPngBlob,
        log: deps.log,
      });
      if (compressionFailed == null) return null;
    }
    const zip = new Zip();
    const namingTemplate = frameNamingTemplate || "spritesheet_{n}";
    const frameDigits = Math.max(3, String(options.frameCount).length);
    const frameName = (index) => `${String(index + 1).padStart(frameDigits, "0")}.png`;
    const writeGodot = await godotAtlasWriter(config.localOptions);
    for (const [pageIndex, atlasPage] of plan.pages.entries()) {
      if (isCancelled()) return null;
      const pageBaseName = deps.pageName?.(pageIndex, pageCount) ?? renderFrameFileNameTemplate(namingTemplate, {
        index: pageIndex,
        total: pageCount,
      });
      writeAtlasPage(zip, blobs[pageIndex], {
        pageBaseName,
        frameName,
        atlasPage,
        sourceW,
        sourceH,
        cellW,
        cellH,
        trimBoxes,
        config,
        writeGodot,
      });
    }
    // Starting ZIP generation commits the download, as on the default export path.
    setStage("zipping", 100);
    const blob = await zip.generateAsync({ type: "blob" }, (progress) => {
      reportZipProgress(progress, onProgress);
    });
    const outputName = `${fileName || deps.defaultFileName()}_sheet.zip`;
    deps.saveBlob(blob, outputName);
    return { fileName: outputName, fileSize: deps.formatFileSize(blob.size), downgraded, compressionFailed };
  }

  /**
   * Export ordered source frames using the same config snapshot and dimensions as the default tool.
   * @param {object[]} frames Frames in workset order
   * @param {object} options Snapshot settings, stage callbacks, and optional cancellation predicate
   * @returns {Promise<object|null>} Download metadata, or null for an incomplete export
   */
  async function exportAtlas(frames, options) {
    const Zip = deps.getZip();
    if (!Zip || !frames.length) return null;
    const controller = new AbortController();
    activeExport = controller;
    const isCancelled = () => controller.signal.aborted || options.isCancelled?.();
    const { onProgress, onStageChange, onCanvasLimit, config, resolutionOptions } = options;
    const setStage = (stage, total) => {
      onStageChange?.(stage);
      onProgress?.(0, total);
    };
    let canvases;
    try {
      const prepared = await prepareAtlasFrames(frames, options, isCancelled);
      if (!prepared || isCancelled()) return null;
      const layout = await createAtlasLayout(prepared, {
        config,
        resolutionOptions,
        onCanvasLimit,
        isCancelled,
      });
      if (!layout || isCancelled()) return null;
      const { plan, cellW, cellH, trimBoxes } = layout;
      setStage("composing", frames.length);
      canvases = await renderAtlasPages(
        prepared,
        plan,
        { frameW: cellW, frameH: cellH, trimData: trimBoxes },
        onProgress,
        isCancelled,
      );
      if (!canvases) return null;
      setStage("packaging", plan.pages.length);
      const textures = await encodeAtlasPages(canvases, {
        pngBitDepth: options.pngBitDepth,
        onProgress,
        isCancelled,
      });
      if (!textures || isCancelled()) return null;
      return await packageAtlas(Zip, textures, layout, {
        ...options,
        frameCount: frames.length,
        setStage,
        isCancelled,
      });
    } finally {
      if (canvases) releaseAtlasCanvases(canvases);
      if (activeExport === controller) activeExport = null;
    }
  }

  return { renderAtlasPages, scanFrameTrimRects, exportAtlas, abortAtlasExport: () => activeExport?.abort() };
}
