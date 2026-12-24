const REFERENCE_PI = 3.141593;
const REFERENCE_FOUR_PI = 12.566371;

function clamp(value, minimum, maximum) {
  return Math.max(minimum, Math.min(maximum, Number(value || 0)));
}

function pixelOffset(width, height, x, y) {
  const roundedX = Math.round(x);
  const roundedY = Math.round(y);
  if (roundedX < 0 || roundedX >= width || roundedY < 0 || roundedY >= height) return -1;
  return (roundedY * width + roundedX) * 4;
}

/**
 * 将点通过归一化 PCA 局部坐标系从源描述符映射到目标描述符。
 * @param {{x:number,y:number}} point 源坐标点
 * @param {object} source 源形状描述符
 * @param {object} target 目标形状描述符
 * @returns {{x:number,y:number}} 映射后的目标坐标点
 */
export function mapPoint(point, source, target) {
  const deltaX = point.x - source.center.x;
  const deltaY = point.y - source.center.y;
  const safeSrcMajor = Math.max(source.majorLength, 1e-6);
  const safeSrcMinor = Math.max(source.minorLength, 1e-6);
  const localMajor = (deltaX * source.majorAxis.x + deltaY * source.majorAxis.y) / safeSrcMajor;
  const localMinor = (deltaX * source.minorAxis.x + deltaY * source.minorAxis.y) / safeSrcMinor;
  return {
    x:
      target.center.x +
      localMajor * target.majorLength * target.majorAxis.x +
      localMinor * target.minorLength * target.minorAxis.x,
    y:
      target.center.y +
      localMajor * target.majorLength * target.majorAxis.y +
      localMinor * target.minorLength * target.minorAxis.y,
  };
}


export function mapRectangle(rectangle, source, target) {
  const corners = [
    { x: rectangle.x1, y: rectangle.y1 },
    { x: rectangle.x2, y: rectangle.y1 },
    { x: rectangle.x2, y: rectangle.y2 },
    { x: rectangle.x1, y: rectangle.y2 },
  ].map((point) => mapPoint(point, source, target));
  return {
    x1: clamp(Math.min(...corners.map((point) => point.x)), 0, target.width),
    y1: clamp(Math.min(...corners.map((point) => point.y)), 0, target.height),
    x2: clamp(Math.max(...corners.map((point) => point.x)), 0, target.width),
    y2: clamp(Math.max(...corners.map((point) => point.y)), 0, target.height),
  };
}

/**
 * 在两个主体描述符之间映射画笔或橡皮擦笔触序列，并按 PCA 轴缩放几何均值调整笔刷尺寸。
 * @param {{points:Array<{x:number,y:number}>,size:number}} stroke 源笔触
 * @param {object} source 源形状描述符
 * @param {object} target 目标形状描述符
 * @returns {{points:Array<{x:number,y:number}>,size:number}} 映射后的目标笔触
 */
export function mapBrushStroke(stroke, source, target) {
  const points = Array.isArray(stroke?.points)
    ? stroke.points
        .filter((point) => Number.isFinite(point?.x) && Number.isFinite(point?.y))
        .map((point) => {
          const mapped = mapPoint(point, source, target);
          return {
            x: clamp(mapped.x, 0, Math.max(0, target.width - 1)),
            y: clamp(mapped.y, 0, Math.max(0, target.height - 1)),
          };
        })
    : [];
  const majorScale = target.majorLength / Math.max(source.majorLength, 0.000001);
  const minorScale = target.minorLength / Math.max(source.minorLength, 0.000001);
  const sizeScale = Math.sqrt(Math.max(0, majorScale * minorScale));
  return {
    points,
    size: Math.max(0.5, Number(stroke?.size || 1) * sizeScale),
  };
}

/**
 * 按画布比例映射单个坐标点（无主体追踪时的确定性回退映射）。
 * @param {{x:number,y:number}} point 源画布坐标
 * @param {{width:number,height:number}} source 源画布尺寸
 * @param {{width:number,height:number}} target 目标画布尺寸
 * @returns {{x:number,y:number}} 目标画布坐标
 */
export function mapCanvasPoint(point, source, target) {
  const sourceWidth = Math.max(1, Number(source?.width || 1));
  const sourceHeight = Math.max(1, Number(source?.height || 1));
  const targetWidth = Math.max(1, Number(target?.width || 1));
  const targetHeight = Math.max(1, Number(target?.height || 1));
  return {
    x: clamp((Number(point?.x || 0) * targetWidth) / sourceWidth, 0, targetWidth - 1),
    y: clamp((Number(point?.y || 0) * targetHeight) / sourceHeight, 0, targetHeight - 1),
  };
}


export function mapCanvasRectangle(rectangle, source, target) {
  const first = mapCanvasPoint({ x: rectangle.x1, y: rectangle.y1 }, source, target);
  const second = mapCanvasPoint({ x: rectangle.x2, y: rectangle.y2 }, source, target);
  return {
    x1: Math.min(first.x, second.x),
    y1: Math.min(first.y, second.y),
    x2: Math.max(first.x, second.x),
    y2: Math.max(first.y, second.y),
  };
}

/**
 * 按画布比例映射笔触路径与尺寸。
 * @param {{points:Array<{x:number,y:number}>,size?:number}} stroke 源笔触
 * @param {{width:number,height:number}} source 源画布尺寸
 * @param {{width:number,height:number}} target 目标画布尺寸
 * @returns {{points:Array<{x:number,y:number}>,size:number}} 目标笔触
 */
export function mapCanvasBrushStroke(stroke, source, target) {
  const points = Array.isArray(stroke?.points)
    ? stroke.points
        .filter((point) => Number.isFinite(point?.x) && Number.isFinite(point?.y))
        .map((point) => mapCanvasPoint(point, source, target))
    : [];
  const widthScale = Math.max(1, Number(target?.width || 1)) / Math.max(1, Number(source?.width || 1));
  const heightScale = Math.max(1, Number(target?.height || 1)) / Math.max(1, Number(source?.height || 1));
  return {
    points,
    size: Math.max(0.5, Number(stroke?.size || 1) * Math.sqrt(widthScale * heightScale)),
  };
}

/**
 * 基于二阶中心矩（PCA）计算二值掩码的局部主轴与副轴坐标系。
 * @param {Uint8Array|Uint8ClampedArray} mask 非零像素属于主体
 * @param {number} width 掩码宽度
 * @param {number} height 掩码高度
 * @param {{ux:number,uy:number}|null} [previousFrame=null] 可选上一帧主轴方向，用于保持方向连续
 * @returns {{ux:number,uy:number,vx:number,vy:number,cx:number,cy:number,majorLen:number,minorLen:number,isotropic?:boolean}|null}
 */
