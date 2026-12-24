/** 参考采样尺寸（256×256）。 */
export const REFERENCE_SAMPLE_SIZE = 256;

/** 序列分析默认相似度阈值范围与回退值。 */
export const ORGANIZER_SIMILARITY_THRESHOLD = Object.freeze({ min: 55, max: 100, fallback: 88 });

/** 四角背景采样块边长（16×16）。 */
export const BACKGROUND_CORNER_SIZE = 16;

const BACKGROUND_SATURATION = 0.15;
const BACKGROUND_HUE_TOLERANCE = 15;
const BACKGROUND_ALPHA_THRESHOLD = 65;

/** 循环周期偏好模式列表：自动平衡 / 偏好短周期 / 偏好长周期。 */
export const LOOP_PREFERENCES = Object.freeze(["auto", "short", "long"]);

/** 循环严格度档位列表。 */
export const LOOP_STRICTNESS_LEVELS = Object.freeze(["loose", "normal", "strict"]);

/** 严格度到边界因子的映射表。 */
export const LOOP_STRICTNESS_FACTORS = Object.freeze({
  loose: 0.85,
  normal: 0.9,
  strict: 0.95,
});

/** 多色帧标记调色板定义（6 色标准色卡）。 */
export const FRAME_TAG_COLORS = Object.freeze([
  Object.freeze({ id: "red", label: "红", hex: "#ef4444" }),
  Object.freeze({ id: "orange", label: "橙", hex: "#f97316" }),
  Object.freeze({ id: "yellow", label: "黄", hex: "#eab308" }),
  Object.freeze({ id: "green", label: "绿", hex: "#22c55e" }),
  Object.freeze({ id: "blue", label: "蓝", hex: "#3b82f6" }),
  Object.freeze({ id: "purple", label: "紫", hex: "#a855f7" }),
]);

const FRAME_TAG_COLOR_MAP = new Map(FRAME_TAG_COLORS.map((entry) => [entry.id, entry]));

/** 最小可分析帧数阈值。 */
export const MIN_LOOP_ANALYSIS_FRAMES = 4;


export const MAX_LOOP_CANDIDATES = 10;

function clamp(value, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) return min;
  return num < min ? min : num > max ? max : num;
}

function roundTo(value, digits = 1) {
  const scale = Math.pow(10, digits);
  return Math.round(value * scale) / scale;
}

function smoothstep(minimum, maximum, value) {
  const position = clamp((value - minimum) / (maximum - minimum), 0, 1);
  return position * position * (3 - 2 * position);
}

function rgbToHsv(red, green, blue) {
  const normalizedRed = red / 255;
  const normalizedGreen = green / 255;
  const normalizedBlue = blue / 255;
  const maximum = Math.max(normalizedRed, normalizedGreen, normalizedBlue);
  const delta = maximum - Math.min(normalizedRed, normalizedGreen, normalizedBlue);
  let hue = 0;
  if (delta !== 0) {
    if (maximum === normalizedRed) hue = 60 * (((normalizedGreen - normalizedBlue) / delta) % 6);
    else if (maximum === normalizedGreen) hue = 60 * ((normalizedBlue - normalizedRed) / delta + 2);
    else hue = 60 * ((normalizedRed - normalizedGreen) / delta + 4);
    if (hue < 0) hue += 360;
  }
  return { h: hue, s: maximum === 0 ? 0 : delta / maximum, v: maximum };
}

function hueDistance(left, right) {
  let difference = Math.abs(left - right) % 360;
  if (difference > 180) difference = 360 - difference;
  return difference;
}

function circularMean(hues) {
  let sine = 0;
  let cosine = 0;
  for (let i = 0; i < hues.length; i += 1) {
    const radians = (hues[i] * Math.PI) / 180;
    sine += Math.sin(radians);
    cosine += Math.cos(radians);
  }
  return ((Math.atan2(sine, cosine) * 180) / Math.PI + 360) % 360;
}

function circularDeviation(hues) {
  if (!hues.length) return 0;
  let sine = 0;
  let cosine = 0;
  for (let i = 0; i < hues.length; i += 1) {
    const radians = (hues[i] * Math.PI) / 180;
    sine += Math.sin(radians);
    cosine += Math.cos(radians);
  }
  const resultant = Math.sqrt((sine / hues.length) ** 2 + (cosine / hues.length) ** 2);
  return resultant >= 1 ? 0 : (Math.sqrt(-2 * Math.log(resultant)) * 180) / Math.PI;
}

function isRgbaSignature(entry) {
  if (!entry) return false;
  if (entry.data && Number.isFinite(entry.width) && Number.isFinite(entry.height)) return true;
  if (
    ArrayBuffer.isView(entry) &&
    !(entry instanceof Float32Array) &&
    !(entry instanceof Float64Array) &&
    entry.length >= 4 &&
    entry.length % 4 === 0
  ) {
    return true;
  }
  return false;
}

