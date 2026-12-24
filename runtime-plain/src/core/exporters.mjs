// 导出实现：新外壳与旧外壳共用的一套编码逻辑。
// 依赖均由 index/next 页面注入：JSZip、UPNG、pako；模块内动态引入 gifenc / mediabunny / 图集导出器。
import { animationFrameDelays } from "./export-options.mjs";
import { buildSvgExport } from "../../../runtime/runtime/svg-frame-export.mjs";
import { createGifExporter } from "../../../runtime/runtime/gif-export.mjs";
import { createAtlasExporter } from "../../../runtime/runtime/atlas-export.mjs";
import { createScmlExporter } from "../../../runtime/runtime/scml-export.mjs";
import { createPngCompressor } from "../../../runtime/runtime/png-compression.mjs";
import { quantizeCanvasToPng8 } from "../../../runtime/runtime/png8-quantize.mjs";
import { renderFrameFileNameTemplate } from "../../../runtime/assets/local-frame-name-template.js";
import {
  LEVEL_MAX,
  LEVEL_OFF,
  LEVEL_STANDARD,
  normalizeCompressionLevel as normalizeExporterCompressionLevel,
} from "../../../runtime/assets/local-zopfli-level.js";
import { canvasToPngBlobSync, decodeBlobToImage, formatFileSize } from "../utils/frame-blob.mjs";
import { createVideoExporters } from "../../../runtime/runtime/video-export.mjs";
import {
  probeMp4EncoderPath,
  probeWebmEncoderPath,
} from "../../../runtime/runtime/video-encoder-support.mjs";

export { formatFileSize };

const MEDIABUNNY_URL = "/static/vendor/mediabunny-1.55.2.min.mjs";
const pngCompressor = createPngCompressor({
  loadPng: (report) => report(globalThis.pako ? "loaded" : "failed"),
  log: (...details) => console.debug(...details),
});
let mediabunnyPromise = null;

function loadMediabunny() {
  if (!mediabunnyPromise) {
    mediabunnyPromise = import(MEDIABUNNY_URL).catch((error) => {
      mediabunnyPromise = null;
      throw new Error("Mediabunny 加载失败: " + error.message);
    });
  }
  return mediabunnyPromise;
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 导出被取消时统一抛 AbortError，界面据此静默收尾 */
function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  const error = new Error("导出已取消");
  error.name = "AbortError";
  throw error;
}

function reportProgress(onProgress, done, total, stage = "encoding") {
  onProgress?.(done, total, stage);
}

const canvasToBlob = (canvas) =>
  new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("canvas.toBlob 失败"))), "image/png"),
  );

/** Translate the workbench's numeric settings to the shared PNG compression profiles. */
function pngCompressionProfile(level) {
  if (level === 1) return LEVEL_STANDARD;
  if (level === 3) return LEVEL_MAX;
  return normalizeExporterCompressionLevel(level);
}

async function compressPng(blob, compressionLevel, signal) {
  const profile = pngCompressionProfile(compressionLevel);
  const { blob: compressed } = await pngCompressor.compressBlob(blob, profile, { abortSignal: signal });
  throwIfAborted(signal);
  return compressed;
}

/** 统一尺寸画布，供各格式按同一宽高编码 */
function uniformCanvas(frames) {
  const width = Math.max(...frames.map((frame) => frame.canvas.width));
  const height = Math.max(...frames.map((frame) => frame.canvas.height));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  context.imageSmoothingEnabled = false;
  return { canvas, context, width, height };
}