export function computeLocalFrame(mask, width, height, previousFrame = null) {
  const pixelCount = width * height;
  if (width <= 0 || height <= 0 || !mask || mask.length !== pixelCount) return null;
  let area = 0;
  let sumX = 0;
  let sumY = 0;
  let minimumX = Infinity;
  let maximumX = -Infinity;
  let minimumY = Infinity;
  let maximumY = -Infinity;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!mask[y * width + x]) continue;
      area += 1;
      sumX += x;
      sumY += y;
      minimumX = Math.min(minimumX, x);
      maximumX = Math.max(maximumX, x);
      minimumY = Math.min(minimumY, y);
      maximumY = Math.max(maximumY, y);
    }
  }
  if (area < 3) return null;
  const centerX = sumX / area;
  const centerY = sumY / area;
  let covarianceXX = 0;
  let covarianceXY = 0;
  let covarianceYY = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!mask[y * width + x]) continue;
      const deltaX = x - centerX;
      const deltaY = y - centerY;
      covarianceXX += deltaX * deltaX;
      covarianceXY += deltaX * deltaY;
      covarianceYY += deltaY * deltaY;
    }
  }
  const trace = covarianceXX + covarianceYY;
  const discriminant = Math.sqrt(
    Math.max(0, trace * trace - 4 * (covarianceXX * covarianceYY - covarianceXY * covarianceXY)),
  );
  const previousUx = Number(previousFrame?.ux);
  const previousUy = Number(previousFrame?.uy);
  const hasPreviousDirection = Number.isFinite(previousUx) && Number.isFinite(previousUy);
  if (trace <= 0) return null;
  if (discriminant < trace * 0.15) {
    const widthSpan = maximumX - minimumX;
    const heightSpan = maximumY - minimumY;
    if (!(widthSpan > 0) || !(heightSpan > 0)) return null;
    const horizontal = hasPreviousDirection
      ? Math.abs(previousUx) >= Math.abs(previousUy)
      : widthSpan >= heightSpan;
    let ux = horizontal ? 1 : 0;
    let uy = horizontal ? 0 : 1;
    if (hasPreviousDirection && ux * previousUx + uy * previousUy < 0) {
      ux = -ux;
      uy = -uy;
    }
    return {
      ux,
      uy,
      vx: -uy,
      vy: ux,
      cx: centerX,
      cy: centerY,
      majorLen: horizontal ? widthSpan : heightSpan,
      minorLen: horizontal ? heightSpan : widthSpan,
      isotropic: true,
    };
  }
  const largestEigenvalue = (trace + discriminant) * 0.5;
  const firstX = covarianceXY;
  const firstY = largestEigenvalue - covarianceXX;
  const secondX = largestEigenvalue - covarianceYY;
  const secondY = covarianceXY;
  const firstLength = Math.hypot(firstX, firstY);
  const secondLength = Math.hypot(secondX, secondY);
  let ux;
  let uy;
  if (firstLength >= secondLength && firstLength > Number.EPSILON) {
    ux = firstX / firstLength;
    uy = firstY / firstLength;
  } else if (secondLength > Number.EPSILON) {
    ux = secondX / secondLength;
    uy = secondY / secondLength;
  } else {
    return null;
  }
  if (hasPreviousDirection) {
    if (ux * previousUx + uy * previousUy < 0) {
      ux = -ux;
      uy = -uy;
    }
  } else if (ux < 0 || (ux === 0 && uy < 0)) {
    ux = -ux;
    uy = -uy;
  }
  const vx = -uy;
  const vy = ux;
  let minimumMajor = Infinity;
  let maximumMajor = -Infinity;
  let minimumMinor = Infinity;
  let maximumMinor = -Infinity;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!mask[y * width + x]) continue;
      const deltaX = x - centerX;
      const deltaY = y - centerY;
      const major = deltaX * ux + deltaY * uy;
      const minor = deltaX * vx + deltaY * vy;
      minimumMajor = Math.min(minimumMajor, major);
      maximumMajor = Math.max(maximumMajor, major);
      minimumMinor = Math.min(minimumMinor, minor);
      maximumMinor = Math.max(maximumMinor, minor);
    }
  }
  return {
    ux,
    uy,
    vx,
    vy,
    cx: centerX,
    cy: centerY,
    majorLen: maximumMajor - minimumMajor,
    minorLen: maximumMinor - minimumMinor,
  };
}

/** 别名导出：兼容主项目 `computeReferenceLocalFrame` 命名。 */
export const computeReferenceLocalFrame = computeLocalFrame;

function describeVisiblePixels(visible, width, height, area, sumX, sumY) {
  if (area < 16) return null;
  const localFrame = computeLocalFrame(visible, width, height);
  if (!localFrame) return null;
  const centerX = sumX / area;
  const centerY = sumY / area;
  let perimeter = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      if (!visible[index]) continue;
      if (x === 0 || !visible[index - 1]) perimeter += 1;
      if (x + 1 === width || !visible[index + 1]) perimeter += 1;
      if (y === 0 || !visible[index - width]) perimeter += 1;
      if (y + 1 === height || !visible[index + width]) perimeter += 1;
    }
  }
  const angle = Math.atan2(localFrame.uy, localFrame.ux);
  const majorLength = localFrame.majorLen;
  const minorLength = localFrame.minorLen;
  return {
    width,
    height,
    area,
    perimeter,
    compactness: (perimeter * perimeter) / (REFERENCE_FOUR_PI * area),
    aspectRatio: majorLength / Math.max(1e-6, minorLength),
    center: { x: centerX, y: centerY },
    angle,
    majorAxis: { x: localFrame.ux, y: localFrame.uy },
    minorAxis: { x: localFrame.vx, y: localFrame.vy },
    majorLength,
    minorLength,
    isotropic: localFrame.isotropic === true,
  };
}

function describeConnectedComponent(component, width, height) {
  const area = Number(component?.area || 0);
  if (area < 16) return null;
  const centerX = Number(component.sumX || 0) / area;
  const centerY = Number(component.sumY || 0) / area;
  let covarianceXX = 0;
  let covarianceXY = 0;
  let covarianceYY = 0;
  for (const index of component.pixels) {
    const x = index % width;
    const y = Math.floor(index / width);
    const deltaX = x - centerX;
    const deltaY = y - centerY;
    covarianceXX += deltaX * deltaX;
    covarianceXY += deltaX * deltaY;
    covarianceYY += deltaY * deltaY;
  }
  const trace = covarianceXX + covarianceYY;
  if (trace <= 0) return null;
  const discriminant = Math.sqrt(
    Math.max(0, trace * trace - 4 * (covarianceXX * covarianceYY - covarianceXY * covarianceXY)),
  );
  const widthSpan = component.maximumX - component.minimumX;
  const heightSpan = component.maximumY - component.minimumY;
  let ux;
  let uy;
  if (discriminant < trace * 0.15) {
    if (!(widthSpan > 0) || !(heightSpan > 0)) return null;
    const horizontal = widthSpan >= heightSpan;
    ux = horizontal ? 1 : 0;
    uy = horizontal ? 0 : 1;
    const vx = -uy;
    const vy = ux;
    return {
      width,
      height,
      area,
      perimeter: component.perimeter,
      compactness: (component.perimeter * component.perimeter) / (REFERENCE_FOUR_PI * area),
      aspectRatio: (horizontal ? widthSpan : heightSpan) / (horizontal ? heightSpan : widthSpan),
      center: { x: centerX, y: centerY },
      angle: Math.atan2(uy, ux),
      majorAxis: { x: ux, y: uy },
      minorAxis: { x: vx, y: vy },
      majorLength: horizontal ? widthSpan : heightSpan,
      minorLength: horizontal ? heightSpan : widthSpan,
      isotropic: true,
    };
  }
  const largestEigenvalue = (trace + discriminant) * 0.5;
  const firstX = covarianceXY;
  const firstY = largestEigenvalue - covarianceXX;
  const secondX = largestEigenvalue - covarianceYY;
  const secondY = covarianceXY;
  const firstLength = Math.hypot(firstX, firstY);
  const secondLength = Math.hypot(secondX, secondY);
  if (firstLength >= secondLength && firstLength > Number.EPSILON) {
    ux = firstX / firstLength;
    uy = firstY / firstLength;
  } else if (secondLength > Number.EPSILON) {
    ux = secondX / secondLength;
    uy = secondY / secondLength;
  } else {
    return null;
  }
  if (ux < 0 || (ux === 0 && uy < 0)) {
    ux = -ux;
    uy = -uy;
  }
  const vx = -uy;
  const vy = ux;
  let minimumMajor = Infinity;
  let maximumMajor = -Infinity;
  let minimumMinor = Infinity;
  let maximumMinor = -Infinity;
  for (const index of component.pixels) {
    const x = index % width;
    const y = Math.floor(index / width);
    const deltaX = x - centerX;
    const deltaY = y - centerY;
    const major = deltaX * ux + deltaY * uy;
    const minor = deltaX * vx + deltaY * vy;
    minimumMajor = Math.min(minimumMajor, major);
    maximumMajor = Math.max(maximumMajor, major);
    minimumMinor = Math.min(minimumMinor, minor);
    maximumMinor = Math.max(maximumMinor, minor);
  }
  const majorLength = maximumMajor - minimumMajor;
  const minorLength = maximumMinor - minimumMinor;
  return {
    width,
    height,
    area,
    perimeter: component.perimeter,
    compactness: (component.perimeter * component.perimeter) / (REFERENCE_FOUR_PI * area),
    aspectRatio: majorLength / Math.max(1e-6, minorLength),
    center: { x: centerX, y: centerY },
    angle: Math.atan2(uy, ux),
    majorAxis: { x: ux, y: uy },
    minorAxis: { x: vx, y: vy },
    majorLength,
    minorLength,
    isotropic: false,
  };
}

/**
 * 三层形状门控判定：
 * 1) 面积比门控 [0.769231, 1.3]
 * 2) 分段轴比门控（细长 <0.15、中等 <0.6、紧凑 >=0.6）
 * 3) 大区域紧凑度门控（area >= 200 时 [0.4, 2.5]）
 * @param {{area:number,majorLength:number,minorLength:number,compactness?:number|null,perimeter?:number|null}} candidate 候选统计
 * @param {{area:number,pcaMajor:number,pcaMinor:number,compactness?:number|null}|null} seed 种子统计
 * @returns {{passed:boolean,ratioA:number|null,rSeed:number|null,rCand:number|null,rSegment:string|null,ratioC:number|null,layerPassed:Array<boolean|null>,candArea:number|null,candPerimeter:number|null,candCompactness:number|null}}
 */
