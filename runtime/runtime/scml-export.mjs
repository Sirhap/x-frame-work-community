import { releaseCanvas } from "./canvas-resize.mjs";
import { applyScmlTimings } from "./local-export-options.js";
import { alphaBounds, chooseScmlTileStrategy, digestPixels, renderScmlTiles } from "./scml-tiles.mjs";

const textureDirectory = "frames";

function makeCanvas(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function contextOf(canvas) {
  const context = canvas.getContext("2d");
  if (!context) throw new Error("[exportScml] 2d context unavailable");
  return context;
}

function imageDataOf(canvas) {
  return contextOf(canvas).getImageData(0, 0, canvas.width, canvas.height);
}

function cropCanvas(source, { x, y, w, h }) {
  if (x === 0 && y === 0 && w === source.width && h === source.height) return source;
  const canvas = makeCanvas(w, h);
  contextOf(canvas).drawImage(source, x, y, w, h, 0, 0, w, h);
  return canvas;
}

function normalizeCanvas(source, width, height) {
  if (source.width === width && source.height === height) return source;
  const canvas = makeCanvas(width, height);
  contextOf(canvas).drawImage(source, 0, 0);
  releaseCanvas(source);
  return canvas;
}

function pivotFor(anchor, width, height, rect) {
  const x = anchor === "top-left" || anchor === "bottom-left" ? 0 : width / 2;
  const y = anchor === "top-left" ? 0 : anchor === "center" ? height / 2 : height;
  return { pivotX: (x - rect.x) / rect.w, pivotY: 1 - (y - rect.y) / rect.h };
}

function makeTextureRegistry(zip) {
  const files = [];
  const names = new Set();
  const indexByDigest = new Map();
  let png8Downgraded = false;
  let compressionFailed = false;

  return {
    files,
    getIndex: (digest) => indexByDigest.get(digest),
    add(digest, name, rect, encoded) {
      const dot = name.lastIndexOf(".");
      const stem = dot > 0 ? name.slice(0, dot) : name;
      const extension = dot > 0 ? name.slice(dot) : "";
      let uniqueName = name;
      for (let suffix = 2; names.has(uniqueName); suffix++) {
        uniqueName = `${stem}_${suffix}${extension}`;
      }
      names.add(uniqueName);

      const path = `${textureDirectory}/${uniqueName}`;
      const index = files.length;
      zip.file(path, encoded.blob);
      files.push({ name: path, width: rect.w, height: rect.h });
      if (digest != null) indexByDigest.set(digest, index);
      png8Downgraded ||= Boolean(encoded.png8Downgraded);
      compressionFailed ||= Boolean(encoded.compressionFailed);
      return index;
    },
    results: () => ({ png8Downgraded, compressionFailed }),
  };
}

async function renderWholeFrames(job, registry, options) {
  const keys = [];
  const frameReferences = [];
  for (let frameIndex = 0; frameIndex < job.frameCount; frameIndex++) {
    if (job.isCancelled()) return null;
    const canvas = await job.decodeFrame(frameIndex);
    if (!canvas) continue;
    const { width, height } = canvas;
    let texture = canvas;
    try {
      const rect = alphaBounds(imageDataOf(canvas)) || { x: 0, y: 0, w: width, h: height };
      texture = cropCanvas(canvas, rect);
      if (texture !== canvas) releaseCanvas(canvas);

      // A texture can be reused at a different position. Keep the pivot on each animation key.
      let digest;
      try {
        digest = digestPixels(imageDataOf(texture), { x: 0, y: 0, w: rect.w, h: rect.h });
      } catch {
        digest = null;
      }
      let file = registry.getIndex(digest);
      if (file == null) {
        const encoded = await job.encodeTexture(texture, options.zopfliLevel);
        if (encoded.cancelled || !encoded.blob) return null;
        file = registry.add(digest, job.frameName(frameIndex) + ".png", rect, encoded);
      }
      frameReferences.push([{ timeline: 0, key: keys.length, zIndex: 0 }]);
      keys.push({ frameIndex: keys.length, file, ...job.pivotFor(width, height, rect) });
    } finally {
      releaseCanvas(texture);
    }
    await job.progress(frameIndex);
  }
  return keys.length ? { timelines: [{ name: "sprite", keys }], frameReferences } : null;
}

function frameInterval(fps) {
  const value = Number(fps);
  const normalized = Number.isFinite(value) ? Math.min(60, Math.max(1, Math.round(value))) : 12;
  return Math.max(1, Math.round(1000 / normalized));
}

function animationPlan(registry, result, options) {
  const interval = frameInterval(options.fps);
  const plan = {
    files: registry.files,
    looping: options.looping !== false,
    lengthMs: result.frameReferences.length * interval,
    frames: result.frameReferences.map((layers, index) => ({ layers, timeMs: index * interval })),
    timelines: result.timelines.map(({ name, keys }) => ({
      name,
      keys: keys.map(({ frameIndex, ...key }) => ({ ...key, timeMs: frameIndex * interval })),
    })),
  };
  return applyScmlTimings(plan, options.durations, interval);
}

const xmlSubstitutions = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };
const escapeXml = (value) => String(value).replace(/[&<>"']/g, (character) => xmlSubstitutions[character]);
const formatTime = (time) => Math.max(0, Math.round(time));
function formatPivot(value) {
  const decimal = Number.isFinite(value) ? value.toFixed(6) : "0";
  const formatted = decimal.includes(".") ? decimal.replace(/0+$/, "").replace(/\.$/, "") : decimal;
  return formatted === "-0" ? "0" : formatted;
}

function serializeScml(plan) {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<spriter_data scml_version="1.0" generator="FramePacker" generator_version="b4">',
    `\t<folder id="0" name="${textureDirectory}">`,
  ];
  plan.files.forEach(({ name, width, height }, id) => {
    lines.push(
      `\t\t<file id="${id}" name="${escapeXml(name)}" width="${width}" height="${height}" pivot_x="0" pivot_y="1"/>`,
    );
  });
  lines.push(
    "\t</folder>",
    '\t<entity id="0" name="entity">',
    `\t\t<animation id="0" name="animation" length="${Math.max(1, formatTime(plan.lengthMs))}" looping="${plan.looping}">`,
    "\t\t\t<mainline>",
  );
  plan.frames.forEach(({ timeMs, layers }, id) => {
    lines.push(`\t\t\t\t<key id="${id}" time="${formatTime(timeMs)}">`);
    layers.forEach(({ timeline, key, zIndex }, refId) => {
      lines.push(
        `\t\t\t\t\t<object_ref id="${refId}" timeline="${timeline}" key="${key}" z_index="${zIndex}"/>`,
      );
    });
    lines.push("\t\t\t\t</key>");
  });
  lines.push("\t\t\t</mainline>");
  plan.timelines.forEach(({ name, keys }, id) => {
    lines.push(`\t\t\t<timeline id="${id}" name="${escapeXml(name)}" type="sprite">`);
    keys.forEach(({ timeMs, file, pivotX, pivotY }, keyId) => {
      lines.push(`\t\t\t\t<key id="${keyId}" time="${formatTime(timeMs)}" spin="0" curve_type="0">`);
      lines.push(
        `\t\t\t\t\t<object folder="0" file="${file}" x="0" y="0" angle="0" scale_x="1" scale_y="1" pivot_x="${formatPivot(pivotX)}" pivot_y="${formatPivot(pivotY)}" a="1"/>`,
      );
      lines.push("\t\t\t\t</key>");
    });
    lines.push("\t\t\t</timeline>");
  });
  lines.push("\t\t</animation>", "\t</entity>", "</spriter_data>", "");
  return lines.join("\n");
}

/**
 * Create the Spriter archive exporter. The workspace supplies the current frame resolver,
 * image decoder, PNG encoder, ZIP class, file naming and download behavior.
 */
export function createScmlExporter({
  getZip,
  resolveFrame,
  decodeImage,
  resizeFrame,
  encodeTexture,
  renderFrameName,
  defaultFileName,
  download,
  formatFileSize,
  log,
}) {
  let activeController;

  async function exportScml(frames, options, callbacks) {
    const Zip = getZip();
    if (!Zip) return null;
    options ??= {};
    callbacks ??= {};
    const list = Array.isArray(frames) ? frames : [];
    const controller = new AbortController();
    activeController = controller;
    const isCancelled = () =>
      controller.signal.aborted || (typeof options.isCancelled === "function" && options.isCancelled());
    const zip = new Zip();
    const registry = makeTextureRegistry(zip);
    const frameCount = list.length;
    const pngBitDepth = options.pngBitDepth === "8" ? "8" : "32";
    const delay = () => new Promise((resolve) => setTimeout(resolve, 0));
    const job = {
      frameCount,
      isCancelled,
      delay,
      imageDataOf,
      cropCanvas,
      normalizeFrame(canvas, width, height, index) {
        if (canvas.width !== width || canvas.height !== height) {
          log("[exportScml] frame size differs from the reference — normalized", {
            index,
            expected: `${width}x${height}`,
            actual: `${canvas.width}x${canvas.height}`,
          });
        }
        return normalizeCanvas(canvas, width, height);
      },
      pivotFor: (width, height, rect) => pivotFor(options.anchor, width, height, rect),
      frameName: (index) =>
        renderFrameName(options.frameNamingTemplate || "{n:03}", { index, total: frameCount }),
      async decodeFrame(index) {
        const blob = resolveFrame(list[index], { preferEdited: !options.exportOptions?.forceOriginalFrames });
        if (!blob) {
          callbacks.onProgress?.(index + 1, frameCount);
          return null;
        }
        const resolution = options.resolutionOptions;
        if (resolution?.width && resolution.height) {
          const canvas = await resizeFrame(
            blob,
            resolution.width,
            resolution.height,
            resolution.algorithm || "pixel",
            {
              mode: resolution.mode,
              scaleX: resolution.scaleX,
              scaleY: resolution.scaleY,
              fill: resolution.fill,
              offset: resolution.offset,
              flipX: resolution.flipX,
              flipY: resolution.flipY,
            },
          );
          if (!canvas) throw new Error("[exportScml] resize returned null");
          return canvas;
        }
        const image = await decodeImage(blob);
        const canvas = makeCanvas(image.naturalWidth, image.naturalHeight);
        contextOf(canvas).drawImage(image, 0, 0);
        return canvas;
      },
      encodeTexture: (canvas, zopfliLevel) =>
        encodeTexture(canvas, { pngBitDepth, zopfliLevel, isCancelled }),
      async progress(index) {
        callbacks.onProgress?.(index + 1, frameCount);
        await delay();
      },
    };

    try {
      callbacks.onStageChange?.("processing", frameCount);
      let strategy = null;
      if (options.incremental) {
        callbacks.onStageChange?.("analyzing", frameCount);
        strategy = await chooseScmlTileStrategy(job);
        if (!strategy || isCancelled()) return null;
        callbacks.onStageChange?.("processing", frameCount);
      }
      const result =
        strategy?.kind === "tile"
          ? await renderScmlTiles(job, registry, strategy.grid, options.zopfliLevel)
          : await renderWholeFrames(job, registry, options);
      if (!result) return null;

      const baseName = options.fileName || defaultFileName();
      zip.file(`${baseName}.scml`, serializeScml(animationPlan(registry, result, options)));
      callbacks.onStageChange?.("zipping", 100);
      if (isCancelled()) return null;
      const blob = await zip.generateAsync({ type: "blob" }, ({ percent }) =>
        callbacks.onProgress?.(percent, 100),
      );
      const fileName = `${baseName}.zip`;
      download(blob, fileName);
      const { png8Downgraded, compressionFailed } = registry.results();
      return {
        fileName,
        fileSize: formatFileSize(blob.size),
        downgraded: png8Downgraded,
        compressionFailed,
        lowReuse: Number.isFinite(result.reuseRatio) && result.reuseRatio < 0.3,
        strategy,
      };
    } finally {
      if (activeController === controller) activeController = null;
    }
  }

  return { exportScml, abortScml: () => activeController?.abort() };
}