export async function exportPngSequence(frames, { prefix = "framepacker", signal, onProgress } = {}) {
  for (const [index, frame] of frames.entries()) {
    throwIfAborted(signal);
    const blob = await canvasToBlob(frame.canvas);
    downloadBlob(blob, `${prefix}-${String(index).padStart(4, "0")}.png`);
    reportProgress(onProgress, index + 1, frames.length);
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  return { count: frames.length };
}

/** Share the bit depth and lossless compression pipeline between standalone PNG and ZIP. */
async function encodeFramePng(canvas, pngMode, compressionLevel, signal) {
  throwIfAborted(signal);
  const indexed = pngMode === "PNG-8" ? await quantizeCanvasToPng8(canvas, globalThis) : null;
  return compressPng(indexed ?? await canvasToBlob(canvas), compressionLevel, signal);
}

async function exportSinglePng(frames, { prefix, pngMode, compressionLevel, signal, onProgress }) {
  if (frames.length !== 1) throw new Error("单张 PNG 只支持导出一帧，请改用 ZIP");
  const blob = await encodeFramePng(frames[0].canvas, pngMode, compressionLevel, signal);
  const fileName = (prefix || "framepacker").replace(/\.png$/i, "") + ".png";
  downloadBlob(blob, fileName);
  reportProgress(onProgress, 1, 1);
  return { blob, fileName };
}

/** Keep the JSZip stream pausable until delivery and avoid concatenating the whole archive in JS. */
function packageFrameZip(zip, compression, signal, onProgress) {
  throwIfAborted(signal);
  const stream = zip.generateInternalStream({ type: "uint8array", compression });
  return new Promise((resolve, reject) => {
    const chunks = [];
    const fail = (error) => {
      signal?.removeEventListener("abort", abort);
      chunks.length = 0;
      reject(error);
    };
    const abort = () => {
      stream.pause();
      fail(new DOMException("导出已取消", "AbortError"));
    };
    signal?.addEventListener("abort", abort, { once: true });
    stream.on("data", (bytes, { percent }) => {
      if (signal?.aborted) return;
      chunks.push(bytes);
      reportProgress(onProgress, percent, 100, "zipping");
    });
    stream.on("error", fail);
    stream.on("end", () => {
      signal?.removeEventListener("abort", abort);
      if (signal?.aborted) return;
      try {
        resolve(new Blob(chunks, { type: "application/zip" }));
      } catch (error) {
        fail(error);
      }
    });
    stream.resume();
  });
}

export async function exportZip(
  frames,
  { prefix = "framepacker", frameNaming = "", pngMode = "PNG-32", compressionLevel, signal, onProgress } = {},
) {
  const JSZip = globalThis.JSZip;
  if (!JSZip) throw new Error("JSZip 未加载");
  const zip = new JSZip();
  const folder = zip.folder("frames");
  for (const [index, frame] of frames.entries()) {
    throwIfAborted(signal);
    // 有命名模板时按模板渲染，未填写时用与预览一致的三位序号（从 1 开始）
    const name = frameNaming
      ? `${renderFrameFileNameTemplate(frameNaming, { index, total: frames.length })}.png`
      : `${String(index + 1).padStart(3, "0")}.png`;
    folder.file(name, await encodeFramePng(frame.canvas, pngMode, compressionLevel, signal));
    reportProgress(onProgress, index + 1, frames.length);
  }
  reportProgress(onProgress, 0, 100, "zipping");
  // Only an explicit "off" skips redundant DEFLATE over PNGs. Keep the old archive default.
  const store = compressionLevel === 0 || compressionLevel === LEVEL_OFF || compressionLevel === false;
  const blob = await packageFrameZip(zip, store ? "STORE" : "DEFLATE", signal, onProgress);
  throwIfAborted(signal);
  downloadBlob(blob, `${prefix}.zip`);
  return { blob, fileName: `${prefix}.zip` };
}

/** Encode in a dedicated worker; terminate on abort even while the codec is inside a synchronous loop. */
function encodeApngInWorker(job, signal) {
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    const worker = new Worker("/static/wasm/apng-export-worker.js");
    let settled = false;
    const settle = (callback, value) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", abort);
      worker.terminate();
      callback(value);
    };
    const abort = () => settle(reject, new DOMException("导出已取消", "AbortError"));
    signal?.addEventListener("abort", abort, { once: true });
    worker.onmessage = ({ data }) => {
      if (data.error) settle(reject, new Error(data.error));
      else settle(resolve, data.result);
    };
    worker.onerror = (event) => settle(reject, new Error(event.message || "APNG 编码组件加载失败"));
    worker.onmessageerror = () => settle(reject, new Error("未能接收 APNG 编码结果"));
    try {
      worker.postMessage(job, job.buffers);
    } catch (error) {
      settle(reject, error);
    }
  });
}