export function compareReferenceShapeStats(candidate, seed) {
  if (!seed) {
    return {
      passed: true,
      ratioA: null,
      rSeed: null,
      rCand: null,
      rSegment: null,
      ratioC: null,
      layerPassed: [null, null, null],
      candArea: null,
      candPerimeter: null,
      candCompactness: null,
    };
  }
  const candidateArea = Math.trunc(candidate?.area || 0);
  const candidatePerimeter = Number(candidate?.perimeter || 0);
  const candidateCompactness = Number(candidate?.compactness || 0);
  const result = {
    passed: false,
    ratioA: null,
    rSeed: null,
    rCand: null,
    rSegment: null,
    ratioC: null,
    layerPassed: [false, null, null],
    candArea: candidateArea,
    candPerimeter:
      candidatePerimeter > 0 ? Math.sqrt(candidateCompactness * 4 * REFERENCE_PI * candidateArea) : null,
    candCompactness: candidatePerimeter > 0 ? candidateCompactness : null,
  };
  if (candidateArea < 3 || candidatePerimeter <= 0) return result;
  const seedArea = Math.trunc(seed.area || 0);
  if (seedArea <= 0) return result;
  const ratioA = candidateArea / seedArea;
  result.ratioA = ratioA;
  result.layerPassed[0] = ratioA >= 0.769231 && ratioA <= 1.3;
  if (!result.layerPassed[0]) return result;
  const candidateMajor = Math.max(candidate.majorLength || 0, candidate.minorLength || 0);
  const candidateMinor = Math.min(candidate.majorLength || 0, candidate.minorLength || 0);
  if (candidateMajor <= 0) {
    result.rSegment = "degenerate";
    result.layerPassed[1] = false;
    return result;
  }
  const seedMajor = Number(seed.pcaMajor || 0);
  if (seedMajor === 0) {
    result.rSegment = "degenerate";
    result.layerPassed[1] = null;
  } else {
    const rCand = candidateMinor / candidateMajor;
    const rSeed = Number(seed.pcaMinor || 0) / seedMajor;
    result.rCand = rCand;
    result.rSeed = rSeed;
    if (rSeed < 0.15) {
      result.rSegment = "elongated";
      result.layerPassed[1] = rCand < 0.25;
    } else {
      const ratioC = rCand / rSeed;
      result.ratioC = ratioC;
      if (rSeed < 0.6) {
        result.rSegment = "mid";
        result.layerPassed[1] = ratioC >= 0.59988 && ratioC <= 1.667;
      } else {
        result.rSegment = "compact";
        result.layerPassed[1] = ratioC >= 0.69979 && ratioC <= 1.429;
      }
    }
    if (!result.layerPassed[1]) return result;
  }
  const seedCompactness = Number(seed.compactness || 0);
  if (candidateArea >= 200 && seed.compactness != null && seedCompactness !== 0) {
    const compactnessRatio = candidateCompactness / seedCompactness;
    result.ratioC = compactnessRatio;
    result.layerPassed[2] = compactnessRatio >= 0.4 && compactnessRatio <= 2.5;
    if (!result.layerPassed[2]) return result;
  }
  result.passed = true;
  return result;
}

/**
 * 对二值候选掩码执行三层形状门控检测。
 * @param {Uint8Array|Uint8ClampedArray} mask 二值候选掩码
 * @param {number} width 掩码宽度
 * @param {number} height 掩码高度
 * @param {{area:number,pcaMajor:number,pcaMinor:number,compactness?:number|null}|null} [seed=null] 种子形状统计
 * @returns {ReturnType<typeof compareReferenceShapeStats>} 门控判定结果
 */
export function checkShapeMatch(mask, width, height, seed = null) {
  const pixelCount = width * height;
  if (width <= 0 || height <= 0 || !mask || mask.length !== pixelCount) {
    return compareReferenceShapeStats({ area: 0, majorLength: 0, minorLength: 0 }, seed);
  }
  if (!seed) return compareReferenceShapeStats(null, null);
  let area = 0;
  let sumX = 0;
  let sumY = 0;
  let perimeter = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      if (!mask[index]) continue;
      area += 1;
      sumX += x;
      sumY += y;
      if (x === 0 || !mask[index - 1]) perimeter += 1;
      if (x + 1 === width || !mask[index + 1]) perimeter += 1;
      if (y === 0 || !mask[index - width]) perimeter += 1;
      if (y + 1 === height || !mask[index + width]) perimeter += 1;
    }
  }
  const frame = area >= 3 ? computeLocalFrame(mask, width, height) : null;
  const compactness = area > 0 && perimeter > 0 ? (perimeter * perimeter) / (REFERENCE_FOUR_PI * area) : 0;
  return compareReferenceShapeStats(
    {
      area,
      majorLength: frame?.majorLen || 0,
      minorLength: frame?.minorLen || 0,
      compactness,
      perimeter,
      sumX,
      sumY,
    },
    seed,
  );
}

/** 别名导出：兼容主项目 `checkReferenceShapeMatch` 命名。 */
export const checkReferenceShapeMatch = checkShapeMatch;

/**
 * 从 RGBA 图像提取整体可见主体的 PCA 形状描述符。
 * @param {Uint8ClampedArray|Uint8Array} data RGBA 像素数据
 * @param {number} width 图像宽度
 * @param {number} height 图像高度
 * @param {{alphaThreshold?:number}} [options] 选项
 * @returns {object|null} 形状描述符
 */
export function createShapeDescriptor(data, width, height, options = {}) {
  const alphaThreshold = clamp(options.alphaThreshold ?? 32, 0, 255);
  let area = 0;
  let sumX = 0;
  let sumY = 0;
  const visible = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      const alpha = data[index * 4 + 3];
      if (alpha <= alphaThreshold) continue;
      visible[index] = 1;
      area += 1;
      sumX += x;
      sumY += y;
    }
  }
  return describeVisiblePixels(visible, width, height, area, sumX, sumY);
}

/**
 * 提取按面积降序排列的 Alpha 连通区域形状候选列表。
 * @param {Uint8ClampedArray|Uint8Array} data RGBA 像素数据
 * @param {number} width 图像宽度
 * @param {number} height 图像高度
 * @param {{alphaThreshold?:number,minimumArea?:number,maximumCandidates?:number}} [options] 候选提取选项
 * @returns {Array<object>} 形状描述符列表
 */
export function createShapeCandidates(data, width, height, options = {}) {
  const alphaThreshold = clamp(options.alphaThreshold ?? 32, 0, 255);
  const minimumArea = Math.max(16, Number(options.minimumArea || 16));
  const maximumCandidates = Math.max(1, Math.min(16, Number(options.maximumCandidates || 8)));
  const pixelCount = width * height;
  const visited = new Uint8Array(pixelCount);
  const queue = new Int32Array(pixelCount);
  const components = [];
  for (let start = 0; start < pixelCount; start += 1) {
    if (visited[start] || data[start * 4 + 3] <= alphaThreshold) continue;
    let head = 0;
    let tail = 1;
    let area = 0;
    let sumX = 0;
    let sumY = 0;
    let minimumX = width;
    let maximumX = -1;
    let minimumY = height;
    let maximumY = -1;
    let perimeter = 0;
    const component = [];
    queue[0] = start;
    visited[start] = 1;
    while (head < tail) {
      const index = queue[head];
      head += 1;
      component.push(index);
      area += 1;
      const x = index % width;
      const y = Math.floor(index / width);
      sumX += x;
      sumY += y;
      minimumX = Math.min(minimumX, x);
      maximumX = Math.max(maximumX, x);
      minimumY = Math.min(minimumY, y);
      maximumY = Math.max(maximumY, y);
      const neighbors = [
        x > 0 ? index - 1 : -1,
        x + 1 < width ? index + 1 : -1,
        y > 0 ? index - width : -1,
        y + 1 < height ? index + width : -1,
      ];
      for (const neighbor of neighbors) {
        if (neighbor < 0 || data[neighbor * 4 + 3] <= alphaThreshold) {
          perimeter += 1;
          continue;
        }
        if (visited[neighbor]) continue;
        visited[neighbor] = 1;
        queue[tail] = neighbor;
        tail += 1;
      }
    }
    if (area < minimumArea) continue;
    components.push({
      pixels: component,
      area,
      sumX,
      sumY,
      minimumX,
      maximumX,
      minimumY,
      maximumY,
      perimeter,
    });
  }
  return components
    .sort((left, right) => right.area - left.area)
    .slice(0, maximumCandidates)
    .map((component) => describeConnectedComponent(component, width, height))
    .filter(Boolean);
}