function normalizeSignature(signature) {
  if (signature?.data && Number.isFinite(signature.width) && Number.isFinite(signature.height)) {
    return signature;
  }
  if (
    !ArrayBuffer.isView(signature) ||
    signature instanceof Float32Array ||
    signature instanceof Float64Array ||
    signature.length < 4 ||
    signature.length % 4 !== 0
  ) {
    return null;
  }
  return { data: signature, width: signature.length / 4, height: 1 };
}

function sampleCorner(signature, startX, startY, size) {
  let hueSine = 0;
  let hueCosine = 0;
  let saturation = 0;
  let value = 0;
  let alpha = 0;
  let samples = 0;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const offset = ((startY + y) * signature.width + startX + x) * 4;
      const hsv = rgbToHsv(signature.data[offset], signature.data[offset + 1], signature.data[offset + 2]);
      const radians = (hsv.h * Math.PI) / 180;
      hueSine += Math.sin(radians);
      hueCosine += Math.cos(radians);
      saturation += hsv.s;
      value += hsv.v;
      alpha += signature.data[offset + 3];
      samples += 1;
    }
  }
  if (!samples) return { h: 0, s: 0, v: 0, a: 0 };
  return {
    h: ((Math.atan2(hueSine / samples, hueCosine / samples) * 180) / Math.PI + 360) % 360,
    s: saturation / samples,
    v: value / samples,
    a: alpha / samples,
  };
}

function frameCorners(signature) {
  const size = Math.min(BACKGROUND_CORNER_SIZE, signature.width, signature.height);
  return [
    sampleCorner(signature, 0, 0, size),
    sampleCorner(signature, signature.width - size, 0, size),
    sampleCorner(signature, 0, signature.height - size, size),
    sampleCorner(signature, signature.width - size, signature.height - size, size),
  ];
}

/**
 * 按颜色标识查询帧标记色卡对象，无效标识返回 null。
 * @param {string|null|undefined} id
 * @returns {{id:string,label:string,hex:string}|null}
 */
export function getFrameTagColor(id) {
  if (typeof id !== "string") return null;
  return FRAME_TAG_COLOR_MAP.get(id) || null;
}

/**
 * 判断颜色标识是否属于标准帧标记色卡。
 * @param {unknown} id
 * @returns {boolean}
 */
export function isValidFrameTagColor(id) {
  return typeof id === "string" && FRAME_TAG_COLOR_MAP.has(id);
}

/**
 * 构造标准 RGBA 帧采样对象（`frame_organizer_core.js` 同源接口）。
 * @param {Uint8ClampedArray|Uint8Array} data RGBA 像素数据
 * @param {number} width 采样宽度（典型为 256）
 * @param {number} height 采样高度（典型为 256）
 * @returns {{data:Uint8ClampedArray,width:number,height:number}}
 */
export function createSignature(data, width, height) {
  const safeWidth = Math.max(1, Math.round(width));
  const safeHeight = Math.max(1, Math.round(height));
  if (!data || data.length !== safeWidth * safeHeight * 4) {
    throw new RangeError("Frame signature RGBA length does not match its dimensions.");
  }
  return { data: new Uint8ClampedArray(data), width: safeWidth, height: safeHeight };
}

/**
 * 通过 16×16 四角采样检测序列是否存在可屏蔽的稳定背景（彩色纯底或透明/灰度底）。
 * @param {Array<object|Uint8Array|Uint8ClampedArray>} signatures 帧采样序列
 * @returns {{enabled:boolean}|null} 稳定背景标记或 null
 */
export function detectStableBackground(signatures) {
  if (!Array.isArray(signatures) || signatures.length < 2) return null;
  const indexes =
    signatures.length <= 5
      ? Array.from({ length: signatures.length }, (_, index) => index)
      : [
          0,
          Math.floor(signatures.length * 0.25),
          Math.floor(signatures.length * 0.5),
          Math.floor(signatures.length * 0.75),
          signatures.length - 1,
        ];
  const corners = [];
  for (const index of indexes) {
    const signature = normalizeSignature(signatures[index]);
    if (!signature) return null;
    corners.push(...frameCorners(signature));
  }
  if (!corners.length) return null;
  const colored = corners.filter((corner) => corner.s >= BACKGROUND_SATURATION);
  const gray = corners.filter((corner) => corner.s < BACKGROUND_SATURATION);
  if (colored.length / corners.length >= 0.6) {
    return circularDeviation(colored.map((corner) => corner.h)) < BACKGROUND_HUE_TOLERANCE
      ? { enabled: true }
      : null;
  }
  return gray.length / corners.length >= 0.6 ? { enabled: true } : null;
}

/**
 * 为单帧构建 16×16 四角稳定背景二值掩码（1 表示属于可忽略背景，0 表示主体）。
 * @param {{data:Uint8Array|Uint8ClampedArray,width:number,height:number}} signature 帧采样
 * @param {{enabled:boolean}|null} background 稳定背景标记
 * @returns {Uint8Array|null} 背景掩码
 */