export async function exportApng(
  frames,
  {
    prefix = "framepacker",
    fps = 30,
    sourceTiming = true,
    loop = 0,
    pngMode = "PNG-32",
    compressionLevel,
    signal,
    onProgress,
  } = {},
) {
  throwIfAborted(signal);
  const buffers = [];
  const delays = animationFrameDelays("apng", frames, { fps, sourceTiming });
  const { canvas, context, width, height } = uniformCanvas(frames);
  try {
    // Paint the progress UI before the first GPU readback. Keep later readbacks in short slices.
    reportProgress(onProgress, 0, frames.length, "preparing");
    await new Promise((resolve) => setTimeout(resolve, 0));
    let sliceStarted = performance.now();
    for (const [index, frame] of frames.entries()) {
      throwIfAborted(signal);
      context.clearRect(0, 0, width, height);
      context.drawImage(frame.canvas, 0, 0);
      buffers.push(context.getImageData(0, 0, width, height).data.buffer);
      reportProgress(onProgress, index + 1, frames.length, "preparing");
      if (performance.now() - sliceStarted >= 8 && index + 1 < frames.length) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        sliceStarted = performance.now();
      }
    }
  } finally {
    canvas.width = canvas.height = 0;
  }
  reportProgress(onProgress, 0, 1, "encoding");
  const paletteSize = pngMode === "PNG-8" ? 256 : 0;
  const bytes = await encodeApngInWorker({ buffers, width, height, paletteSize, delays, loop }, signal);
  throwIfAborted(signal);
  reportProgress(onProgress, 0, 1, "compressing");
  const blob = await compressPng(new Blob([bytes], { type: "image/png" }), compressionLevel, signal);
  downloadBlob(blob, `${prefix}.png`);
  return { blob, fileName: `${prefix}.png` };
}

/** Share palette, transparency and temporal filters with the workspace GIF encoder. */
export async function exportGif(
  frames,
  {
    prefix = "framepacker",
    fps = 12,
    sourceTiming = true,
    loop = 0,
    dither = false,
    gifAlphaThreshold = 128,
    gifColorMode = "default",
    gifDenoiseLevel = 0,
    gifExportAlphaMode = "hard",
    gifCompressionLevel = 0,
    saveBlob = downloadBlob,
    signal,
    onProgress,
  } = {},
) {
  throwIfAborted(signal);
  let blob;
  const encode = createGifExporter({
    resolveFrame: (frame) => frame.canvas,
    resizeFrame: (source) => source,
    decodeImage: (source) => source,
    download: (file) => { blob = file; },
    formatFileSize,
    log: (...details) => console.debug(...details),
    warn: (...details) => console.warn(...details),
  });
  const { width, height } = frames[0].canvas;
  const result = await encode(frames, {
    fileName: prefix,
    resolutionOptions: { width, height },
    fps,
    durations: animationFrameDelays("gif", frames, { fps, sourceTiming }),
    // The UI counts total plays; GIF stores 16-bit extra repeats (0 forever, -1 omits the extension).
    repeat: loop === 0 ? 0 : loop === 1 ? -1 : Math.min(loop - 1, 0xffff),
    colorMode: gifColorMode,
    alphaThreshold: gifAlphaThreshold,
    alphaMode: gifExportAlphaMode,
    denoiseThreshold: gifDenoiseLevel,
    ditherEnabled: dither,
    compressionLevel: gifCompressionLevel,
    abortSignal: signal,
  }, { onProgress });
  throwIfAborted(signal);
  if (!result || !blob) throw new Error("GIF 编码失败");
  saveBlob(blob, result.fileName);
  return { ...result, blob };
}