/**
 * 评估两个形状描述符是否属于同一动画主体，并输出连续对数相似度得分（0..1）。
 * @param {object|null} source 源描述符
 * @param {object|null} target 目标描述符
 * @param {object} [options] 容差覆盖选项
 * @returns {{accepted:boolean,score:number,areaRatio:number,aspectRatio:number,compactnessRatio:number,referenceMatch?:object}}
 */
export function compareShapeDescriptors(source, target, options = {}) {
  if (!source || !target) {
    return {
      accepted: false,
      score: 0,
      areaRatio: 0,
      aspectRatio: 0,
      compactnessRatio: 0,
    };
  }
  const referenceMatch = compareReferenceShapeStats(target, {
    area: source.area,
    pcaMajor: source.majorLength,
    pcaMinor: source.minorLength,
    compactness: source.compactness,
  });
  const areaRatio = target.area / source.area;
  const aspectRatio = target.aspectRatio / source.aspectRatio;
  const compactnessRatio = target.compactness / source.compactness;
  const accepted =
    referenceMatch.passed &&
    areaRatio >= Number(options.areaMinimum ?? 0) &&
    areaRatio <= Number(options.areaMaximum ?? Number.POSITIVE_INFINITY) &&
    aspectRatio >= Number(options.aspectMinimum ?? 0) &&
    aspectRatio <= Number(options.aspectMaximum ?? Number.POSITIVE_INFINITY) &&
    compactnessRatio >= Number(options.compactnessMinimum ?? 0) &&
    compactnessRatio <= Number(options.compactnessMaximum ?? Number.POSITIVE_INFINITY);
  const logarithmicError =
    Math.abs(Math.log(Math.max(0.001, areaRatio))) +
    Math.abs(Math.log(Math.max(0.001, aspectRatio))) +
    Math.abs(Math.log(Math.max(0.001, compactnessRatio))) * 0.5;
  return {
    accepted,
    score: clamp(1 - logarithmicError / 2.5, 0, 1),
    areaRatio,
    aspectRatio,
    compactnessRatio,
    referenceMatch,
  };
}

/**
 * 创建跨帧顺序追踪的可变状态（维护最近 3 帧位移与连续失败计数）。
 * @param {object} descriptor 初始源帧描述符
 * @returns {{lastDescriptor:object,lastSuccessCenter:{x:number,y:number},recentDeltas:Array<{x:number,y:number}>,failureStreak:number}}
 */
export function createTrackingState(descriptor) {
  return {
    lastDescriptor: descriptor,
    lastSuccessCenter: { ...descriptor.center },
    recentDeltas: [],
    failureStreak: 0,
  };
}

/**
 * 基于最近 3 帧成功位移均值预测下一帧质心位置。
 * @param {object} state 追踪状态
 * @param {number} [steps=1] 向前预测的帧数（默认为 1）
 * @returns {{x:number,y:number}} 预测质心
 */
export function predictTrackingCenter(state, steps = 1) {
  const deltas = Array.isArray(state?.recentDeltas) ? state.recentDeltas.slice(-3) : [];
  if (!deltas.length) return { ...state.lastSuccessCenter };
  const average = deltas.reduce(
    (sum, delta) => ({
      x: sum.x + delta.x,
      y: sum.y + delta.y,
    }),
    { x: 0, y: 0 },
  );
  return {
    x: state.lastSuccessCenter.x + (average.x / deltas.length) * steps,
    y: state.lastSuccessCenter.y + (average.y / deltas.length) * steps,
  };
}


export function alignTrackingDescriptor(reference, candidate) {
  if (!reference?.majorAxis || !candidate?.majorAxis) return candidate;
  const aligned = {
    ...candidate,
    majorAxis: { ...candidate.majorAxis },
    minorAxis: { ...candidate.minorAxis },
  };
  if (candidate.isotropic && reference.majorAxis && reference.minorAxis) {
    aligned.majorAxis = { ...reference.majorAxis };
    aligned.minorAxis = { ...reference.minorAxis };
    aligned.angle = Number(reference.angle || 0);
    return aligned;
  }
  const directionDot =
    aligned.majorAxis.x * reference.majorAxis.x + aligned.majorAxis.y * reference.majorAxis.y;
  if (directionDot >= 0) return aligned;
  aligned.majorAxis.x *= -1;
  aligned.majorAxis.y *= -1;
  aligned.minorAxis.x *= -1;
  aligned.minorAxis.y *= -1;
  aligned.angle = Math.atan2(aligned.majorAxis.y, aligned.majorAxis.x);
  return aligned;
}

/**
 * 多级重捕放宽门控：在连续丢失多帧后放宽面积/长宽比/紧凑度范围，同时拒绝微小碎片与背景干扰。
 * @param {ReturnType<typeof compareShapeDescriptors>} comparison 与上一成功帧对比结果
 * @param {ReturnType<typeof compareShapeDescriptors>} sourceComparison 与最初源帧对比结果
 * @returns {boolean} 是否允许重捕
 */
export function isPlausibleReacquisition(comparison, sourceComparison) {
  const candidates = [comparison, sourceComparison];
  return candidates.some(
    (result) =>
      result.score >= 0.24 &&
      result.areaRatio >= 0.35 &&
      result.areaRatio <= 2.85 &&
      result.aspectRatio >= 0.25 &&
      result.aspectRatio <= 4 &&
      result.compactnessRatio >= 0.2 &&
      result.compactnessRatio <= 5,
  );
}

/**
 * 结合形状相似度与 3 帧运动预测选择最佳目标形状候选，并支持 0..3 级多级重捕。
 * @param {object} sourceDescriptor 原始源帧描述符
 * @param {Array<object>} candidates 目标帧形状候选列表
 * @param {object} state 连续追踪状态
 * @returns {{candidate:object,score:number,strictMode:boolean,reacquisitionLevel:number}|null}
 */
export function selectTrackedCandidate(sourceDescriptor, candidates, state) {
  if (!sourceDescriptor || !Array.isArray(candidates) || !candidates.length || !state) return null;
  const reacquisitionLevel = Math.min(3, Math.floor(state.failureStreak / 2));
  const predictedCenter = predictTrackingCenter(state, state.failureStreak + 1);
  const reference = state.lastDescriptor || sourceDescriptor;
  const searchRadius = Math.max(
    60 + reacquisitionLevel * 36,
    reference.majorLength * (5 + reacquisitionLevel * 1.5),
  );
  let best = null;
  const candidateLimit = reacquisitionLevel ? 16 : 8;
  for (const rawCandidate of candidates.slice(0, candidateLimit)) {
    const candidate = alignTrackingDescriptor(reference, rawCandidate);
    const comparison = compareShapeDescriptors(reference, candidate);
    const motionDistance = Math.hypot(
      candidate.center.x - predictedCenter.x,
      candidate.center.y - predictedCenter.y,
    );
    if (motionDistance > searchRadius) continue;
    const motionScore = clamp(1 - motionDistance / searchRadius, 0, 1);
    const sourceComparison = compareShapeDescriptors(sourceDescriptor, candidate);
    const accepted =
      comparison.accepted ||
      (reacquisitionLevel >= 1 && sourceComparison.accepted) ||
      (reacquisitionLevel >= 2 && isPlausibleReacquisition(comparison, sourceComparison));
    if (!accepted) continue;
    const score = comparison.score * 0.4 + sourceComparison.score * 0.25 + motionScore * 0.35;
    if (!best || score > best.score) {
      best = {
        candidate,
        score,
        strictMode: false,
        reacquisitionLevel,
      };
    }
  }
  return best;
}

/**
 * 记录一次成功或失败的追踪步进，更新最近 3 帧位移队列或连续失败计数。
 * @param {object} state 可变追踪状态
 * @param {object|null} descriptor 成功匹配的描述符，失败时传 null
 * @returns {object} 更新后的追踪状态
 */
export function advanceTrackingState(state, descriptor) {
  if (!descriptor) {
    state.failureStreak += 1;
    return state;
  }
  const delta = {
    x: descriptor.center.x - state.lastSuccessCenter.x,
    y: descriptor.center.y - state.lastSuccessCenter.y,
  };
  state.recentDeltas.push(delta);
  if (state.recentDeltas.length > 3) state.recentDeltas.shift();
  state.lastSuccessCenter = { ...descriptor.center };
  state.lastDescriptor = descriptor;
  state.failureStreak = 0;
  return state;
}

/**
 * 在指定圆形半径内搜索最接近目标颜色的像素（色距优先，空间距离平方打破平局）。
 * @param {Uint8ClampedArray|Uint8Array} data RGBA 像素数据
 * @param {number} width 图像宽度
 * @param {number} height 图像高度
 * @param {{r:number,g:number,b:number,a?:number}} targetColor 参考颜色
 * @param {{x:number,y:number}} center 搜索中心
 * @param {number} radius 搜索半径（像素）
 * @returns {{x:number,y:number,dist:number,newSeedColor:[number,number,number,number]}|null}
 */