export function createBackgroundMask(signature, background) {
  if (!background?.enabled || !signature) return null;
  const corners = frameCorners(signature);
  const colored = corners.filter((corner) => corner.s >= BACKGROUND_SATURATION);
  const gray = corners.filter((corner) => corner.s < BACKGROUND_SATURATION);
  let descriptor = { type: "none" };
  if (colored.length >= 3) {
    const hues = colored.map((corner) => corner.h);
    if (circularDeviation(hues) < BACKGROUND_HUE_TOLERANCE) {
      descriptor = { type: "color", hue: circularMean(hues) };
    }
  } else if (gray.length >= 3) {
    const alphas = gray.map((corner) => corner.a).sort((left, right) => left - right);
    descriptor = { type: "gray", alpha: alphas[Math.floor(alphas.length / 2)] };
  }
  if (descriptor.type === "none") return null;
  const mask = new Uint8Array(signature.width * signature.height);
  for (let pixel = 0; pixel < mask.length; pixel += 1) {
    const offset = pixel * 4;
    const alpha = signature.data[offset + 3];
    if (alpha < BACKGROUND_ALPHA_THRESHOLD) {
      mask[pixel] = 1;
      continue;
    }
    const hsv = rgbToHsv(signature.data[offset], signature.data[offset + 1], signature.data[offset + 2]);
    if (descriptor.type === "color") {
      if (hsv.s >= BACKGROUND_SATURATION && hueDistance(hsv.h, descriptor.hue) < BACKGROUND_HUE_TOLERANCE) {
        mask[pixel] = 1;
      }
    } else if (hsv.s < BACKGROUND_SATURATION && Math.abs(alpha - descriptor.alpha) < 100) {
      mask[pixel] = 1;
    }
  }
  return mask;
}

/**
 * 计算两帧 RGBA 采样之间的预乘 Alpha 相似度（0..100），支持稳定背景掩码屏蔽。
 * @param {object|Uint8Array|Uint8ClampedArray} left 左帧采样
 * @param {object|Uint8Array|Uint8ClampedArray} right 右帧采样
 * @param {{enabled:boolean}|null} [background=null] 稳定背景标记
 * @param {Uint8Array|null} [leftMask=null] 左帧缓存背景掩码
 * @param {Uint8Array|null} [rightMask=null] 右帧缓存背景掩码
 * @returns {number} 相似度得分（0..100）
 */
export function signatureSimilarity(left, right, background = null, leftMask = null, rightMask = null) {
  const leftSignature = normalizeSignature(left);
  const rightSignature = normalizeSignature(right);
  if (!leftSignature || !rightSignature || leftSignature.data.length !== rightSignature.data.length) {
    return 0;
  }
  const useBackground = background?.enabled;
  const resolvedLeftMask = useBackground
    ? (leftMask ?? createBackgroundMask(leftSignature, background))
    : null;
  const resolvedRightMask = useBackground
    ? (rightMask ?? createBackgroundMask(rightSignature, background))
    : null;
  let squaredError = 0;
  let comparedPixels = 0;
  for (let offset = 0, pixel = 0; offset < leftSignature.data.length; offset += 4, pixel += 1) {
    if (resolvedLeftMask?.[pixel] && resolvedRightMask?.[pixel]) continue;
    const leftAlphaByte = leftSignature.data[offset + 3];
    const rightAlphaByte = rightSignature.data[offset + 3];
    if (
      useBackground &&
      leftAlphaByte < BACKGROUND_ALPHA_THRESHOLD &&
      rightAlphaByte < BACKGROUND_ALPHA_THRESHOLD
    ) {
      continue;
    }
    const leftWeight = smoothstep(0, 40, leftAlphaByte);
    const rightWeight = smoothstep(0, 40, rightAlphaByte);
    if (!useBackground && leftWeight === 0 && rightWeight === 0) continue;
    comparedPixels += 1;
    const leftAlpha = leftAlphaByte / 255;
    const rightAlpha = rightAlphaByte / 255;
    const redDifference = leftSignature.data[offset] * leftAlpha - rightSignature.data[offset] * rightAlpha;
    const greenDifference =
      leftSignature.data[offset + 1] * leftAlpha - rightSignature.data[offset + 1] * rightAlpha;
    const blueDifference =
      leftSignature.data[offset + 2] * leftAlpha - rightSignature.data[offset + 2] * rightAlpha;
    const alphaWeightDifference = leftWeight - rightWeight;
    squaredError +=
      leftWeight * rightWeight * ((redDifference ** 2 + greenDifference ** 2 + blueDifference ** 2) / 3) +
      alphaWeightDifference ** 2 * 255 ** 2 * 0.25;
  }
  if (!comparedPixels) return 100;
  return (1 - Math.sqrt(squaredError / comparedPixels) / 255) * 100;
}

/**
 * 创建带稳定背景检测与单帧背景掩码缓存的序列比较函数。
 * @param {Array<object|Uint8Array|Uint8ClampedArray>} signatures 帧采样数组
 * @returns {(left:object|Uint8Array|Uint8ClampedArray,right:object|Uint8Array|Uint8ClampedArray)=>number}
 */
export function createSequenceComparator(signatures) {
  const background = detectStableBackground(signatures);
  const masks = new Map();
  const maskFor = (signature) => {
    if (!background) return null;
    if (!masks.has(signature)) {
      masks.set(signature, createBackgroundMask(normalizeSignature(signature), background));
    }
    return masks.get(signature);
  };
  return (left, right) => signatureSimilarity(left, right, background, maskFor(left), maskFor(right));
}