/** Route unsupported WebCodecs configurations through the shared video recorder. */
async function exportWithMediaRecorder(frames, { prefix, fps, format, quality, qualityName, codec, signal, onProgress }) {
  const isMp4 = format === "mp4";
  const { canvas, context, width, height } = uniformCanvas(frames);
  function resizeFrame(source, width, height) {
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    context.clearRect(0, 0, width, height);
    context.drawImage(source, 0, 0, width, height);
    return canvas;
  }
  let blob;
  const exporter = createVideoExporters({
    resolveExportFrame: (frame) => frame.canvas,
    loadMediabunny,
    resizeFrameCanvas: resizeFrame,
    warn: (...details) => console.warn(...details),
    triggerDownload: (file) => {
      blob = file;
    },
    formatFileSize,
  });
  const encode = isMp4 ? exporter.encodeMp4 : exporter.encodeWebm;
  const result = await encode(
    frames,
    {
      fps,
      codec,
      quality: qualityName ?? (quality < 0.12 ? "low" : quality > 0.12 ? "high" : "medium"),
      fileName: prefix,
      resolutionOptions: { width, height },
      abortSignal: signal,
    },
    { onProgress },
  );
  throwIfAborted(signal);
  if (!result || result.unsupported || !blob) {
    throw new Error(`当前浏览器不支持 ${format.toUpperCase()} 编码`);
  }
  downloadBlob(blob, result.fileName);
  return { blob, fileName: result.fileName, downgraded: result.downgraded };
}

export async function exportVideo(
  frames,
  { prefix = "framepacker", fps = 30, format = "mp4", quality = 0.12, qualityName, codec: webmCodec, signal, onProgress } = {},
) {
  const isMp4 = format === "mp4";
  const codec = isMp4 ? "avc" : webmCodec === "vp8" ? "vp8" : "vp9";
  const encoderPath = isMp4 ? await probeMp4EncoderPath() : await probeWebmEncoderPath(codec);
  if (encoderPath.path === "mediarecorder") {
    return exportWithMediaRecorder(frames, { prefix, fps, format, quality, qualityName, codec, signal, onProgress });
  }
  if (encoderPath.path === "unsupported") {
    throw new Error(`当前浏览器不支持 ${format.toUpperCase()} 编码`);
  }
  const { Output, BufferTarget, CanvasSource, Mp4OutputFormat, WebMOutputFormat, Quality, canEncodeVideo } =
    await loadMediabunny();
  if (typeof canEncodeVideo === "function" && !(await canEncodeVideo(codec))) {
    throw new Error(`当前浏览器不支持 ${codec} 编码`);
  }
  const { canvas, context, width, height } = uniformCanvas(frames);
  const fixedWidth = isMp4 ? Math.max(2, width - (width % 2)) : width;
  const fixedHeight = isMp4 ? Math.max(2, height - (height % 2)) : height;
  canvas.width = fixedWidth;
  canvas.height = fixedHeight;

  context.clearRect(0, 0, fixedWidth, fixedHeight);
  context.drawImage(frames[0].canvas, 0, 0, fixedWidth, fixedHeight);

  const source = new CanvasSource(canvas, {
    codec,
    alpha: isMp4 ? "discard" : "keep",
    quality: new Quality({
      bitrate: Math.round(fixedWidth * fixedHeight * fps * quality),
      bitrateMode: "variable",
    }),
    keyFrameInterval: 2,
  });
  const target = new BufferTarget();
  const output = new Output({ format: isMp4 ? new Mp4OutputFormat() : new WebMOutputFormat(), target });
  output.addVideoTrack(source, { frameRate: fps });
  await output.start();
  const step = 1 / fps;
  for (const [index, frame] of frames.entries()) {
    throwIfAborted(signal);
    context.clearRect(0, 0, fixedWidth, fixedHeight);
    context.drawImage(frame.canvas, 0, 0, fixedWidth, fixedHeight);
    await source.add(index * step, step);
    reportProgress(onProgress, index + 1, frames.length);
  }
  reportProgress(onProgress, 0, 1, "muxing");
  await output.finalize();
  throwIfAborted(signal);
  const blob = new Blob([target.buffer], { type: isMp4 ? "video/mp4" : "video/webm" });
  const fileName = `${prefix}.${isMp4 ? "mp4" : "webm"}`;
  downloadBlob(blob, fileName);
  return { blob, fileName };
}