export function findNearestColorInRadius(data, width, height, targetColor, center, radius) {
  const pixelCount = width * height;
  if (width <= 0 || height <= 0 || !data || data.length !== pixelCount * 4) return null;
  const safeRadius = Math.trunc(radius);
  if (safeRadius < 0) return null;
  const centerX = Math.round(center?.x);
  const centerY = Math.round(center?.y);
  const hasAlpha = targetColor.a != null && (targetColor.a & 255) < 255;
  const targetAlpha = hasAlpha ? targetColor.a & 255 : 0;
  const colorDistanceSquared = (pixel) => {
    const offset = pixel * 4;
    const deltaRed = data[offset] - (targetColor.r & 255);
    const deltaGreen = data[offset + 1] - (targetColor.g & 255);
    const deltaBlue = data[offset + 2] - (targetColor.b & 255);
    const deltaAlpha = hasAlpha ? data[offset + 3] - targetAlpha : 0;
    return deltaRed * deltaRed + deltaGreen * deltaGreen + deltaBlue * deltaBlue + deltaAlpha * deltaAlpha;
  };
  if (centerX >= 0 && centerX < width && centerY >= 0 && centerY < height) {
    const centerIndex = centerY * width + centerX;
    if (colorDistanceSquared(centerIndex) === 0) {
      const offset = centerIndex * 4;
      return {
        x: centerX,
        y: centerY,
        dist: 0,
        newSeedColor: [data[offset], data[offset + 1], data[offset + 2], data[offset + 3]],
      };
    }
  }
  const minimumX = Math.max(centerX - safeRadius, 0);
  const maximumX = Math.min(centerX + safeRadius, width - 1);
  const minimumY = Math.max(centerY - safeRadius, 0);
  const maximumY = Math.min(centerY + safeRadius, height - 1);
  if (minimumX > maximumX || minimumY > maximumY) return null;
  const radiusSquared = safeRadius * safeRadius;
  let bestPixel = -1;
  let bestColorDistance = Number.MAX_SAFE_INTEGER;
  let bestSpatialDistance = Number.MAX_SAFE_INTEGER;
  for (let y = minimumY; y <= maximumY; y += 1) {
    const deltaY = y - centerY;
    if (deltaY * deltaY > radiusSquared) continue;
    for (let x = minimumX; x <= maximumX; x += 1) {
      const deltaX = x - centerX;
      const spatialDistance = deltaX * deltaX + deltaY * deltaY;
      if (spatialDistance > radiusSquared) continue;
      const pixel = y * width + x;
      const candidateDistance = colorDistanceSquared(pixel);
      if (
        candidateDistance > bestColorDistance ||
        (candidateDistance === bestColorDistance && spatialDistance >= bestSpatialDistance)
      ) {
        continue;
      }
      bestPixel = pixel;
      bestColorDistance = candidateDistance;
      bestSpatialDistance = spatialDistance;
    }
  }
  if (bestPixel < 0) return null;
  const offset = bestPixel * 4;
  return {
    x: bestPixel % width,
    y: Math.floor(bestPixel / width),
    dist: Math.sqrt(bestColorDistance),
    newSeedColor: [data[offset], data[offset + 1], data[offset + 2], data[offset + 3]],
  };
}

/** 别名导出：兼容主项目 `findReferenceNearestColorInRadius` 命名。 */
export const findReferenceNearestColorInRadius = findNearestColorInRadius;

/**
 * 在预测点附近半径（默认 15px）内重新采样最接近的同色值。
 * @param {Uint8ClampedArray|Uint8Array} data RGBA 像素数据
 * @param {number} width 图像宽度
 * @param {number} height 图像高度
 * @param {{r:number,g:number,b:number,a?:number}} targetColor 源帧采样颜色
 * @param {{x:number,y:number}} center 预测落点
 * @param {number} [radius=15] 搜索半径
 * @returns {{r:number,g:number,b:number,a?:number}} 重采样颜色
 */
export function sampleMatchingColor(data, width, height, targetColor, center, radius = 15) {
  const match = findNearestColorInRadius(data, width, height, targetColor, center, radius);
  if (!match) return { ...targetColor };
  return {
    r: match.newSeedColor[0],
    g: match.newSeedColor[1],
    b: match.newSeedColor[2],
    ...(targetColor.a == null ? {} : { a: match.newSeedColor[3] }),
  };
}

/**
 * 截取局部锚点周围的紧凑 RGBA 模板（半径限制在 5..14px）。
 * @param {Uint8ClampedArray|Uint8Array} data 源图像 RGBA 像素
 * @param {number} width 源图像宽度
 * @param {number} height 源图像高度
 * @param {{x:number,y:number}} point 源锚点坐标
 * @param {{radius?:number}} [options] 模板选项
 * @returns {{point:{x:number,y:number},sourceWidth:number,sourceHeight:number,radius:number,size:number,data:Uint8ClampedArray,valid:Uint8Array}|null}
 */
export function createLocalAnchor(data, width, height, point, options = {}) {
  if (!data || data.length !== width * height * 4 || width <= 0 || height <= 0) return null;
  if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return null;
  const radius = Math.round(clamp(options.radius ?? Math.round(Math.min(width, height) * 0.0125), 5, 14));
  const size = radius * 2 + 1;
  const pixels = new Uint8ClampedArray(size * size * 4);
  const valid = new Uint8Array(size * size);
  for (let localY = -radius; localY <= radius; localY += 1) {
    for (let localX = -radius; localX <= radius; localX += 1) {
      const patchIndex = (localY + radius) * size + localX + radius;
      const sourceOffset = pixelOffset(width, height, point.x + localX, point.y + localY);
      if (sourceOffset < 0) continue;
      valid[patchIndex] = 1;
      pixels.set(data.subarray(sourceOffset, sourceOffset + 4), patchIndex * 4);
    }
  }
  return {
    point: { x: Number(point.x), y: Number(point.y) },
    sourceWidth: width,
    sourceHeight: height,
    radius,
    size,
    data: pixels,
    valid,
  };
}

/**
 * 计算候选点与局部模板之间的归一化误差（alpha*0.62 + color*0.38）。
 * @param {ReturnType<typeof createLocalAnchor>} anchor 局部锚点模板
 * @param {Uint8ClampedArray|Uint8Array} targetData 目标图像 RGBA 像素
 * @param {number} targetWidth 目标图像宽度
 * @param {number} targetHeight 目标图像高度
 * @param {{x:number,y:number}} candidate 候选落点
 * @param {number} sampleStep 采样步长
 * @returns {number} 归一化误差（越小越好）
 */
export function localAnchorError(anchor, targetData, targetWidth, targetHeight, candidate, sampleStep) {
  const scaleX = targetWidth / Math.max(1, anchor.sourceWidth);
  const scaleY = targetHeight / Math.max(1, anchor.sourceHeight);
  let weightedError = 0;
  let totalWeight = 0;
  for (let localY = -anchor.radius; localY <= anchor.radius; localY += sampleStep) {
    for (let localX = -anchor.radius; localX <= anchor.radius; localX += sampleStep) {
      const patchIndex = (localY + anchor.radius) * anchor.size + localX + anchor.radius;
      if (!anchor.valid[patchIndex]) continue;
      const targetOffset = pixelOffset(
        targetWidth,
        targetHeight,
        candidate.x + localX * scaleX,
        candidate.y + localY * scaleY,
      );
      if (targetOffset < 0) {
        weightedError += 1.25;
        totalWeight += 1;
        continue;
      }
      const sourceOffset = patchIndex * 4;
      const sourceAlpha = anchor.data[sourceOffset + 3];
      const targetAlpha = targetData[targetOffset + 3];
      const alphaError = Math.abs(sourceAlpha - targetAlpha) / 255;
      const colorVisible = Math.max(sourceAlpha, targetAlpha) > 24;
      const colorError = colorVisible
        ? (Math.abs(anchor.data[sourceOffset] - targetData[targetOffset]) +
            Math.abs(anchor.data[sourceOffset + 1] - targetData[targetOffset + 1]) +
            Math.abs(anchor.data[sourceOffset + 2] - targetData[targetOffset + 2])) /
          765
        : 0;
      const alphaWeight = colorVisible ? 0.62 : 1;
      const colorWeight = colorVisible ? 0.38 : 0;
      weightedError += alphaError * alphaWeight + colorError * colorWeight;
      totalWeight += 1;
    }
  }
  return totalWeight ? weightedError / totalWeight : Number.POSITIVE_INFINITY;
}

