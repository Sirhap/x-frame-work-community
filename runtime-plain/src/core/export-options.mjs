// 导出选项纯逻辑：把导出页 UI 的文案/输入整理成 runExport 可直接消费的 options。
// 本模块不读写 DOM，唯一外部依赖是 scaleFrames 里创建 canvas；因此可单独做单元测试与离线校验。

/** 导出格式：id 与 runExport 的分发键一致，label 与 step3 模板文案一致 */
export const FORMATS = [
  { label: "ZIP", id: "zip" },
  { label: "Sprite Sheet", id: "atlas" },
  { label: "GIF", id: "gif" },
  { label: "MP4", id: "mp4" },
  { label: "WebM", id: "webm" },
  { label: "APNG", id: "apng" },
  { label: "SCML", id: "scml" },
  { label: "SVG", id: "svg" },
];

/**
 * 导出分辨率档位。width/height 为 0 表示"沿用帧原始尺寸"，
 * label 与模板一致；"原始" 后面由 UI 追加 "(宽×高)"。
 */
export const RESOLUTIONS = [
  { label: "原始", width: 0, height: 0 },
  { label: "64×64", width: 64, height: 64 },
  { label: "128×128", width: 128, height: 128 },
  { label: "256×256", width: 256, height: 256 },
  { label: "512×512", width: 512, height: 512 },
];

/** 自定义档位：尺寸由外部输入框给出，本身不带固定宽高 */
export const CUSTOM_RESOLUTION_LABEL = "自定义";

/** ZIP / 序列帧的图片质量档位（PNG-8 需量化，PNG-32 保留 RGBA） */
export const PNG_MODES = ["PNG-32", "PNG-8"];

/** 无损压缩档位：0=关闭，1=pako 标准，3=zopfli 最高 */
export const COMPRESSION_LEVELS = [
  { label: "关闭", level: 0 },
  { label: "标准", level: 1 },
  { label: "最高", level: 3 },
];

const DEFAULT_PREFIX = "framepacker-export";
const DEFAULT_FPS = 30;
const MAX_FPS = 120;
const DEFAULT_PNG_MODE = "PNG-32";
const DEFAULT_COMPRESSION_LABEL = "标准";

const COMPRESSION_ALIASES = new Map([
  ["off", 0],
  ["standard", 1],
  ["max", 3],
  [0, 0],
  [1, 1],
  [3, 3],
]);

/** 去掉首尾空白，非字符串返回空串 */
function toText(value) {
  return typeof value === "string" ? value.trim() : "";
}

/** 解析成正整数，非法返回 0 */
function toPositiveInt(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  const rounded = Math.round(number);
  return rounded > 0 ? rounded : 0;
}


export function parseResolutionLabel(label, frameWidth, frameHeight) {
  void frameWidth;
  void frameHeight;
  const text = toText(label);
  if (!text) return null;

  // 原始尺寸与自定义档位都不带固定宽高
  if (text.startsWith("原始") || text === CUSTOM_RESOLUTION_LABEL) return null;

  // 固定档位优先按表匹配，保证与 UI 文案完全一致
  const preset = RESOLUTIONS.find((item) => item.label === text);
  if (preset) {
    if (preset.width > 0 && preset.height > 0) return { width: preset.width, height: preset.height };
    return null;
  }

  // 其余按 "宽×高" 形式解析，× x X * 都当作分隔符
  const match = text.match(/(\d+)\s*[×xX*]\s*(\d+)/);
  if (!match) return null;
  const width = toPositiveInt(match[1]);
  const height = toPositiveInt(match[2]);
  if (!width || !height) return null;
  return { width, height };
}

/** 归一化压缩档位：非法或缺失回退到"标准"(1) */
function normalizeCompressionLevel(compressionLabel) {
  const text = toText(compressionLabel);
  const fromLabel = COMPRESSION_LEVELS.find((item) => item.label === text);
  if (fromLabel) return fromLabel.level;
  if (text && COMPRESSION_ALIASES.has(text)) return COMPRESSION_ALIASES.get(text);
  if (COMPRESSION_ALIASES.has(compressionLabel)) return COMPRESSION_ALIASES.get(compressionLabel);
  const numeric = Number(compressionLabel);
  if (COMPRESSION_ALIASES.has(numeric)) return COMPRESSION_ALIASES.get(numeric);
  return COMPRESSION_LEVELS.find((item) => item.label === DEFAULT_COMPRESSION_LABEL).level;
}