/** Export atlas pages with the workbench's PNG quality and page naming settings. */
export async function exportAtlas(
  frames,
  {
    prefix = "framepacker",
    columns = 0,
    padding = 0,
    trim = false,
    pot = false,
    maxSize = 0,
    desc = {},
    pageName,
    saveBlob = downloadBlob,
    fps = 30,
    loop = 0,
    sourceTiming = true,
    frameNaming = "",
    pngMode = "PNG-32",
    compressionLevel,
    signal,
    onProgress,
  } = {},
) {
  throwIfAborted(signal);
  if (!globalThis.JSZip) throw new Error("JSZip 未加载");
  const width = Math.max(...frames.map((frame) => frame.width ?? frame.canvas.width));
  const height = Math.max(...frames.map((frame) => frame.height ?? frame.canvas.height));
  // columns <= 0 交给布局按帧数自动算列；> 0 时固定列数
  const fixedColumns = Number(columns) > 0;
  const limitedMaxSize = Number(maxSize) > 0;
  const { json = true, tpsheet = false, tpsheetUnity = false, plist = false } = desc;
  const exporter = createAtlasExporter({
    pageName,
    resolveExportFrame: (frame, options) => {
      if (frame?.canvas) return canvasToPngBlobSync(frame.canvas);
      if (options?.preferEdited) return frame?.editedBlob ?? frame?.blob ?? null;
      return frame?.blob ?? null;
    },
    decodeImage: decodeBlobToImage,
    resizeFrameBlob: async () => {
      throw new Error("图集导出未启用逐帧缩放");
    },
    getZip: () => globalThis.JSZip,
    saveBlob: (blob, fileName) => {
      throwIfAborted(signal);
      saveBlob(blob, fileName);
    },
    formatFileSize,
    defaultFileName: () => prefix,
    normalizeCompressionLevel: normalizeExporterCompressionLevel,
    isZopfliEnabled: (level) => level !== LEVEL_OFF,
    compressPngBlob: (blob, level) => pngCompressor.compressBlob(blob, level, { abortSignal: signal }),
    log: (...args) => console.debug("[atlas]", ...args),
  });
  let stage = "preparing";
  reportProgress(onProgress, 0, frames.length, stage);
  return await exporter
    .exportAtlas(frames, {
      config: {
        videoWidth: width,
        videoHeight: height,
        sheetTrim: trim === true,
        sheetColumnsAuto: !fixedColumns,
        sheetColumns: fixedColumns ? Number(columns) : 8,
        sheetPadding: Math.max(0, Number(padding) || 0),
        sheetMaxSizeMax: !limitedMaxSize,
        sheetMaxSize: limitedMaxSize ? Number(maxSize) : 2048,
        sheetPotAlign: pot === true,
        sheetDescJson: json !== false,
        sheetDescTpsheet: tpsheet === true,
        sheetDescTpsheetUnity: tpsheetUnity === true,
        sheetDescPlist: plist === true,
        localOptions: {
          godot: desc.tres === true,
          fps,
          loop: loop === 0,
          durations: desc.tres && sourceTiming ? frames.map(({ duration }) => duration) : null,
        },
      },
      fileName: prefix,
      frameNamingTemplate: frameNaming.trim() || "spritesheet_{n}",
      frameCount: frames.length,
      pngBitDepth: pngMode === "PNG-8" ? "8" : "32",
      zopfliLevel: pngCompressionProfile(compressionLevel),
      isCancelled: () => signal?.aborted === true,
      onStageChange: (next) => { stage = next; },
      onProgress: (done, total) => reportProgress(onProgress, done, total, stage),
    })
    .then((result) => {
      throwIfAborted(signal);
      return result;
    });
}