/**
 * 在粗预测位置周围进行由粗到细搜索定位局部锚点，并校验中心透明拓扑一致性与歧义余量。
 * @param {ReturnType<typeof createLocalAnchor>} anchor 源帧局部模板
 * @param {Uint8ClampedArray|Uint8Array} targetData 目标帧 RGBA 像素
 * @param {number} targetWidth 目标帧宽度
 * @param {number} targetHeight 目标帧高度
 * @param {{x:number,y:number}} predictedPoint 粗预测坐标
 * @param {{searchRadius?:number,maximumError?:number,minimumMargin?:number}} [options] 搜索门控选项
 * @returns {{point:{x:number,y:number},matched:boolean,error:number,confidence:number,margin:number,searchRadius:number}|null}
 */
export function trackLocalAnchor(
  anchor,
  targetData,
  targetWidth,
  targetHeight,
  predictedPoint,
  options = {},
) {
  if (!anchor || !targetData || targetData.length !== targetWidth * targetHeight * 4) return null;
  if (!Number.isFinite(predictedPoint?.x) || !Number.isFinite(predictedPoint?.y)) return null;
  const searchRadius = Math.round(
    clamp(options.searchRadius ?? Math.min(targetWidth, targetHeight) * 0.1, 24, 96),
  );
  const maximumError = clamp(options.maximumError ?? 0.34, 0.05, 1);
  const minimumMargin = clamp(options.minimumMargin ?? 0.008, 0, 0.25);
  const centerPatchIndex = (anchor.radius * anchor.size + anchor.radius) * 4;
  const sourceTransparent = anchor.data[centerPatchIndex + 3] <= 24;
  const coarseStep = searchRadius >= 48 ? 3 : 2;
  const candidates = [];
  const predictedX = clamp(predictedPoint.x, 0, targetWidth - 1);
  const predictedY = clamp(predictedPoint.y, 0, targetHeight - 1);
  const evaluate = (x, y, sampleStep) => {
    const targetOffset = pixelOffset(targetWidth, targetHeight, x, y);
    if (targetOffset < 0) return;
    const targetTransparent = targetData[targetOffset + 3] <= 24;
    if (sourceTransparent !== targetTransparent) return;
    const textureError = localAnchorError(
      anchor,
      targetData,
      targetWidth,
      targetHeight,
      { x, y },
      sampleStep,
    );
    const spatialPenalty = (Math.hypot(x - predictedX, y - predictedY) / Math.max(1, searchRadius)) * 0.045;
    candidates.push({ x, y, error: textureError + spatialPenalty });
  };
  for (let y = Math.round(predictedY - searchRadius); y <= predictedY + searchRadius; y += coarseStep) {
    for (let x = Math.round(predictedX - searchRadius); x <= predictedX + searchRadius; x += coarseStep) {
      if (Math.hypot(x - predictedX, y - predictedY) > searchRadius) continue;
      evaluate(x, y, 3);
    }
  }
  if (!candidates.length) return null;
  candidates.sort((left, right) => left.error - right.error);
  const coarseBest = candidates[0];
  const refined = [];
  for (let y = coarseBest.y - coarseStep * 2; y <= coarseBest.y + coarseStep * 2; y += 1) {
    for (let x = coarseBest.x - coarseStep * 2; x <= coarseBest.x + coarseStep * 2; x += 1) {
      const targetOffset = pixelOffset(targetWidth, targetHeight, x, y);
      if (targetOffset < 0) continue;
      const targetTransparent = targetData[targetOffset + 3] <= 24;
      if (sourceTransparent !== targetTransparent) continue;
      const textureError = localAnchorError(anchor, targetData, targetWidth, targetHeight, { x, y }, 1);
      const spatialPenalty = (Math.hypot(x - predictedX, y - predictedY) / Math.max(1, searchRadius)) * 0.045;
      refined.push({ x, y, error: textureError + spatialPenalty });
    }
  }
  refined.sort((left, right) => left.error - right.error);
  const best = refined[0] || coarseBest;
  const ambiguityDistance = Math.max(3, anchor.radius * 0.75);
  const alternate = candidates.find(
    (candidate) => Math.hypot(candidate.x - best.x, candidate.y - best.y) >= ambiguityDistance,
  );
  const margin = alternate ? Math.max(0, alternate.error - best.error) : 1;
  const matched =
    best.error <= maximumError &&
    (margin >= minimumMargin || best.error <= Math.min(0.08, maximumError * 0.35));
  return {
    point: { x: best.x, y: best.y },
    matched,
    error: best.error,
    confidence: clamp(1 - best.error / maximumError, 0, 1),
    margin,
    searchRadius,
  };
}

/**
 * 测量种子点所在的同色/同透明连通区域拓扑信息（面积、质心、包围盒与是否触及画布边界）。
 * @param {Uint8ClampedArray|Uint8Array} data RGBA 像素数据
 * @param {number} width 图像宽度
 * @param {number} height 图像高度
 * @param {{x:number,y:number}} point 种子点
 * @param {{sourceColor?:{r:number,g:number,b:number,a?:number},tolerance?:number,maximumPixels?:number}} [options] 选项
 * @returns {{count:number,touchesBoundary:boolean,truncated:boolean,imageWidth:number,imageHeight:number,center:{x:number,y:number},bounds:{x1:number,y1:number,x2:number,y2:number}}|null}
 */
export function measureConnectedRegion(data, width, height, point, options = {}) {
  if (!data || data.length !== width * height * 4 || width <= 0 || height <= 0) return null;
  const seedX = Math.round(clamp(point?.x, 0, width - 1));
  const seedY = Math.round(clamp(point?.y, 0, height - 1));
  const seedOffset = (seedY * width + seedX) * 4;
  const sampled = options.sourceColor || {
    r: data[seedOffset],
    g: data[seedOffset + 1],
    b: data[seedOffset + 2],
    a: data[seedOffset + 3],
  };
  const tolerance = clamp(options.tolerance ?? 18, 0, 100);
  const alphaTolerance = Math.max(12, Math.round(tolerance * 2.55));
  const maximumPixels = Math.max(1, Math.round(options.maximumPixels ?? width * height));
  const matches = (index) => {
    const offset = index * 4;
    const alpha = data[offset + 3];
    if (Number(sampled.a ?? 255) <= 16) return alpha <= Math.max(16, alphaTolerance);
    const colorDistance = Math.hypot(
      data[offset] - sampled.r,
      data[offset + 1] - sampled.g,
      data[offset + 2] - sampled.b,
    );
    return Math.abs(alpha - Number(sampled.a ?? 255)) <= alphaTolerance && colorDistance <= tolerance;
  };
  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 1;
  let count = 0;
  let touchesBoundary = false;
  let minimumX = seedX;
  let maximumX = seedX;
  let minimumY = seedY;
  let maximumY = seedY;
  let sumX = 0;
  let sumY = 0;
  queue[0] = seedY * width + seedX;
  visited[queue[0]] = 1;
  while (head < tail) {
    const index = queue[head];
    head += 1;
    if (!matches(index)) continue;
    const x = index % width;
    const y = Math.floor(index / width);
    count += 1;
    sumX += x;
    sumY += y;
    minimumX = Math.min(minimumX, x);
    maximumX = Math.max(maximumX, x);
    minimumY = Math.min(minimumY, y);
    maximumY = Math.max(maximumY, y);
    touchesBoundary ||= x === 0 || y === 0 || x + 1 === width || y + 1 === height;
    if (count >= maximumPixels) {
      return {
        count,
        touchesBoundary,
        truncated: head < tail,
        imageWidth: width,
        imageHeight: height,
        center: { x: sumX / count, y: sumY / count },
        bounds: { x1: minimumX, y1: minimumY, x2: maximumX, y2: maximumY },
      };
    }
    const neighbors = [
      x > 0 ? index - 1 : -1,
      x + 1 < width ? index + 1 : -1,
      y > 0 ? index - width : -1,
      y + 1 < height ? index + width : -1,
    ];
    for (const neighbor of neighbors) {
      if (neighbor < 0 || visited[neighbor]) continue;
      visited[neighbor] = 1;
      queue[tail] = neighbor;
      tail += 1;
    }
  }
  return {
    count,
    touchesBoundary,
    truncated: false,
    imageWidth: width,
    imageHeight: height,
    center: { x: sumX / Math.max(1, count), y: sumY / Math.max(1, count) },
    bounds: { x1: minimumX, y1: minimumY, x2: maximumX, y2: maximumY },
  };
}

