// ---------------------------------------------------------------- 常量表

export const SHADOW_MODE = Object.freeze({
  AFFINE: 0x1,
  PROJECTIVE: 0x2,
  OBJECTS: 0x3,
  GROUND_LINE: 0x4,
});

export const GROUND_MODE = Object.freeze({ AUTO: 'auto', MANUAL: 'manual' });

export const LIGHT_DEFAULTS = Object.freeze({
  lightEnabled: true,
  intensity: 0x32,
  exposure: 0x0,
  height: 0x37,
  ambient: 0x48,
  relief: 0x37,
  lightColor: Object.freeze([0xff, 0xf3, 0xd6]),
  nx: 0.28,
  ny: 0.22,
  shadowEnabled: true,
  shadowType: 'silhouette',
  groundMode: GROUND_MODE.AUTO,
  groundLine: 0x32,
  shadowDistance: 0x18,
  shadowBlur: 0xc,
  shadowOpacity: 0x2d,
  shadowAlphaCut: 0xc8,
  shadowMinObjectPx: 0x400,
  shadowColor: Object.freeze([0x0, 0x0, 0x0]),
  shadowFlatten: 0x4e,
});

export const PARAM_BOUNDS = Object.freeze({
  intensity: Object.freeze([0x0, 0x64]),
  exposure: Object.freeze([-0x64, 0x64]),
  height: Object.freeze([0x0, 0x64]),
  ambient: Object.freeze([0x0, 0x64]),
  relief: Object.freeze([0x0, 0x64]),
  shadowDistance: Object.freeze([0x0, 0x12c]),
  shadowBlur: Object.freeze([0x0, 0x64]),
  shadowOpacity: Object.freeze([0x0, 0x64]),
  shadowFlatten: Object.freeze([0x0, 0x64]),
  shadowAlphaCut: Object.freeze([0x0, 0xff]),
  shadowMinObjectPx: Object.freeze([0x0, 0xffff]),
  groundLine: Object.freeze([0x0, 0x64]),
});

export const NY_BOUNDS = Object.freeze([-0x1, 0x2]);
export const LIGHT_VERSION = Object.freeze({ LEGACY: 0x1, PS: 0x2 });

// ---------------------------------------------------------------- 基础工具

/** groundMode 归一化：只有 "manual" 通过，其余一律 "auto" */
export function normalizeGroundMode(value) {
  return value === GROUND_MODE.MANUAL ? GROUND_MODE.MANUAL : GROUND_MODE.AUTO;
}

/** clamp 到 [min, max] */
export function clampMinMax(value, min, max) {
  return value > min ? (value > max ? max : value) : min;
}

/** 非有限数回退到 fallback */
export function finiteOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** 阴影形状归一化：只认 ellipse / ground，其余 silhouette */
export function normalizeShadowShape(value) {
  return 'ellipse' === value || 'ground' === value ? value : 'silhouette';
}

/** RGB 数组归一化：长度 < 3 用 fallback，逐通道 finiteOr + clamp(0..255) */
export function normalizeRgb(value, fallback) {
  const src = Array.isArray(value) && value.length >= 0x3 ? value : fallback;
  const r = finiteOr(src[0x0], 0x0);
  const g = finiteOr(src[0x1], 0x0);
  const b = finiteOr(src[0x2], 0x0);
  return [clamp(r, 0x0, 0xff), clamp(g, 0x0, 0xff), clamp(b, 0x0, 0xff)];
}

/** clamp—— 注意参数顺序是 (value, min, max)，且 min 作为下界直接返回 */
export function clamp(value, min, max) {
  return value > min ? (value > max ? max : value) : min;
}

/** 0..255 量化：<=0 → 0；>=255 → 255；否则 round */
export function quantize255(value) {
  return value > 0x0 ? (value >= 0xff ? 0xff : Math.round(value)) : 0x0;
}

/** 3 维向量归一化，写入 out 并返回它 */
export function normalizeVec3(x, y, z, fallbackX, fallbackY, fallbackZ, out) {
  const len = Math.sqrt(x * x + y * y + z * z);
  if (len < 0.000001) {
    out[0x0] = fallbackX;
    out[0x1] = fallbackY;
    out[0x2] = fallbackZ;
    return out;
  }
  const inv = 0x1 / len;
  out[0x0] = x * inv;
  out[0x1] = y * inv;
  out[0x2] = z * inv;
  return out;
}