/**
 * 创建可复用的有序序列分析上下文（缓存无序帧对相似度）。
 * @param {Array<object|Uint8Array|Uint8ClampedArray>} signatures 有序帧采样
 * @returns {{compareIndexes:(leftIndex:number,rightIndex:number)=>number,getComparisonCount:()=>number}}
 */
export function createSequenceAnalysisContext(signatures) {
  const source = Array.isArray(signatures) ? signatures : [];
  const compare = createSequenceComparator(source);
  const pairSimilarities = new Map();
  let comparisonCount = 0;
  const isValidIndex = (index) => Number.isInteger(index) && index >= 0 && index < source.length;
  return {
    compareIndexes(leftIndex, rightIndex) {
      if (!isValidIndex(leftIndex) || !isValidIndex(rightIndex)) return 0;
      if (leftIndex === rightIndex) return 100;
      const first = Math.min(leftIndex, rightIndex);
      const second = Math.max(leftIndex, rightIndex);
      const key = `${first}:${second}`;
      if (pairSimilarities.has(key)) return pairSimilarities.get(key);
      const similarity = compare(source[first], source[second]);
      pairSimilarities.set(key, similarity);
      comparisonCount += 1;
      return similarity;
    },
    getComparisonCount() {
      return comparisonCount;
    },
  };
}

function isUniformTranslationStride(indexes, frameCount) {
  if (!Array.isArray(indexes) || indexes.length < 3 || frameCount < 4) return false;
  const gaps = [];
  for (let index = 1; index < indexes.length; index += 1) {
    gaps.push(indexes[index] - indexes[index - 1]);
  }
  if (!gaps.length || !gaps.every((gap) => gap === gaps[0] && gap >= 1)) return false;
  return indexes.length >= Math.floor((frameCount - 1) / 2);
}

/**
 * 有序重复帧分析：使用持久非重复锚点防止慢速渐变整段误删，并带均匀平移步幅保护与自动降阈。
 * @param {Array<object|Uint8Array|Uint8ClampedArray>} signatures 帧采样数组
 * @param {number} threshold 相似度阈值（0..100）
 * @param {{compareIndexes:(leftIndex:number,rightIndex:number)=>number}|null} [context=null] 可复用比较上下文
 * @returns {{matches:Array<{index:number,matchIndex:number,similarity:number,anchorSimilarity:number}>,autoAdjustedThreshold:number|null}}
 */
export function analyzeDuplicateFrames(signatures, threshold, context = null) {
  const requestedThreshold = clamp(threshold, 0, 100);
  if (!Array.isArray(signatures) || signatures.length < 3) {
    return { matches: [], autoAdjustedThreshold: null };
  }
  const compare = context?.compareIndexes || createSequenceAnalysisContext(signatures).compareIndexes;
  const matches = [];
  const comparisons = [];
  let anchorIndex = 0;
  for (let index = 1; index < signatures.length; index += 1) {
    const similarity = compare(index - 1, index);
    const anchorSimilarity = compare(anchorIndex, index);
    comparisons.push({ index, matchIndex: anchorIndex, similarity, anchorSimilarity });
    if (similarity >= requestedThreshold && anchorSimilarity >= requestedThreshold) {
      matches.push({ index, matchIndex: anchorIndex, similarity, anchorSimilarity });
    } else {
      anchorIndex = index;
    }
  }
  if (matches.length || !comparisons.length) {
    return { matches, autoAdjustedThreshold: null };
  }
  const strongestSimilarity = Math.max(...comparisons.map((entry) => entry.similarity));
  const adjustedThreshold = Math.floor(strongestSimilarity);
  if (adjustedThreshold <= ORGANIZER_SIMILARITY_THRESHOLD.min || adjustedThreshold >= requestedThreshold) {
    return { matches, autoAdjustedThreshold: null };
  }
  const adjustedMatches = [];
  let adjustedAnchorIndex = 0;
  for (let index = 1; index < signatures.length; index += 1) {
    const similarity = compare(index - 1, index);
    const anchorSimilarity = compare(adjustedAnchorIndex, index);
    if (similarity >= adjustedThreshold && anchorSimilarity >= adjustedThreshold) {
      adjustedMatches.push({
        index,
        matchIndex: adjustedAnchorIndex,
        similarity,
        anchorSimilarity,
      });
    } else {
      adjustedAnchorIndex = index;
    }
  }
  const adjustedIndexes = adjustedMatches.map((entry) => entry.index);
  if (isUniformTranslationStride(adjustedIndexes, signatures.length)) {
    return { matches: [], autoAdjustedThreshold: null };
  }
  return {
    matches: adjustedMatches,
    autoAdjustedThreshold: adjustedThreshold,
  };
}

/**
 * 查找冗余重复帧（直接返回匹配列表）。
 * @param {Array<object|Uint8Array|Uint8ClampedArray>} signatures 帧采样数组
 * @param {number} threshold 相似度阈值（0..100）
 * @returns {Array<{index:number,matchIndex:number,similarity:number,anchorSimilarity:number}>}
 */