/**
 * 在目标帧中搜索与源封闭透明空洞拓扑匹配的对应封闭空洞区域。
 * @param {Uint8ClampedArray|Uint8Array} data 目标帧 RGBA 像素
 * @param {number} width 目标帧宽度
 * @param {number} height 目标帧高度
 * @param {ReturnType<typeof measureConnectedRegion>} sourceRegion 源帧连通区域
 * @param {{x:number,y:number}} predictedPoint 预测目标坐标
 * @param {{tolerance?:number,searchRadius?:number}} [options] 匹配选项
 * @returns {{point:{x:number,y:number},region:ReturnType<typeof measureConnectedRegion>,score:number,confidence:number}|null}
 */
export function findMatchingTransparentRegion(
  data,
  width,
  height,
  sourceRegion,
  predictedPoint,
  options = {},
) {
  if (!data || data.length !== width * height * 4 || !sourceRegion?.count) return null;
  if (sourceRegion.touchesBoundary || sourceRegion.truncated) return null;
  const alphaThreshold = Math.max(16, Math.round(clamp(options.tolerance ?? 18, 0, 100) * 2.55));
  const searchRadius = clamp(options.searchRadius ?? Math.min(width, height) * 0.2, 48, 180);
  const predictedX = clamp(predictedPoint?.x, 0, width - 1);
  const predictedY = clamp(predictedPoint?.y, 0, height - 1);
  const sourceImageArea = Math.max(
    1,
    Number(sourceRegion.imageWidth || width) * Number(sourceRegion.imageHeight || height),
  );
  const expectedCount = (sourceRegion.count * (width * height)) / sourceImageArea;
  const sourceBoundsWidth = Math.max(1, sourceRegion.bounds.x2 - sourceRegion.bounds.x1 + 1);
  const sourceBoundsHeight = Math.max(1, sourceRegion.bounds.y2 - sourceRegion.bounds.y1 + 1);
  const sourceAspect = sourceBoundsWidth / sourceBoundsHeight;
  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let best = null;
  for (let start = 0; start < width * height; start += 1) {
    if (visited[start] || data[start * 4 + 3] > alphaThreshold) continue;
    let head = 0;
    let tail = 1;
    let count = 0;
    let touchesBoundary = false;
    let minimumX = width;
    let maximumX = 0;
    let minimumY = height;
    let maximumY = 0;
    let sumX = 0;
    let sumY = 0;
    let nearestPoint = null;
    let nearestDistance = Number.POSITIVE_INFINITY;
    queue[0] = start;
    visited[start] = 1;
    while (head < tail) {
      const index = queue[head];
      head += 1;
      const x = index % width;
      const y = Math.floor(index / width);
      count += 1;
      sumX += x;
      sumY += y;
      minimumX = Math.min(minimumX, x);
      maximumX = Math.max(maximumX, x);
      minimumY = Math.min(minimumY, y);
      maximumY = Math.max(maximumY, y);
      touchesBoundary ||= x === 0 || y === 0 || x + 1 === width || y + 1 === height;
      const distance = Math.hypot(x - predictedX, y - predictedY);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearestPoint = { x, y };
      }
      const neighbors = [
        x > 0 ? index - 1 : -1,
        x + 1 < width ? index + 1 : -1,
        y > 0 ? index - width : -1,
        y + 1 < height ? index + width : -1,
      ];
      for (const neighbor of neighbors) {
        if (neighbor < 0 || visited[neighbor] || data[neighbor * 4 + 3] > alphaThreshold) {
          continue;
        }
        visited[neighbor] = 1;
        queue[tail] = neighbor;
        tail += 1;
      }
    }
    if (touchesBoundary || count < 4 || nearestDistance > searchRadius) continue;
    const areaRatio = count / Math.max(1, expectedCount);
    if (areaRatio < 0.05 || areaRatio > 12) continue;
    const targetAspect = Math.max(1, maximumX - minimumX + 1) / Math.max(1, maximumY - minimumY + 1);
    const aspectError = Math.abs(Math.log(Math.max(0.001, targetAspect / sourceAspect)));
    if (aspectError > 2.5) continue;
    const areaError = Math.abs(Math.log(Math.max(0.001, areaRatio)));
    const score = (nearestDistance / searchRadius) * 0.55 + areaError * 0.3 + aspectError * 0.15;
    if (best && score >= best.score) continue;
    best = {
      point: nearestPoint,
      region: {
        count,
        touchesBoundary: false,
        truncated: false,
        imageWidth: width,
        imageHeight: height,
        center: { x: sumX / count, y: sumY / count },
        bounds: { x1: minimumX, y1: minimumY, x2: maximumX, y2: maximumY },
      },
      score,
      confidence: clamp(1 - score / 2.5, 0, 1),
    };
  }
  return best;
}

/**
 * 拓扑守卫：拒绝发生边界泄漏或面积剧烈膨胀/坍缩的连通区域传播。
 * @param {ReturnType<typeof measureConnectedRegion>} sourceRegion 源区域
 * @param {ReturnType<typeof measureConnectedRegion>} targetRegion 目标区域
 * @returns {{accepted:boolean,reason:"ok"|"missing"|"boundary"|"size"}} 守卫判定结果
 */
export function compareConnectedRegions(sourceRegion, targetRegion) {
  if (!sourceRegion || !targetRegion || !sourceRegion.count || !targetRegion.count) {
    return { accepted: false, reason: "missing" };
  }
  if (!sourceRegion.touchesBoundary && targetRegion.touchesBoundary) {
    return { accepted: false, reason: "boundary" };
  }
  const maximumCount = Math.max(sourceRegion.count * 6, sourceRegion.count + 256);
  const minimumCount = Math.max(1, Math.floor(sourceRegion.count * 0.08));
  if (targetRegion.truncated || targetRegion.count > maximumCount || targetRegion.count < minimumCount) {
    return { accepted: false, reason: "size" };
  }
  return { accepted: true, reason: "ok" };
}

function flipDescriptorOrientation(descriptor) {
  if (!descriptor) return descriptor;
  return {
    ...descriptor,
    majorAxis: { x: -descriptor.majorAxis.x, y: -descriptor.majorAxis.y },
    minorAxis: { x: -descriptor.minorAxis.x, y: -descriptor.minorAxis.y },
    angle: Math.atan2(-descriptor.majorAxis.y, -descriptor.majorAxis.x),
  };
}

function mappedLocalPatchError(
  sourceData,
  sw,
  sh,
  targetData,
  tw,
  th,
  sourceDesc,
  targetDesc,
  ax,
  ay,
  radius = 4,
) {
  let weightedError = 0;
  let totalWeight = 0;
  for (let dy = -radius; dy <= radius; dy += 2) {
    for (let dx = -radius; dx <= radius; dx += 2) {
      const sx = ax + dx;
      const sy = ay + dy;
      if (sx < 0 || sx >= sw || sy < 0 || sy >= sh) continue;
      const srcOff = (sy * sw + sx) * 4;
      const mapped = mapPoint({ x: sx, y: sy }, sourceDesc, targetDesc);
      const tx = Math.round(mapped.x);
      const ty = Math.round(mapped.y);
      if (tx < 0 || tx >= tw || ty < 0 || ty >= th) {
        weightedError += 1.25;
        totalWeight += 1;
        continue;
      }
      const dstOff = (ty * tw + tx) * 4;
      const srcA = sourceData[srcOff + 3];
      const dstA = targetData[dstOff + 3];
      const alphaError = Math.abs(srcA - dstA) / 255;
      const colorVisible = Math.max(srcA, dstA) > 24;
      const colorError = colorVisible
        ? (Math.abs(sourceData[srcOff] - targetData[dstOff]) +
            Math.abs(sourceData[srcOff + 1] - targetData[dstOff + 1]) +
            Math.abs(sourceData[srcOff + 2] - targetData[dstOff + 2])) /
          765
        : 0;
      const alphaWeight = colorVisible ? 0.62 : 1;
      const colorWeight = colorVisible ? 0.38 : 0;
      weightedError += alphaError * alphaWeight + colorError * colorWeight;
      totalWeight += 1;
    }
  }
  return totalWeight ? weightedError / totalWeight : Number.POSITIVE_INFINITY;
}

function hasTransparentBackdrop(data, width, height, alphaThreshold) {
  const step = Math.max(1, Math.floor(Math.min(width, height) / 16));
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      if (data[(y * width + x) * 4 + 3] <= alphaThreshold) return true;
    }
  }
  // 同时检查四角像素，避免小图步进遗漏透明底
  const corners = [0, width - 1, (height - 1) * width, height * width - 1];
  for (const idx of corners) {
    if (data[idx * 4 + 3] <= alphaThreshold) return true;
  }
  return false;
}