/** mask 长度校验：不匹配时经 log 桩记录并返回 null */
export function validateMask(mask, width, height, log) {
  if (null == mask) return null;
  if (typeof mask.length !== 'number' || mask.length !== width * height) {
    log('[lighting] mask.length mismatch: got', null != mask ? mask.length : 'null', 'expected', width * height);
    return null;
  }
  return mask;
}

/** ImageData 尺寸校验，抛 RangeError（文案逐字保留） */
export function validateImageData(imageData, width, height) {
  if (!Number.isInteger(width) || width <= 0x0 || !Number.isInteger(height) || height <= 0x0)
    throw new RangeError(
      '[lighting] W/H must be positive integers, got: ' + String(width) + 'x' + String(height),
    );
  const data = null != imageData ? imageData.data : null;
  if (null == data || data.length !== width * height * 0x4)
    throw new RangeError(
      '[lighting] imageData length mismatch: got ' +
        String(null != data ? data.length : 'null') +
        ', expected ' +
        String(width * height * 0x4),
    );
  return data;
}

/** 把生成器跑到底，返回最后的 value */
export function drainGenerator(gen) {
  let step = gen.next();
  for (; !step.done; ) step = gen.next();
  return step.value;
}

// ---------------------------------------------------------------- 阴影几何

/**
 * 地面/椭圆阴影几何。
 *
 * @param {object} bbox   { minX,maxX,minY,maxY, solidMinX?,solidMaxX?,solidMinY?,solidMaxY? }
 * @param {number} width  画布宽
 * @param {number} height 画布高
 * @param {object|null} opts { flatten?, height?, nx?, ny? }
 * @returns {object|null} { base, subjectH, cx, lx, ly, lz, mu, tMax }
 */
export function shadowGeometry(bbox, width, height, opts) {
  if (!(null != bbox && width > 0x0 && height > 0x0)) return null;
  if (bbox.maxX < 0x0) return null;
  const base = bbox.solidMaxY >= 0x0 ? bbox.solidMaxY : bbox.maxY;
  const subjectH =
    base - (bbox.solidMinY >= 0x0 && bbox.solidMinY < height ? bbox.solidMinY : bbox.minY) + 0x1;
  if (!(subjectH > 0x0)) return null;
  const cx =
      bbox.solidMaxX >= 0x0
        ? (bbox.solidMinX + bbox.solidMaxX) / 0x2
        : (bbox.minX + bbox.maxX) / 0x2,
    diag = Math.sqrt(width * width + height * height),
    mu =
      0.1 +
      0.9 * (0x1 - clampMinMax(finiteOr(null != opts ? opts.flatten : void 0x0, 0x0), 0x0, 0x64) / 0x64),
    ly = Math.max(
      diag *
        ((heightParam) => {
          const q = clampMinMax(finiteOr(heightParam, 0x0), 0x0, 0x64) / 0x64;
          return 0.32 * Math.pow(0x5, q);
        })(null != opts ? opts.height : void 0x0),
      1.15 * subjectH,
    ),
    lx = finiteOr(null != opts ? opts.nx : void 0x0, 0x0) * width - cx,
    minLz = 0.02 * subjectH,
    lyRaw = base - finiteOr(null != opts ? opts.ny : void 0x0, 0x0) * height;
  return {
    base,
    subjectH,
    cx,
    lx,
    ly,
    lz: Math.abs(lyRaw) >= minLz ? lyRaw : lyRaw < 0x0 ? -minLz : minLz,
    mu,
    tMax: ly / (ly - subjectH),
  };
}

// ---------------------------------------------------------------- 参数量化

/** 参数量化：非有限数取默认 → clamp 到 [min,max] → round */
export function quantizeParam(value, bounds, fallback) {
  const lo = bounds[0x0];
  const hi = bounds[0x1];
  const finite = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  const clamped = finite < lo ? lo : finite > hi ? hi : finite;
  return Math.round(clamped);
}

/** ny clamp 到 [-1, 2]，不 round */
export function clampNy(value, fallback) {
  const finite = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  const lo = NY_BOUNDS[0x0];
  const hi = NY_BOUNDS[0x1];
  return finite < lo ? lo : finite > hi ? hi : finite;
}

/** RGB 数组归一化：逐通道 finite ? round : 0，再 clamp 0..255 */
export function normalizeRgbRounded(value, fallback) {
  const src = Array.isArray(value) && value.length >= 0x3 ? value : fallback;
  const out = [0x0, 0x0, 0x0];
  for (let i = 0x0; i < 0x3; i++) {
    const n =
      typeof src[i] === 'number' && Number.isFinite(src[i]) ? Math.round(src[i]) : 0x0;
    out[i] = n < 0x0 ? 0x0 : n > 0xff ? 0xff : n;
  }
  return out;
}

