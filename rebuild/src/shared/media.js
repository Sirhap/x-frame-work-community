export const frameLimit = 500;
export const worksetByteLimit = 512 * 1024 * 1024;
const dimensionLimit = 4096;
const fileLimit = 256 * 1024 * 1024;

export function element(id) {
  return document.getElementById(id);
}

export function numberInRange(input, minimum, maximum) {
  return Math.max(minimum, Math.min(maximum, Number(input) || minimum));
}

/**
 * 计算围绕画布内指定鼠标锚点缩放后的平移偏移，保持缩放前后鼠标下的图像点位不漂移。
 * @param {{ width: number, height: number, anchorX?: number, anchorY?: number, offsetX?: number, offsetY?: number, fromZoom: number, toZoom: number }} params
 * @returns {{ offsetX: number, offsetY: number }}
 */
export function computeAnchorZoomOffset({
  width,
  height,
  anchorX = width / 2,
  anchorY = height / 2,
  offsetX = 0,
  offsetY = 0,
  fromZoom,
  toZoom,
}) {
  if (!Number.isFinite(fromZoom) || fromZoom <= 0 || !Number.isFinite(toZoom) || toZoom <= 0) {
    return { offsetX, offsetY };
  }
  const ratio = toZoom / fromZoom;
  const dx = anchorX - width / 2;
  const dy = anchorY - height / 2;
  return {
    offsetX: dx - (dx - offsetX) * ratio,
    offsetY: dy - (dy - offsetY) * ratio,
  };
}

export function canvasOf(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

export function imagePixels(canvas) {
  return canvas
    .getContext("2d", { willReadFrequently: true })
    .getImageData(0, 0, canvas.width, canvas.height);
}

export function paintThumbnail(canvas, image, size = 82) {
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d");
  const scale = Math.min(size / image.width, size / image.height);
  const width = Math.round(image.width * scale);
  const height = Math.round(image.height * scale);
  context.imageSmoothingEnabled = false;
  context.drawImage(image, Math.round((size - width) / 2), Math.round((size - height) / 2), width, height);
}

/**
 * Resizes a preview to its visible area and paints the source into an aspect-preserving rectangle.
 * @returns {{context:CanvasRenderingContext2D,x:number,y:number,w:number,h:number,width:number,height:number,fitScale:number}}
 */
export function paintPreview(
  canvas,
  source,
  { padding = 18, split, result, sourceSize = source, zoom = 1, offsetX = 0, offsetY = 0 } = {},
) {
  const clientW = canvas.clientWidth;
  const clientH = canvas.clientHeight;
  if (clientW <= 0 || clientH <= 0) {
    return { context: canvas.getContext("2d"), x: 0, y: 0, w: 0, h: 0, width: 0, height: 0, fitScale: 1 };
  }
  const width = Math.max(1, clientW);
  const height = Math.max(1, clientH);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const pixelWidth = Math.round(width * dpr);
  const pixelHeight = Math.round(height * dpr);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  const context = canvas.getContext("2d");
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, width, height);
  if (!source) return { context, x: 0, y: 0, w: 0, h: 0, width, height, fitScale: 1 };
  const fitScale = Math.max(
    0.01,
    Math.min((width - padding * 2) / sourceSize.width, (height - padding * 2) / sourceSize.height),
  );
  const w = Math.max(1, Math.round(sourceSize.width * fitScale * zoom));
  const h = Math.max(1, Math.round(sourceSize.height * fitScale * zoom));
  const x = Math.round((width - w) / 2 + offsetX);
  const y = Math.round((height - h) / 2 + offsetY);
  context.imageSmoothingEnabled = false;
  if (split === undefined) {
    context.drawImage(source, x, y, w, h);
  } else {
    const division = (split / 100) * width;
    context.save();
    context.beginPath();
    context.rect(0, 0, division, height);
    context.clip();
    context.drawImage(source, x, y, w, h);
    context.restore();
    context.save();
    context.beginPath();
    context.rect(division, 0, width - division, height);
    context.clip();
    context.drawImage(result || source, x, y, w, h);
    context.restore();
  }
  return { context, x, y, w, h, width, height, fitScale };
}

export function flippedCanvas(source) {
  const canvas = canvasOf(source.width, source.height);
  const context = canvas.getContext("2d");
  context.translate(source.width, 0);
  context.scale(-1, 1);
  context.drawImage(source, 0, 0);
  return canvas;
}

/** Counts each retained encoded resource once, even when copied frames share it. */
export function frameBytes(frames) {
  const blobs = new Set(frames.flatMap(({ source, result }) => [source?.blob, result?.blob]));
  return Array.from(blobs).reduce((sum, blob) => sum + (blob?.size ?? 0), 0);
}