/**
 * 综合 PCA 形状追踪、多级重捕与局部锚点（alpha*0.62+color*0.38）智能匹配目标帧落点。
 * 支持平移、旋转、各向异性缩放以及纯不透明画面的局部模板追踪。
 * @param {{width:number,height:number,data:Uint8ClampedArray|Uint8Array}} sourceImageData 源参考帧
 * @param {{width:number,height:number,data:Uint8ClampedArray|Uint8Array}} targetImageData 目标帧
 * @param {number} anchorX 源帧锚点 X 坐标
 * @param {number} anchorY 源帧锚点 Y 坐标
 * @param {{patchRadius?:number,searchRadius?:number,alphaThreshold?:number,trackingState?:object,allowReacquisition?:boolean}} [options] 追踪选项
 * @returns {{x:number,y:number,dx:number,dy:number,score:number,predicted:{x:number,y:number},trackedCandidate:object|null,reacquisitionLevel:number,localMatch:object|null}}
 */
export function smartTrackAnchor(sourceImageData, targetImageData, anchorX, anchorY, options = {}) {
  const sw = sourceImageData.width;
  const sh = sourceImageData.height;
  const tw = targetImageData.width;
  const th = targetImageData.height;
  const sData = sourceImageData.data;
  const tData = targetImageData.data;

  const ax = Math.round(clamp(anchorX, 0, sw - 1));
  const ay = Math.round(clamp(anchorY, 0, sh - 1));
  const alphaThreshold = clamp(options.alphaThreshold ?? 32, 0, 255);
  const anchorRadius =
    options.patchRadius != null ? clamp(Math.round(options.patchRadius), 5, 14) : undefined;
  const anchor = createLocalAnchor(sData, sw, sh, { x: ax, y: ay }, { radius: anchorRadius });

  let predicted = { x: clamp(ax, 0, tw - 1), y: clamp(ay, 0, th - 1) };
  let chosenTargetDesc = null;
  let sourceDesc = null;
  let reacquisitionLevel = 0;

  const cutoutMode =
    hasTransparentBackdrop(sData, sw, sh, alphaThreshold) &&
    hasTransparentBackdrop(tData, tw, th, alphaThreshold);

  if (cutoutMode) {
    const srcCandidates = createShapeCandidates(sData, sw, sh, {
      alphaThreshold,
      maximumCandidates: 16,
    });
    if (srcCandidates.length === 1) {
      sourceDesc = srcCandidates[0];
    } else if (srcCandidates.length > 1) {
      let bestDist = Infinity;
      for (const cand of srcCandidates) {
        const d = Math.hypot(cand.center.x - ax, cand.center.y - ay);
        if (d < bestDist) {
          bestDist = d;
          sourceDesc = cand;
        }
      }
    }
    if (!sourceDesc) {
      sourceDesc = createShapeDescriptor(sData, sw, sh, { alphaThreshold });
    }

    if (sourceDesc) {
      const targetCandidates = createShapeCandidates(tData, tw, th, {
        alphaThreshold,
        maximumCandidates: 16,
      });
      const state = options.trackingState || createTrackingState(sourceDesc);
      let tracked = selectTrackedCandidate(sourceDesc, targetCandidates, state);
      if (!tracked && !options.trackingState && options.allowReacquisition !== false) {
        const relaxedState = { ...createTrackingState(sourceDesc), failureStreak: 4 };
        tracked = selectTrackedCandidate(sourceDesc, targetCandidates, relaxedState);
      }
      if (
        !tracked &&
        targetCandidates.length === 1 &&
        !options.trackingState &&
        options.allowReacquisition !== false
      ) {
        const fallbackCand = alignTrackingDescriptor(sourceDesc, targetCandidates[0]);
        tracked = { candidate: fallbackCand, score: 0.5, strictMode: false, reacquisitionLevel: 3 };
      }

      if (tracked) {
        reacquisitionLevel = tracked.reacquisitionLevel;
        let cand = tracked.candidate;
        const dot = cand.majorAxis.x * sourceDesc.majorAxis.x + cand.majorAxis.y * sourceDesc.majorAxis.y;
        // 旋转接近 90° 或非各向同性目标发生潜在特征向量翻转时，用映射局部纹理误差消除 180° 二义性
        if (!cand.isotropic && Math.abs(dot) < 0.75) {
          const flipped = flipDescriptorOrientation(cand);
          const errPos = mappedLocalPatchError(sData, sw, sh, tData, tw, th, sourceDesc, cand, ax, ay);
          const errFlip = mappedLocalPatchError(sData, sw, sh, tData, tw, th, sourceDesc, flipped, ax, ay);
          if (errFlip + 1e-4 < errPos) {
            cand = flipped;
          }
        }
        chosenTargetDesc = cand;
        const rawMapped = mapPoint({ x: ax, y: ay }, sourceDesc, chosenTargetDesc);
        predicted = {
          x: clamp(rawMapped.x, 0, tw - 1),
          y: clamp(rawMapped.y, 0, th - 1),
        };
        if (options.trackingState) {
          advanceTrackingState(options.trackingState, chosenTargetDesc);
        }
      } else if (options.trackingState) {
        advanceTrackingState(options.trackingState, null);
      }
    }
  }

  let bestX = Math.round(predicted.x);
  let bestY = Math.round(predicted.y);
  let localMatch = null;
  let score = 0;

  // 计算 PCA 变换相对于源帧的旋转角度与缩放比，判断是否适用未旋转的局部模板精修
  let significantRotationOrScale = false;
  if (sourceDesc && chosenTargetDesc) {
    const dot =
      sourceDesc.majorAxis.x * chosenTargetDesc.majorAxis.x +
      sourceDesc.majorAxis.y * chosenTargetDesc.majorAxis.y;
    const majorScale = chosenTargetDesc.majorLength / Math.max(1e-6, sourceDesc.majorLength);
    const minorScale = chosenTargetDesc.minorLength / Math.max(1e-6, sourceDesc.minorLength);
    if (dot < 0.94 || majorScale < 0.85 || majorScale > 1.15 || minorScale < 0.85 || minorScale > 1.15) {
      significantRotationOrScale = true;
    }
  }

  if (significantRotationOrScale && sourceDesc && chosenTargetDesc) {
    // 大角度旋转/缩放时保留 PCA 精确映射坐标，并在 ±2px 邻域内按旋转后映射误差微调
    let bestErr = mappedLocalPatchError(
      sData,
      sw,
      sh,
      tData,
      tw,
      th,
      sourceDesc,
      chosenTargetDesc,
      ax,
      ay,
      5,
    );
    const baseTx = bestX;
    const baseTy = bestY;
    for (let dy = -2; dy <= 2; dy += 1) {
      for (let dx = -2; dx <= 2; dx += 1) {
        if (dx === 0 && dy === 0) continue;
        const cx = Math.round(clamp(baseTx + dx, 0, tw - 1));
        const cy = Math.round(clamp(baseTy + dy, 0, th - 1));
        const shiftedDesc = {
          ...chosenTargetDesc,
          center: { x: chosenTargetDesc.center.x + dx, y: chosenTargetDesc.center.y + dy },
        };
        const err = mappedLocalPatchError(sData, sw, sh, tData, tw, th, sourceDesc, shiftedDesc, ax, ay, 5);
        if (err + 1e-4 < bestErr) {
          bestErr = err;
          bestX = cx;
          bestY = cy;
        }
      }
    }
    score = clamp(1 - bestErr, 0, 1);
  } else if (anchor) {
    const searchRadius =
      options.searchRadius != null
        ? clamp(Math.round(options.searchRadius), 1, 128)
        : clamp(Math.round(Math.min(tw, th) * 0.1), 24, 96);
    localMatch = trackLocalAnchor(anchor, tData, tw, th, predicted, {
      searchRadius: Math.max(24, searchRadius),
    });
    if (localMatch && (localMatch.matched || !chosenTargetDesc)) {
      bestX = Math.round(clamp(localMatch.point.x, 0, tw - 1));
      bestY = Math.round(clamp(localMatch.point.y, 0, th - 1));
      const rawErr = localAnchorError(anchor, tData, tw, th, { x: bestX, y: bestY }, 1);
      score = Number.isFinite(rawErr) ? clamp(1 - rawErr, 0, 1) : 0;
    } else if (chosenTargetDesc) {
      const err = mappedLocalPatchError(
        sData,
        sw,
        sh,
        tData,
        tw,
        th,
        sourceDesc,
        chosenTargetDesc,
        ax,
        ay,
        4,
      );
      score = Number.isFinite(err) ? clamp(1 - err, 0, 1) : 0;
    }
  }

  return {
    x: bestX,
    y: bestY,
    dx: bestX - ax,
    dy: bestY - ay,
    score: Number(score.toFixed(6)),
    predicted,
    trackedCandidate: chosenTargetDesc,
    reacquisitionLevel,
    localMatch,
  };
}