// ---------------------------------------------------------------- 参数组装

/** 组装阴影参数 */
export function buildShadowParams(cfg, shape, blurValue, diag, pixelCount, nx, ny) {
  const def = LIGHT_DEFAULTS;
  const params = {
    shape,
    nx,
    ny,
    height: 0x0,
    nd: 0x0,
    nb: blurValue / diag,
    opacity: quantizeParam(cfg.lgShadowOpacity, PARAM_BOUNDS.shadowOpacity, def.shadowOpacity),
    alphaCut: quantizeParam(cfg.lgShadowAlphaCut, PARAM_BOUNDS.shadowAlphaCut, def.shadowAlphaCut),
    minObjectRatio: 0x0,
    color: normalizeRgbRounded(cfg.lgShadowColor, def.shadowColor),
    flatten:
      'ellipse' === shape || 'ground' === shape
        ? quantizeParam(cfg.lgShadowFlatten, PARAM_BOUNDS.shadowFlatten, def.shadowFlatten)
        : 0x0,
  };
  if ('ground' === shape || 'ellipse' === shape) {
    params.version = SHADOW_MODE.GROUND_LINE;
    params.height = quantizeParam(cfg.lgHeight, PARAM_BOUNDS.height, def.height);
    const minObj = quantizeParam(
      cfg.lgShadowMinObjectPx,
      PARAM_BOUNDS.shadowMinObjectPx,
      def.shadowMinObjectPx,
    );
    params.minObjectRatio = pixelCount > 0x0 ? Math.min(0x1, minObj / pixelCount) : 0x0;
    params.groundMode = normalizeGroundMode(cfg.lgGroundMode);
    if (params.groundMode === GROUND_MODE.MANUAL) {
      // 原内联函数：groundLine 按 10^1 量化到 [min,max]
      const groundLine = ((value, bounds, fallback, digits) => {
        const lo = bounds[0x0];
        const hi = bounds[0x1];
        const finite = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
        const clamped = finite < lo ? lo : finite > hi ? hi : finite;
        const scale = Math.pow(0xa, digits);
        return Math.round(clamped * scale) / scale;
      })(cfg.lgGroundLine, PARAM_BOUNDS.groundLine, def.groundLine, 0x1);
      params.groundNy = Math.round((groundLine / 0x64) * 0x2710) / 0x2710;
    }
  }
  if ('ground' !== shape)
    params.nd =
      quantizeParam(cfg.lgShadowDistance, PARAM_BOUNDS.shadowDistance, def.shadowDistance) / diag;
  return params;
}

/** 顶层入口：组装完整光照计划 */
export function buildLightingPlan(cfg) {
  if (null == cfg) return null;
  const width = 0x0 | cfg.canvasW;
  const height = 0x0 | cfg.canvasH;
  if (width <= 0x0 || height <= 0x0) return null;
  const diag = Math.sqrt(width * width + height * height);
  if (!(diag > 0x0)) return null;
  const def = LIGHT_DEFAULTS;
  const nx = clampNy(cfg.lgNx, def.nx);
  const ny = clampNy(cfg.lgNy, def.ny);
  const shape = normalizeShadowShape(cfg.lgShadowType);
  const blur = quantizeParam(cfg.lgShadowBlur, PARAM_BOUNDS.shadowBlur, def.shadowBlur);
  return {
    lightOn: false !== cfg.lgLightEnabled,
    shadowOn: false !== cfg.lgShadowEnabled,
    lighting: {
      version: LIGHT_VERSION.PS,
      lights: [
        {
          nx,
          ny,
          height: quantizeParam(cfg.lgHeight, PARAM_BOUNDS.height, def.height),
          intensity: quantizeParam(cfg.lgIntensity, PARAM_BOUNDS.intensity, def.intensity),
          radius: 0.75,
          color: normalizeRgbRounded(cfg.lgLightColor, def.lightColor),
        },
      ],
      ambient: quantizeParam(cfg.lgAmbient, PARAM_BOUNDS.ambient, def.ambient),
      exposure: quantizeParam(cfg.lgExposure, PARAM_BOUNDS.exposure, def.exposure),
      relief: quantizeParam(cfg.lgRelief, PARAM_BOUNDS.relief, def.relief),
    },
    shadow: buildShadowParams(cfg, shape, blur, diag, width * height, nx, ny),
  };
}
