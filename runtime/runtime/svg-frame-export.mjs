import { traceVectorFrames, vectorSettings } from "./svg-trace.mjs";
import { renderFrameFileNameTemplate } from "../assets/local-frame-name-template.js";

const MAX_ATLAS_SIDE = 8192;
const MAX_ATLAS_PIXELS = 32 * 1024 * 1024;
const MAX_VECTOR_PIXELS = 32 * 1024 * 1024;
const MAX_VECTOR_REGIONS = 300_000;
const MAX_FRAMES = 1000;
const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

function xmlText(value) {
  return String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/gu, "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function picture(width, height, name, contents, crisp = false) {
  return '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height
    + '" viewBox="0 0 ' + width + ' ' + height + '"' + (crisp ? ' shape-rendering="crispEdges"' : '') + '>\n'
    + '<title>' + xmlText(name) + '</title>\n' + contents + '\n</svg>\n';
}

function frameName(template, index, total) {
  const name = renderFrameFileNameTemplate(template || "{n:03}", { index, total })
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/^\.+|[. ]+$/g, "").trim();
  return name || String(index + 1).padStart(3, "0");
}

function colorAt(data, index) {
  const a = data[index + 3];
  return a ? ((data[index] << 24) | (data[index + 1] << 16) | (data[index + 2] << 8) | a) >>> 0 : 0;
}

/** Vectorize equal RGBA runs into vertically merged rectangles without changing the pixel colors. */
async function vectorPaths(canvas, budget, signal) {
  const { width, height } = canvas;
  const rgba = canvas.getContext("2d").getImageData(0, 0, width, height).data;
  let active = new Map();
  const byPaint = new Map();

  function close({ color, x0, x1, y0, y1 }) {
    if (++budget.regions > MAX_VECTOR_REGIONS) throw new Error("SVG 矢量区域过多，请缩小分辨率或改用位图动画");
    if (!byPaint.has(color)) byPaint.set(color, []);
    const dx = x1 - x0;
    byPaint.get(color).push(`M${x0} ${y0}h${dx}v${y1 - y0}h-${dx}z`);
  }

  for (let y = 0; y < height; y++) {
    if (y % 32 === 0) {
      await nextTask();
      signal?.throwIfAborted();
    }
    const row = new Map();
    const start = 4 * width * y;
    for (let x0 = 0; x0 < width;) {
      const color = colorAt(rgba, start + 4 * x0);
      let x1 = x0 + 1;
      while (x1 < width && color === colorAt(rgba, start + 4 * x1)) x1++;
      if (color) {
        const key = x0 + ":" + x1 + ":" + color;
        const region = active.get(key) || { color, x0, x1, y0: y, y1: y };
        region.y1 = y + 1;
        row.set(key, region);
        active.delete(key);
      }
      x0 = x1;
    }
    for (const r of active.values()) close(r);
    active = row;
  }
  for (const r of active.values()) close(r);
  return Array.from(byPaint, ([color, commands]) => {
    const fill = (color >>> 8).toString(16).padStart(6, "0");
    const alpha = color & 255;
    const opacity = alpha < 255 ? ` fill-opacity="${(alpha / 255).toFixed(6)}"` : "";
    return `<path fill="#${fill}"${opacity} d="${commands.join("")}"/>`;
  }).join("\n");
}

function timing(parts, fps, loop) {
  const duration = (parts / fps).toFixed(6) + "s";
  const key = (index) => (index / parts).toFixed(7).replace(/0+$/, "").replace(/\.$/, "");
  const attrs = `calcMode="discrete" dur="${duration}" repeatCount="${loop ? "indefinite" : "1"}" fill="freeze"`;
  return { attrs, key };
}

function visibilityAnimation(i, total, attrs, key) {
  if (total === 1) return "";
  if (i === 0) return `<animate attributeName="visibility" ${attrs} values="visible;hidden;hidden" keyTimes="0;${key(1)};1"/>`;
  if (i === total - 1) return `<animate attributeName="visibility" ${attrs} values="hidden;visible;visible" keyTimes="0;${key(i)};1"/>`;
  return `<animate attributeName="visibility" ${attrs} values="hidden;visible;hidden;hidden" keyTimes="0;${key(i)};${key(i + 1)};1"/>`;
}

function chooseAtlas(width, height, count) {
  const maxCols = Math.min(count, Math.floor(MAX_ATLAS_SIDE / width));
  let best = null;
  for (let columns = 1; columns <= maxCols; columns++) {
    const rows = Math.ceil(count / columns);
    const w = columns * width;
    const h = rows * height;
    if (h > MAX_ATLAS_SIDE || w * h > MAX_ATLAS_PIXELS) continue;
    const score = Math.max(w, h) * Math.max(w, h) + w * h;
    if (!best || score < best.score) best = { columns, width: w, height: h, score };
  }
  if (!best) throw new Error("SVG 位图图集过大，请缩小分辨率或减少帧数");
  return best;
}

function asDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function bitmapAnimation(frames, size, { prefix, fps, loop, signal, onProgress, encodePng }) {
  const { width, height } = size;
  const count = frames.length;
  const atlas = chooseAtlas(width, height, count);
  const canvas = document.createElement("canvas");
  canvas.width = atlas.width;
  canvas.height = atlas.height;
  const ctx = canvas.getContext("2d");
  const offsets = [];
  for (const [i, frame] of frames.entries()) {
    if (i % 4 === 0) await nextTask();
    signal?.throwIfAborted();
    const x = (i % atlas.columns) * width;
    const y = Math.floor(i / atlas.columns) * height;
    ctx.drawImage(frame.canvas, x, y);
    offsets.push(`${-x} ${-y}`);
    onProgress?.(i + 1, count + 1, "composing");
  }
  onProgress?.(0, 1, "encoding");
  const png = await encodePng(canvas);
  signal?.throwIfAborted();
  const imageUrl = await asDataUrl(png);
  canvas.width = 0;
  signal?.throwIfAborted();
  const { attrs, key } = timing(count, fps, loop);
  const move = count === 1 ? ""
    : `<animateTransform attributeName="transform" type="translate" ${attrs} values="${[...offsets, offsets.at(-1)].join(";")}" keyTimes="${[...offsets.map((_, index) => key(index)), "1"].join(";")}"/>`;
  const content = `<defs><clipPath id="frame"><rect width="${width}" height="${height}"/></clipPath></defs>
<g clip-path="url(#frame)"><g>${move}<image width="${atlas.width}" height="${atlas.height}" href="${imageUrl}"/></g></g>`;
  onProgress?.(1, 1, "encoding");
  return picture(width, height, prefix, content);
}

/** Produce one SVG animation, or a ZIP with a vector SVG for each selected frame. */
export async function buildSvgExport(frames, {
  prefix = "framepacker", mode = "bitmap", fps = 12, loop = true, frameNaming, svgVector,
  signal, onProgress, encodePng, JSZip = globalThis.JSZip,
} = {}) {
  signal?.throwIfAborted();
  if (!frames.length || frames.length > MAX_FRAMES) throw new Error("SVG 导出需要 1 至 1000 帧");
  let width = 0;
  let height = 0;
  let pixels = 0;
  for (const { canvas } of frames) {
    if (!canvas.width || !canvas.height) throw new Error("无法导出空画布");
    width = Math.max(width, canvas.width);
    height = Math.max(height, canvas.height);
    pixels += canvas.width * canvas.height;
  }
  fps = Math.max(1, Math.min(60, Number(fps) || 12));
  if (mode === "bitmap") {
    const svg = await bitmapAnimation(frames, { width, height }, { prefix, fps, loop, signal, onProgress, encodePng });
    return { blob: new Blob([svg], { type: "image/svg+xml" }), fileName: prefix + ".svg" };
  }
  if (pixels > MAX_VECTOR_PIXELS) throw new Error("SVG 矢量像素过多，请缩小分辨率或减少帧数");
  const budget = { regions: 0 };
  const options = vectorSettings(svgVector, frames.length);
  const pixel = options.preset === "pixel";
  if (mode !== "vector") options.smooth = false;
  const traced = pixel ? null : traceVectorFrames(frames, options, signal);
  const groups = [];
  const seen = new Set();
  const { attrs, key } = timing(frames.length, fps, loop);
  if (mode === "still" && !JSZip) throw new Error("JSZip 未加载");
  const zip = mode === "still" ? new JSZip() : null;
  for (const [index, { canvas }] of frames.entries()) {
    signal?.throwIfAborted();
    const paths = pixel ? await vectorPaths(canvas, budget, signal) : (await traced.next()).value;
    if (zip) {
      const base = frameName(frameNaming, index, frames.length);
      let name = base;
      for (let suffix = 2; seen.has(name.toLowerCase()); suffix++) name = base + "-" + suffix;
      seen.add(name.toLowerCase());
      zip.file(name + ".svg", picture(canvas.width, canvas.height, name, paths, pixel));
    } else {
      const motion = visibilityAnimation(index, frames.length, attrs, key);
      groups.push(`<g visibility="${index === 0 ? "visible" : "hidden"}">${motion}\n${paths}\n</g>`);
    }
    onProgress?.(index + 1, frames.length, "encoding");
  }
  signal?.throwIfAborted();
  if (zip) {
    onProgress?.(0, 100, "zipping");
    const blob = await zip.generateAsync({ type: "blob", compression: "DEFLATE" }, ({ percent }) => {
      if (!signal?.aborted) onProgress?.(percent, 100, "zipping");
    });
    signal?.throwIfAborted();
    return { blob, fileName: prefix + ".zip" };
  }
  const svg = picture(width, height, prefix, groups.join("\n"), pixel);
  return { blob: new Blob([svg], { type: "image/svg+xml" }), fileName: prefix + ".svg" };
}
