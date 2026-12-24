import {
  applyBrightnessContrast,
  applyCurves,
  applyHueSaturation,
  applyLevels,
} from "../../../runtime/runtime/editor-tonal-adjustments.mjs";
import { applyMaskedSoften } from "../../../runtime/runtime/editor-pixel-replay.mjs";
import {
  sharpenImageData,
  softenEdgeImageData,
  softenImageData,
} from "../../../runtime/runtime/pixel-operations.mjs";

const percent = (key, label) => ({ key, label, min: -100, max: 100, step: 0.1, default: 0 });

/** The editor and the project serializer share adjustment names, limits and defaults. */
export const ADJUSTMENTS = [
  {
    id: "brightnessContrast",
    label: "亮度/对比度",
    params: [percent("brightness", "亮度"), percent("contrast", "对比度")],
  },
  {
    id: "hueSaturation",
    label: "色相/饱和度",
    params: [
      { key: "hue", label: "色相", min: 0, max: 360, step: 0.1, default: 0 },
      percent("saturation", "饱和度"),
      percent("lightness", "明度"),
    ],
  },
  {
    id: "levels",
    label: "色阶",
    params: [
      { key: "inBlack", label: "输入黑场", min: 0, max: 254, step: 1, default: 0 },
      { key: "inWhite", label: "输入白场", min: 1, max: 255, step: 1, default: 255 },
      { key: "gamma", label: "伽马", min: 0.1, max: 9.99, step: 0.01, default: 1 },
      { key: "outBlack", label: "输出黑场", min: 0, max: 254, step: 1, default: 0 },
      { key: "outWhite", label: "输出白场", min: 1, max: 255, step: 1, default: 255 },
    ],
  },
  { id: "curves", label: "曲线", params: [], graph: true },
  { id: "invert", label: "反相", params: [] },
  {
    id: "sharpen",
    label: "锐化",
    params: [
      { key: "amount", label: "强度", min: 0, max: 100, step: 0.1, default: 50 },
      { key: "radius", label: "半径", min: 1, max: 50, step: 1, default: 2 },
      { key: "threshold", label: "阈值", min: 0, max: 50, step: 1, default: 0 },
    ],
  },
  {
    id: "soften",
    label: "柔化",
    wholeLayer: true,
    modes: [
      { value: "edge", label: "边缘" },
      { value: "global", label: "全局" },
    ],
    params: [{ key: "radius", label: "柔化半径", min: 1, max: 50, step: 1, default: 2 }],
  },
];

const ADJUSTMENT_BY_ID = new Map(ADJUSTMENTS.map((definition) => [definition.id, definition]));

/** 按参数定义夹取数值，缺失或非数值时回退默认值。 */
function readParams(definition, params) {
  const values = {};
  for (const param of definition.params) {
    const number = Number(params?.[param.key]);
    values[param.key] = Number.isFinite(number)
      ? Math.min(param.max, Math.max(param.min, number))
      : param.default;
  }
  return values;
}

/**
 * Convert an editor adjustment into the operation used by project replay.
 * @param {string} id Adjustment identifier from ADJUSTMENTS.
 * @param {Record<string, number | string | Array<{x:number,y:number}>>} [params] Values to clamp against the editor controls.
 * @returns {object} A serializable operation without its frame, layer or sequence assignment.
 */
export function describeAdjustment(id, params = {}) {
  // The first standalone controls supplied a single amount or a signed hue rotation.
  if (id === "brightness" || id === "contrast")
    return describeAdjustment("brightnessContrast", { [id]: params?.amount });
  if (id === "saturation") return describeAdjustment("hueSaturation", { saturation: params?.amount });
  if (id === "hue") {
    const degrees = Number(params?.degrees);
    return {
      type: "hueSaturation",
      hue: Number.isFinite(degrees) ? Math.max(-180, Math.min(180, degrees)) : 0,
      saturation: 0,
      lightness: 0,
    };
  }
  const definition = ADJUSTMENT_BY_ID.get(id);
  if (!definition) throw new Error(`[adjustments] 未知调整: ${id}`);
  const values = readParams(definition, params);
  switch (id) {
    case "brightnessContrast":
    case "hueSaturation":
      return { type: id, ...values };
    case "levels":
      return {
        type: "levels",
        inBlack: Math.round(values.inBlack),
        inWhite: Math.round(values.inWhite),
        gamma: values.gamma,
        outBlack: Math.round(values.outBlack),
        outWhite: Math.round(values.outWhite),
      };
    case "curves": {
      const operation = { type: id };
      for (const key of ["rgb", "r", "g", "b", "a", "l"]) {
        if (params[key]) operation[key] = params[key].map(({ x, y }) => [x, y]);
      }
      return operation;
    }
    case "invert":
      return { type: "invert", channelMask: { rgb: true, alpha: false } };
    case "sharpen":
      return {
        type: "sharpen",
        amount: values.amount,
        radius: Math.round(values.radius),
        threshold: Math.round(values.threshold),
        preserveAlpha: true,
      };
    case "soften":
      return { type: params.mode === "edge" ? "edgeSoften" : "soften", radius: Math.round(values.radius) };
  }
  throw new Error(`[adjustments] 尚未接入工程记录: ${id}`);
}