export function findDuplicateFrames(signatures, threshold) {
  return analyzeDuplicateFrames(signatures, threshold).matches;
}

/**
 * 三帧桥接跳变检测：`bridgeSimilarity - min(prevSim, nextSim)`，支持自动放宽阈值。
 * @param {Array<object|Uint8Array|Uint8ClampedArray>} signatures 帧采样数组
 * @param {number} threshold 灵敏度阈值（0..100）
 * @param {{compareIndexes:(leftIndex:number,rightIndex:number)=>number}|null} [context=null] 可复用比较上下文
 * @returns {{matches:Array<{index:number,previousSimilarity:number,nextSimilarity:number,bridgeSimilarity:number,score:number}>,autoAdjustedThreshold:number|null}}
 */
export function analyzeJumpFrames(signatures, threshold, context = null) {
  const requestedThreshold = clamp(threshold, 0, 100);
  if (!Array.isArray(signatures) || signatures.length < 3) {
    return { matches: [], autoAdjustedThreshold: null };
  }
  const compare = context?.compareIndexes || createSequenceAnalysisContext(signatures).compareIndexes;
  const comparisons = [];
  for (let index = 1; index < signatures.length - 1; index += 1) {
    const previousSimilarity = compare(index - 1, index);
    const nextSimilarity = compare(index, index + 1);
    const bridgeSimilarity = compare(index - 1, index + 1);
    const score = bridgeSimilarity - Math.min(previousSimilarity, nextSimilarity);
    if (score > 0) {
      comparisons.push({
        index,
        previousSimilarity,
        nextSimilarity,
        bridgeSimilarity,
        score,
      });
    }
  }
  const minimumScore = 100 - requestedThreshold;
  const matches = comparisons.filter((entry) => entry.score >= minimumScore);
  if (matches.length || !comparisons.length) {
    return { matches, autoAdjustedThreshold: null };
  }
  const strongestScore = Math.max(...comparisons.map((entry) => entry.score));
  const adjustedThreshold = Math.ceil(100 - strongestScore);
  if (adjustedThreshold <= requestedThreshold || adjustedThreshold > 100) {
    return { matches, autoAdjustedThreshold: null };
  }
  return {
    matches: comparisons.filter((entry) => entry.score >= 100 - adjustedThreshold),
    autoAdjustedThreshold: adjustedThreshold,
  };
}

/**
 * 查找孤立跳变帧（直接返回匹配列表）。
 * @param {Array<object|Uint8Array|Uint8ClampedArray>} signatures 帧采样数组
 * @param {number} threshold 灵敏度阈值（0..100）
 * @returns {Array<{index:number,previousSimilarity:number,nextSimilarity:number,bridgeSimilarity:number,score:number}>}
 */
export function findJumpFrames(signatures, threshold) {
  return analyzeJumpFrames(signatures, threshold).matches;
}

function similarityMatrixIndex(left, right, total) {
  return left * total - (left * (left + 1)) / 2 + (right - left - 1);
}

/**
 * 从紧凑上三角自相似矩阵读取任意两帧相似度（0..1）。
 * @param {Float32Array} matrix 上三角自相似矩阵
 * @param {number} left 左帧下标
 * @param {number} right 右帧下标
 * @param {number} total 总帧数
 * @returns {number} 归一化相似度（0..1）
 */
export function matrixSimilarity(matrix, left, right, total) {
  if (left === right) return 1;
  if (left > right) return matrixSimilarity(matrix, right, left, total);
  return matrix[similarityMatrixIndex(left, right, total)];
}

/**
 * 构建全序列紧凑上三角自相似矩阵（含 256×256 四角稳定背景屏蔽）。
 * @param {Array<object|Uint8Array|Uint8ClampedArray>} signatures 帧采样数组
 * @returns {Float32Array} 上三角相似矩阵
 */
export function createSimilarityMatrix(signatures) {
  const total = signatures.length;
  const matrix = new Float32Array((total * (total - 1)) / 2);
  const compare = createSequenceComparator(signatures);
  for (let left = 0; left < total - 1; left += 1) {
    for (let right = left + 1; right < total; right += 1) {
      matrix[similarityMatrixIndex(left, right, total)] = compare(signatures[left], signatures[right]) / 100;
    }
  }
  return matrix;
}

/**
 * 提取单帧降采样灰度 + Alpha 特征向量（兼容旧版 24×24 路径调用）。
 * 使用区域均值降采样并对亮度做 Alpha 预乘，避免透明区域残留 RGB 噪声干扰匹配。
 * @param {Uint8ClampedArray|Uint8Array|{data:Uint8ClampedArray|Uint8Array,width:number,height:number}} rgba
 * @param {number} [width]
 * @param {number} [height]
 * @param {number} [gridSize=24]
 * @returns {Float32Array} 长度为 `gridSize * gridSize * 2` 的特征向量
 */