/**
 * 组装导出参数。
 * 返回 { prefix, fps, width?, height?, pngMode, compressionLevel }，
 * width/height 只在能确定有效目标尺寸时出现（原始尺寸即帧尺寸）。
 */
export function buildExportOptions({
  // formatId 只用于调用方决定 runExport 的第一个参数，不进入 options
  formatId: _formatId,
  frameWidth,
  frameHeight,
  resolutionLabel,
  pngMode,
  compressionLabel,
  prefix,
  fps,
} = {}) {
  const safeFpsRaw = Math.round(Number(fps));
  const safeFps = Number.isFinite(safeFpsRaw) && safeFpsRaw > 0 ? Math.min(MAX_FPS, safeFpsRaw) : DEFAULT_FPS;

  const safePrefix = toText(prefix) || DEFAULT_PREFIX;

  const safePngMode = PNG_MODES.includes(pngMode) ? pngMode : DEFAULT_PNG_MODE;

  const options = {
    prefix: safePrefix,
    fps: safeFps,
    pngMode: safePngMode,
    compressionLevel: normalizeCompressionLevel(compressionLabel),
  };

  // 目标尺寸：固定档位用档位值，原始/自定义/非法文案回退到帧原始尺寸
  const target = parseResolutionLabel(resolutionLabel, frameWidth, frameHeight);
  const width = target?.width ?? toPositiveInt(frameWidth);
  const height = target?.height ?? toPositiveInt(frameHeight);
  if (width > 0 && height > 0) {
    options.width = width;
    options.height = height;
  }

  return options;
}

/** 目标尺寸与帧原始尺寸不同则需要缩放；尺寸缺失按"不需要"处理 */
export function resolutionChanged(opts, frameWidth, frameHeight) {
  if (!opts) return false;
  const width = toPositiveInt(frameWidth);
  const height = toPositiveInt(frameHeight);
  const targetWidth = toPositiveInt(opts.width);
  const targetHeight = toPositiveInt(opts.height);
  if (!width || !height || !targetWidth || !targetHeight) return false;
  return width !== targetWidth || height !== targetHeight;
}

/** ZIP 使用 toBlob，图集和 SCML 需要同步的 toDataURL，缩放结果必须同时支持两者。 */
function createCanvas(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/**
 * 按目标尺寸重制帧画布，返回新的帧数组（保留 duration/name/selected 等其余字段）。
 * 采样用最近邻（关闭插值），保证像素艺术缩放后边界干净、不出现半透明过渡。
 */
export function scaleFrames(frames, targetWidth, targetHeight) {
  const list = Array.isArray(frames) ? frames : [];
  const width = toPositiveInt(targetWidth);
  const height = toPositiveInt(targetHeight);
  if (!width || !height || !list.length) return list.slice();

  return list.map((frame) => {
    const source = frame?.canvas;
    if (!source) return { ...frame };

    const canvas = createCanvas(width, height);
    const context = canvas.getContext("2d");
    context.imageSmoothingEnabled = false;
    context.clearRect(0, 0, width, height);
    context.drawImage(source, 0, 0, width, height);

    return { ...frame, canvas, width, height };
  });
}

/**
 * 每帧的实际播放时长（毫秒）。GIF 按百分之一秒存储，APNG 与 SCML 按毫秒存储。
 * 视频按固定帧率编码，不能把导入素材的延迟直接用于视频预览。
 */
export function animationFrameDelays(format, frames, { fps, sourceTiming = true }) {
  if (format === "mp4" || format === "webm") return frames.map(() => 1000 / fps);
  const rate = format === "scml" ? Math.min(60, Math.max(1, Math.round(fps))) : fps;
  const fallback = Math.round(1000 / rate);
  return frames.map(({ duration }) => {
    const delay = sourceTiming && Number.isFinite(duration) && duration > 0 ? duration : fallback;
    if (format === "gif") return Math.round(delay / 10) * 10;
    return Math.max(1, Math.round(delay));
  });
}