export function validateFrameCapacity(existing, count, bytes = 0) {
  const remaining = frameLimit - existing.length;
  if (count > remaining) {
    throw new Error(
      `当前工作集还可追加 ${remaining} 帧，本次需要 ${count} 帧。请缩短选段、降低取帧 FPS 或减少图片数。`,
    );
  }
  if (frameBytes(existing) + bytes > worksetByteLimit) {
    throw new Error(
      "工作集的编码素材将超过 512 MiB。请减少本次素材，或为视频选择较小的输出尺寸。已有帧仍可继续使用。",
    );
  }
}

export function validateFileSize(file) {
  if (file.size > fileLimit) throw new Error(`${file.name} 超过 256 MB。`);
}

export function visualFileType(file) {
  if (file.type.startsWith("video/") || /\.(mp4|webm|mov|m4v|ogv)$/i.test(file.name)) return "video";
  if (["image/png", "image/jpeg", "image/webp"].includes(file.type)) return "image";
  if (!file.type && /\.(png|jpe?g|webp)$/i.test(file.name)) return "image";
  return "";
}

export async function decodeImage(file) {
  validateFileSize(file);
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    try {
      await image.decode();
    } catch {
      throw new Error(`无法读取图片：${file.name}`);
    }
    const { naturalWidth: width, naturalHeight: height } = image;
    if (!width || !height || width > dimensionLimit || height > dimensionLimit) {
      throw new Error(`${file.name} 的宽或高超过 ${dimensionLimit} 像素，或没有有效画面。`);
    }
    const canvas = canvasOf(width, height);
    canvas.getContext("2d", { willReadFrequently: true }).drawImage(image, 0, 0);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Waits for a local media event, cleaning up on decode failure, cancellation, or timeout. */
export function waitForMedia(video, name, signal, action) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    function cleanup() {
      clearTimeout(timeout);
      video.removeEventListener(name, onReady);
      video.removeEventListener("error", onError);
      signal.removeEventListener("abort", onAbort);
    }
    function onReady() {
      cleanup();
      resolve();
    }
    function onError() {
      cleanup();
      reject(new Error("浏览器无法解码该视频。请尝试 MP4 或 WebM。"));
    }
    function onAbort() {
      cleanup();
      reject(signal.reason);
    }
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error("等待视频画面超时。"));
    }, 10000);
    video.addEventListener(name, onReady);
    video.addEventListener("error", onError);
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      action();
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

export function nextPaint() {
  return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

function clampColorByte(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(255, Math.round(value)));
}

/**
 * 统一解析各种格式的颜色输入为 `[r, g, b, a]` (0..255) 四元组。
 * 支持 `#RGB`、`#RGBA`、`#RRGGBB`、`#RRGGBBAA`、`rgb(...)`、`rgba(...)`、`"transparent"`、数组/视图及 `{ r, g, b, a }` 对象。
 *
 * @param {string | number[] | Uint8ClampedArray | { r?: number, g?: number, b?: number, a?: number } | null | undefined} color 颜色值
 * @param {[number, number, number, number]} [fallback=[0, 0, 0, 255]] 回退色值
 * @returns {[number, number, number, number]} 归一化后的 RGBA 四元组
 */