export function computeFrameSignature(rgba, width, height, gridSize = 24) {
  let pixels = rgba;
  let w = width;
  let h = height;
  let grid = gridSize;

  if (rgba && !ArrayBuffer.isView(rgba) && typeof rgba === "object" && rgba.data) {
    pixels = rgba.data;
    if (w === undefined) w = rgba.width;
    if (h === undefined) h = rgba.height;
    if (typeof width === "number" && height === undefined) {
      grid = width;
      w = rgba.width;
      h = rgba.height;
    }
  }

  const size = clamp(Math.round(grid ?? 24), 4, 64);
  const signature = new Float32Array(size * size * 2);
  const srcW = Math.floor(Number(w) || 0);
  const srcH = Math.floor(Number(h) || 0);
  if (!pixels || srcW <= 0 || srcH <= 0 || pixels.length < srcW * srcH * 4) {
    return signature;
  }

  const inv255 = 1 / 255;
  for (let gy = 0; gy < size; gy += 1) {
    const y0 = Math.min(srcH - 1, Math.floor((gy * srcH) / size));
    const y1 = Math.min(srcH, Math.max(y0 + 1, Math.floor(((gy + 1) * srcH) / size)));
    for (let gx = 0; gx < size; gx += 1) {
      const x0 = Math.min(srcW - 1, Math.floor((gx * srcW) / size));
      const x1 = Math.min(srcW, Math.max(x0 + 1, Math.floor(((gx + 1) * srcW) / size)));

      let lumaSum = 0;
      let alphaSum = 0;
      let count = 0;

      for (let py = y0; py < y1; py += 1) {
        const rowOffset = py * srcW;
        for (let px = x0; px < x1; px += 1) {
          const offset = (rowOffset + px) * 4;
          const a = pixels[offset + 3] * inv255;
          alphaSum += a;
          if (a > 0) {
            const luma =
              (0.299 * pixels[offset] + 0.587 * pixels[offset + 1] + 0.114 * pixels[offset + 2]) * inv255;
            lumaSum += luma * a;
          }
          count += 1;
        }
      }

      const cellOffset = (gy * size + gx) * 2;
      if (count > 0) {
        signature[cellOffset] = lumaSum / count;
        signature[cellOffset + 1] = alphaSum / count;
      }
    }
  }

  return signature;
}

/**
 * 计算两帧特征向量之间的均方根差异（RMSE，范围 0..1）。
 * @param {Float32Array|ArrayLike<number>} sigA
 * @param {Float32Array|ArrayLike<number>} sigB
 * @returns {number}
 */
export function computeSignatureDistance(sigA, sigB) {
  if (!sigA || !sigB) return 1;
  const len = Math.min(sigA.length, sigB.length);
  if (len <= 0) return 1;
  let sumSq = 0;
  for (let i = 0; i < len; i += 1) {
    const d = sigA[i] - sigB[i];
    sumSq += d * d;
  }
  return Math.sqrt(sumSq / len);
}

function createVectorSimilarityMatrix(signatures) {
  const total = signatures.length;
  const matrix = new Float32Array((total * (total - 1)) / 2);
  for (let left = 0; left < total - 1; left += 1) {
    for (let right = left + 1; right < total; right += 1) {
      matrix[similarityMatrixIndex(left, right, total)] = clamp(
        1 - computeSignatureDistance(signatures[left], signatures[right]),
        0,
        1,
      );
    }
  }
  return matrix;
}

/**
 * 计算各时间滞后步长（period）的平均自相似性曲线。
 * @param {Float32Array} matrix 紧凑自相似矩阵
 * @param {number} total 总帧数
 * @param {number} maximumPeriod 最大评估周期
 * @returns {Float32Array} 自相关数组
 */
export function calculateAutocorrelation(matrix, total, maximumPeriod) {
  const autocorrelation = new Float32Array(maximumPeriod + 1);
  autocorrelation[0] = 1;
  for (let period = 1; period <= maximumPeriod; period += 1) {
    let score = 0;
    let count = 0;
    for (let index = 0; index <= total - 1 - period; index += 1) {
      score += matrixSimilarity(matrix, index, index + period, total);
      count += 1;
    }
    autocorrelation[period] = count ? score / count : 0;
  }
  return autocorrelation;
}


export function findAutocorrelationPeaks(autocorrelation, minimumPeriod, maximumPeriod) {
  // 若 autocorrelation[maximumPeriod + 1] 存在，将其纳入凸包右端以识别位于 maximumPeriod 的长周期峰值
  const hullEnd = Math.min(maximumPeriod + 1, autocorrelation.length - 1);
  const hull = [];
  for (let period = minimumPeriod; period <= hullEnd; period += 1) {
    while (hull.length >= 2) {
      const first = hull[hull.length - 2];
      const second = hull[hull.length - 1];
      const cross =
        (second.period - first.period) * (autocorrelation[period] - first.value) -
        (period - first.period) * (second.value - first.value);
      if (cross > 0) break;
      hull.pop();
    }
    hull.push({ period, value: autocorrelation[period] });
  }
  const baseline = new Float32Array(autocorrelation.length);
  let segment = 0;
  for (let period = minimumPeriod; period <= hullEnd; period += 1) {
    while (segment < hull.length - 1 && hull[segment + 1].period <= period) segment += 1;
    const left = hull[segment];
    const right = hull[Math.min(segment + 1, hull.length - 1)];
    const width = right.period - left.period;
    baseline[period] =
      width > 0 ? left.value + ((right.value - left.value) * (period - left.period)) / width : left.value;
  }
  const peaks = [];
  for (let period = minimumPeriod; period <= maximumPeriod; period += 1) {
    const normalized = baseline[period] > 0 ? autocorrelation[period] / baseline[period] : 0;
    if (normalized <= 1) continue;
    const previous =
      period > minimumPeriod
        ? autocorrelation[period - 1] / Math.max(Number.EPSILON, baseline[period - 1])
        : -Infinity;
    const next =
      period < hullEnd
        ? autocorrelation[period + 1] / Math.max(Number.EPSILON, baseline[period + 1])
        : -Infinity;
    if (normalized >= previous && normalized >= next) {
      peaks.push({ period, acfScore: autocorrelation[period] });
    }
  }
  return peaks.sort((left, right) => right.acfScore - left.acfScore);
}