export async function exportScml(
  frames,
  {
    prefix = "framepacker",
    frameNaming = "",
    fps = 30,
    sourceTiming = true,
    pngBitDepth = "32",
    compressionLevel,
    looping = true,
    signal,
    onProgress,
  } = {},
) {
  throwIfAborted(signal);
  if (!globalThis.JSZip) throw new Error("JSZip 未加载");
  const durations = animationFrameDelays("scml", frames, { fps, sourceTiming });
  const exporter = createScmlExporter({
    getZip: () => globalThis.JSZip,
    resolveFrame: (frame) => canvasToPngBlobSync(frame.canvas),
    decodeImage: decodeBlobToImage,
    resizeFrame: async () => null,
    // PNG-8 时用 UPNG 量化成 256 色调色板，否则保持 RGBA PNG
    encodeTexture: async (canvas) => {
      if (String(pngBitDepth) === "8" && globalThis.UPNG) {
        const context = canvas.getContext("2d");
        const data = context.getImageData(0, 0, canvas.width, canvas.height);
        const bytes = globalThis.UPNG.encode([data.data.buffer], canvas.width, canvas.height, 256);
        return { blob: await compressPng(new Blob([bytes], { type: "image/png" }), compressionLevel, signal), cancelled: false };
      }
      return { blob: await compressPng(await canvasToBlob(canvas), compressionLevel, signal), cancelled: false };
    },
    renderFrameName: renderFrameFileNameTemplate,
    defaultFileName: () => prefix,
    download: (blob, fileName) => {
      throwIfAborted(signal);
      downloadBlob(blob, fileName);
    },
    formatFileSize,
    log: (...args) => console.debug("[scml]", ...args),
  });
  let stage = "processing";
  return await exporter
    .exportScml(
      frames,
      {
        fileName: prefix,
        fps,
        durations,
        // 编码参数由 exporter 从第二个参数（options）读取，不要移到第三个 callbacks 参数
        pngBitDepth: String(pngBitDepth) === "8" ? "8" : "32",
        looping: looping !== false,
        frameNamingTemplate: frameNaming.trim() || "{n:03}",
        isCancelled: () => signal?.aborted === true,
      },
      {
        onStageChange(next, total) {
          stage = next;
          reportProgress(onProgress, 0, total, stage);
        },
        onProgress: (done, total) => reportProgress(onProgress, done, total, stage),
      },
    )
    .then((result) => {
      throwIfAborted(signal);
      return result;
    });
}

/** 按格式标识分发，供 UI 直接调用 */
export async function runExport(format, frames, options = {}) {
  const result = await encodeExport(format, frames, options);
  throwIfAborted(options.signal);
  if (!result) throw new Error("导出未生成文件");
  reportProgress(options.onProgress, 1, 1, "done");
  return result;
}

async function encodeExport(format, frames, options) {
  throwIfAborted(options.signal);
  switch (format) {
    case "single-png":
      return await exportSinglePng(frames, options);
    case "zip":
      return await exportZip(frames, options);
    case "apng":
      return await exportApng(frames, options);
    case "gif":
      return await exportGif(frames, options);
    case "mp4":
      return await exportVideo(frames, { ...options, format: "mp4" });
    case "webm":
      return await exportVideo(frames, { ...options, format: "webm" });
    case "atlas":
      return await exportAtlas(frames, options);
    case "scml":
      return await exportScml(frames, options);
    case "svg": {
      const { pngMode, compressionLevel, signal } = options;
      const result = await buildSvgExport(frames, {
        ...options,
        mode: options.svgMode,
        loop: options.svgLoop,
        encodePng: async (canvas) => {
          const indexed = pngMode === "PNG-8" ? await quantizeCanvasToPng8(canvas, globalThis) : null;
          return compressPng(indexed ?? await canvasToBlob(canvas), compressionLevel, signal);
        },
      });
      throwIfAborted(signal);
      downloadBlob(result.blob, result.fileName);
      return result;
    }
    case "png":
      return await exportPngSequence(frames, options);
    default:
      throw new Error(`未知导出格式: ${format}`);
  }
}