export function parseColorToRgba(color, fallback = [0, 0, 0, 255]) {
  const fb = [
    clampColorByte(fallback?.[0] ?? 0),
    clampColorByte(fallback?.[1] ?? 0),
    clampColorByte(fallback?.[2] ?? 0),
    fallback?.[3] == null ? 255 : clampColorByte(fallback[3]),
  ];
  if (color === null || color === undefined) return fb;
  if (Array.isArray(color) || ArrayBuffer.isView(color)) {
    if (color.length < 3) return fb;
    const r = clampColorByte(Number(color[0]));
    const g = clampColorByte(Number(color[1]));
    const b = clampColorByte(Number(color[2]));
    const rawA = color.length >= 4 ? Number(color[3]) : 255;
    const a =
      rawA <= 1 && rawA >= 0 && color.length >= 4 && !Number.isInteger(rawA)
        ? clampColorByte(rawA * 255)
        : clampColorByte(rawA);
    return [r, g, b, a];
  }
  if (typeof color === "object") {
    return [
      color.r == null ? fb[0] : clampColorByte(Number(color.r)),
      color.g == null ? fb[1] : clampColorByte(Number(color.g)),
      color.b == null ? fb[2] : clampColorByte(Number(color.b)),
      color.a == null ? 255 : clampColorByte(Number(color.a)),
    ];
  }
  if (typeof color !== "string") return fb;

  const trimmed = color.trim().toLowerCase();
  if (!trimmed) return fb;
  if (trimmed === "transparent") return [0, 0, 0, 0];

  if (trimmed.startsWith("#")) {
    const hex = trimmed.slice(1);
    if (/^[0-9a-f]{3}$/.test(hex)) {
      return [
        parseInt(hex[0] + hex[0], 16),
        parseInt(hex[1] + hex[1], 16),
        parseInt(hex[2] + hex[2], 16),
        255,
      ];
    }
    if (/^[0-9a-f]{4}$/.test(hex)) {
      return [
        parseInt(hex[0] + hex[0], 16),
        parseInt(hex[1] + hex[1], 16),
        parseInt(hex[2] + hex[2], 16),
        parseInt(hex[3] + hex[3], 16),
      ];
    }
    if (/^[0-9a-f]{6}$/.test(hex)) {
      return [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
        255,
      ];
    }
    if (/^[0-9a-f]{8}$/.test(hex)) {
      return [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
        parseInt(hex.slice(6, 8), 16),
      ];
    }
    return fb;
  }

  const rgbMatch = trimmed.match(
    /^rgba?\(\s*([+-]?\d*\.?\d+%?)\s*(?:,\s*|\s+)([+-]?\d*\.?\d+%?)\s*(?:,\s*|\s+)([+-]?\d*\.?\d+%?)(?:\s*(?:,|\/)\s*([+-]?\d*\.?\d+%?))?\s*\)$/,
  );
  if (rgbMatch) {
    const parseChannel = (token) =>
      token.endsWith("%")
        ? clampColorByte((parseFloat(token) / 100) * 255)
        : clampColorByte(parseFloat(token));
    const r = parseChannel(rgbMatch[1]);
    const g = parseChannel(rgbMatch[2]);
    const b = parseChannel(rgbMatch[3]);
    let a = 255;
    if (rgbMatch[4] !== undefined) {
      const token = rgbMatch[4];
      if (token.endsWith("%")) {
        a = clampColorByte((parseFloat(token) / 100) * 255);
      } else {
        const parsedA = parseFloat(token);
        a = parsedA <= 1 ? clampColorByte(parsedA * 255) : clampColorByte(parsedA);
      }
    }
    return [r, g, b, a];
  }
  return fb;
}

/**
 * 解析颜色输入为规范 `{ r, g, b, a }` (0..255) 对象。
 *
 * @param {string | number[] | Uint8ClampedArray | { r?: number, g?: number, b?: number, a?: number } | null | undefined} input 颜色输入
 * @param {{ r: number, g: number, b: number, a?: number }} [fallback] 回退颜色对象
 * @returns {{ r: number, g: number, b: number, a: number }}
 */
export function parseRgbaColorObject(input, fallback = { r: 0, g: 0, b: 0, a: 255 }) {
  const [r, g, b, a] = parseColorToRgba(input, [
    fallback?.r ?? 0,
    fallback?.g ?? 0,
    fallback?.b ?? 0,
    fallback?.a == null ? 255 : fallback.a,
  ]);
  return { r, g, b, a };
}

/**
 * 解析颜色输入为 RGB 3 元组 `[r, g, b]`。
 *
 * @param {string | number[] | Uint8ClampedArray | { r?: number, g?: number, b?: number } | null | undefined} input 颜色输入
 * @param {[number, number, number]} [fallback=[0, 0, 0]] 回退色值
 * @returns {[number, number, number]}
 */
export function parseRgbColorTuple(input, fallback = [0, 0, 0]) {
  const [r, g, b] = parseColorToRgba(input, [
    fallback?.[0] ?? 0,
    fallback?.[1] ?? 0,
    fallback?.[2] ?? 0,
    255,
  ]);
  return [r, g, b];
}

/** 将 ImageData 按水平或垂直轴翻转，返回新的像素缓冲对象。 */
export function flipImageDataBuffer(imageData, flipX, flipY) {
  if (!flipX && !flipY) return imageData;
  const { width, height, data } = imageData;
  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < height; y++) {
    const sy = flipY ? height - 1 - y : y;
    for (let x = 0; x < width; x++) {
      const sx = flipX ? width - 1 - x : x;
      const si = (sy * width + sx) * 4;
      const di = (y * width + x) * 4;
      out[di] = data[si];
      out[di + 1] = data[si + 1];
      out[di + 2] = data[si + 2];
      out[di + 3] = data[si + 3];
    }
  }
  return typeof ImageData === "function" ? new ImageData(out, width, height) : { width, height, data: out };
}

/** 将图片 File 解码为独立 ImageData，并立即释放临时画布内存。 */
export async function decodeFileToImageData(file) {
  const c = await decodeImage(file);
  try {
    return imagePixels(c);
  } finally {
    c.width = c.height = 1;
  }
}