function loopPreferenceWeight(period, minimumPeriod, maximumPeriod, preference) {
  if (preference !== "short" && preference !== "long") return 1;
  const position = (period - minimumPeriod) / Math.max(1, maximumPeriod - minimumPeriod);
  return preference === "short" ? 1 - 0.3 * position : 0.7 + 0.3 * position;
}

function resolveBoundaryFactor(options) {
  if (options.boundaryFactor !== undefined && options.boundaryFactor !== null) {
    return clamp(options.boundaryFactor, 0.5, 0.99);
  }
  if (options.strictness === "strict") return LOOP_STRICTNESS_FACTORS.strict;
  if (options.strictness === "loose") return LOOP_STRICTNESS_FACTORS.loose;
  return LOOP_STRICTNESS_FACTORS.normal;
}

function resolvePreference(preference) {
  if (preference === "short" || preference === "long") return preference;
  return "auto";
}

/**
 * 基于自相似矩阵与下凸包峰值评分并筛选候选循环区间（最多返回 MAX_LOOP_CANDIDATES=10 个）。
 * 同时兼容 strictness（loose/normal/strict）与 boundaryFactor 控制。
 * @param {Float32Array} matrix 紧凑自相似矩阵
 * @param {number} total 总帧数
 * @param {{minPeriod?:number,maxPeriod?:number,startFrame?:number|null,lockStart?:boolean,preference?:"auto"|"short"|"long",strictness?:"loose"|"normal"|"strict",boundaryFactor?:number,maxCandidates?:number}} [options] 搜索参数
 * @returns {Array<{id:string,start:number,end:number,startIdx:number,endIdx:number,startIndex:number,endIndex:number,length:number,period:number,acfScore:number,smoothness:number,coverage:number,similarity:number,score:number,rankScore:number}>}
 */
export function scoreLoopCandidates(matrix, total, options = {}) {
  if (total < MIN_LOOP_ANALYSIS_FRAMES) return [];
  const minimumPeriod = Math.max(2, Math.round(options.minPeriod ?? 2));
  const maximumPeriod = Math.min(total - 1, Math.round(options.maxPeriod ?? Math.floor((2 * total) / 3)));
  if (maximumPeriod < minimumPeriod) return [];

  const hasExplicitStart = options.startFrame !== undefined && options.startFrame !== null;
  const parsedStart = hasExplicitStart ? Math.floor(Number(options.startFrame)) : 0;
  if (
    hasExplicitStart &&
    (!Number.isFinite(parsedStart) || parsedStart < 0 || parsedStart > total - minimumPeriod)
  ) {
    return [];
  }
  const startFrame = Math.max(0, parsedStart);
  const lockStart = options.lockStart === true;

  const preference = resolvePreference(options.preference);
  const boundaryFactor = resolveBoundaryFactor(options);
  const minAcfScore = options.strictness === "strict" ? 0.92 : options.strictness === "normal" ? 0.7 : 0;
  const maxCandidates = Math.max(
    1,
    Math.min(MAX_LOOP_CANDIDATES, Math.round(options.maxCandidates ?? MAX_LOOP_CANDIDATES)),
  );

  const autocorrelation = calculateAutocorrelation(matrix, total, Math.min(maximumPeriod + 1, total - 1));
  const peaks = findAutocorrelationPeaks(autocorrelation, minimumPeriod, maximumPeriod);
  const distinctPeaks = [];
  peaks.forEach((peak) => {
    if (!distinctPeaks.some((entry) => Math.abs(entry.period - peak.period) <= 2)) {
      distinctPeaks.push(peak);
    }
  });

  const candidates = [];
  distinctPeaks.forEach(({ period, acfScore }) => {
    if (acfScore < minAcfScore) return;
    const boundaryThreshold = acfScore * boundaryFactor;
    const possibleStarts = [];
    for (let index = 0; index <= total - 1 - period; index += 1) {
      if (matrixSimilarity(matrix, index, index + period, total) >= boundaryThreshold) {
        possibleStarts.push(index);
      }
    }
    if (possibleStarts.length < period / 2) return;
    const eligibleStarts = lockStart
      ? possibleStarts.filter((index) => index === startFrame)
      : possibleStarts.filter((index) => index >= startFrame);
    if (!eligibleStarts.length) return;
    let bestStart = eligibleStarts[0];
    let rawSmoothness = -1;
    eligibleStarts.forEach((index) => {
      const seamSimilarity = matrixSimilarity(matrix, index, index + period - 1, total);
      if (seamSimilarity > rawSmoothness + 1e-3) {
        bestStart = index;
        rawSmoothness = seamSimilarity;
      }
    });
    const end = bestStart + period - 1;
    if (end < bestStart) return;
    const coverageRatio = period / total;
    const rawScore = acfScore * rawSmoothness;
    const rankScore = rawScore * loopPreferenceWeight(period, minimumPeriod, maximumPeriod, preference);
    const smoothnessPct = roundTo(clamp(rawSmoothness * 100, 0, 100), 1);
    candidates.push({
      id: `loop-${period}-${bestStart}-${end}`,
      start: bestStart,
      end,
      startIdx: bestStart,
      endIdx: end,
      startIndex: bestStart,
      endIndex: end,
      length: end - bestStart + 1,
      period,
      acfScore,
      smoothness: smoothnessPct,
      coverage: Math.round(coverageRatio * 100),
      similarity: smoothnessPct,
      score: roundTo(clamp(rawScore * 100, 0, 100), 1),
      rankScore,
    });
  });

  return candidates
    .sort((left, right) => {
      if (Math.abs(right.rankScore - left.rankScore) > 1e-6) return right.rankScore - left.rankScore;
      if (preference === "long") return right.period - left.period;
      return left.period - right.period;
    })
    .slice(0, maxCandidates);
}