/** 反相：只在可见像素上做 255 - c，alpha 保持不变。 */
function invertColors(imageData, mask) {
  const data = imageData.data;
  for (let offset = 0; offset < data.length; offset += 4) {
    if (data[offset + 3] === 0 || (mask && mask[offset / 4] !== 255)) continue;
    data[offset] = 255 - data[offset];
    data[offset + 1] = 255 - data[offset + 1];
    data[offset + 2] = 255 - data[offset + 2];
  }
}

/** 锐化/柔化会连带改动 alpha，这里把原 alpha 写回，保持透明度不变。 */
function restoreAlpha(data, alpha) {
  for (let offset = 3; offset < data.length; offset += 4) {
    data[offset] = alpha[offset];
  }
}

/**
 * 对 canvas 原地应用一项调整并返回该 canvas（尺寸不变）。
 * @param {HTMLCanvasElement|OffscreenCanvas} canvas 目标画布
 * @param {string} id ADJUSTMENTS 中的 id
 * @param {Record<string, number | string | Array<{x:number,y:number}>>} [params] 参数，越界自动夹取
 * @param {Uint8Array|null} [mask] 选中的像素值为 255
 */
export function applyAdjustment(canvas, id, params = {}, mask = null) {
  const operation = describeAdjustment(id, params);
  if (!canvas || !canvas.width || !canvas.height) return canvas;

  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("[adjustments] canvas 缺少 2D 上下文");

  const imageData = context.getImageData(0, 0, canvas.width, canvas.height);
  applyAdjustmentPixels(imageData, operation, mask);
  context.putImageData(imageData, 0, 0);
  return canvas;
}

/** Apply a normalized adjustment to the supplied image pixels, honoring the active layer mask. */
export function applyAdjustmentPixels(imageData, operation, mask = null) {
  switch (operation.type) {
    case "brightnessContrast":
      applyBrightnessContrast(imageData, operation.brightness, operation.contrast, mask);
      break;
    case "hueSaturation":
      applyHueSaturation(imageData, operation.hue, operation.saturation, operation.lightness, mask);
      break;
    case "levels": {
      const { inBlack, inWhite, gamma, outBlack, outWhite } = operation;
      applyLevels(imageData, inBlack, inWhite, gamma, outBlack, outWhite, mask);
      break;
    }
    case "curves": {
      const points = (pairs) => pairs?.map(([x, y]) => ({ x, y })) ?? null;
      applyCurves(
        imageData,
        points(operation.rgb),
        points(operation.r),
        points(operation.g),
        points(operation.b),
        points(operation.a),
        points(operation.l),
        mask,
      );
      break;
    }
    case "invert":
      invertColors(imageData, mask);
      break;
    case "sharpen": {
      const alpha = imageData.data.slice();
      sharpenImageData(imageData, operation.amount, operation.radius, operation.threshold, mask);
      restoreAlpha(imageData.data, alpha);
      break;
    }
    case "edgeSoften":
      softenEdgeImageData(imageData, operation.radius);
      break;
    case "soften": {
      // Earlier workspace records could explicitly preserve transparency and carry a mask.
      const alpha = operation.preserveAlpha ? imageData.data.slice() : null;
      applyMaskedSoften(imageData, operation.radius, mask, softenImageData);
      if (alpha) restoreAlpha(imageData.data, alpha);
      break;
    }
  }
}