/**
 * 同步检索序列中的候选循环区间（同时支持 256×256 RGBA 帧采样与 24×24 Float32Array 特征向量）。
 * @param {Array<object|Uint8Array|Uint8ClampedArray|Float32Array>} signatures 帧采样数组
 * @param {{
 *   preference?:"auto"|"short"|"long",
 *   startFrame?:number|null,
 *   lockStart?:boolean,
 *   minPeriod?:number,
 *   maxPeriod?:number,
 *   strictness?:"loose"|"normal"|"strict",
 *   boundaryFactor?:number,
 *   maxCandidates?:number
 * }} [options] 搜索参数
 * @returns {Array<object>} 排序后的候选循环列表（最多 10 个）
 */
export function findLoopCandidates(signatures, options = {}) {
  if (!Array.isArray(signatures) || signatures.length < MIN_LOOP_ANALYSIS_FRAMES) {
    return [];
  }
  const hasStartFrame = options.startFrame !== undefined && options.startFrame !== null;
  const resolvedOptions =
    hasStartFrame && options.lockStart === undefined ? { ...options, lockStart: true } : options;

  if (isRgbaSignature(signatures[0])) {
    const matrix = createSimilarityMatrix(signatures);
    return scoreLoopCandidates(matrix, signatures.length, resolvedOptions);
  }
  const matrix = createVectorSimilarityMatrix(signatures);
  return scoreLoopCandidates(matrix, signatures.length, resolvedOptions);
}

/**
 * 异步分片计算循环候选（每 4 行让出事件循环并回调进度，支持取消）。
 * @param {Array<object|Uint8Array|Uint8ClampedArray|Float32Array>} signatures 帧采样数组
 * @param {object} [options] 搜索参数
 * @param {{onProgress?:(current:number,total:number)=>void,isCancelled?:()=>boolean}} [callbacks] 回调控制
 * @returns {Promise<Array<object>>} 候选循环列表
 */
export async function findLoopCandidatesAsync(signatures, options = {}, callbacks = {}) {
  if (!Array.isArray(signatures) || signatures.length < MIN_LOOP_ANALYSIS_FRAMES) return [];
  const total = signatures.length;
  const progressTotal = total * 3;
  const matrix = new Float32Array((total * (total - 1)) / 2);
  const useRgba = isRgbaSignature(signatures[0]);
  const compare = useRgba
    ? createSequenceComparator(signatures)
    : (a, b) => clamp(1 - computeSignatureDistance(a, b), 0, 1) * 100;

  callbacks.onProgress?.(total, progressTotal);
  for (let left = 0; left < total - 1; left += 1) {
    if (callbacks.isCancelled?.()) return [];
    for (let right = left + 1; right < total; right += 1) {
      matrix[similarityMatrixIndex(left, right, total)] = compare(signatures[left], signatures[right]) / 100;
    }
    callbacks.onProgress?.(total + left + 1, progressTotal);
    if (left % 4 === 3) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  if (callbacks.isCancelled?.()) return [];
  callbacks.onProgress?.(total * 2, progressTotal);
  const hasStartFrame = options.startFrame !== undefined && options.startFrame !== null;
  const resolvedOptions =
    hasStartFrame && options.lockStart === undefined ? { ...options, lockStart: true } : options;
  const candidates = scoreLoopCandidates(matrix, total, resolvedOptions);
  callbacks.onProgress?.(progressTotal, progressTotal);
  return candidates;
}
