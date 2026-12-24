import { exportRange, addExportHelp } from "./export-number.mjs";

const rates = { gif: 12, apng: 15, scml: 12, mp4: 30, webm: 30, svg: 12, atlas: 30 };
const qualityChoices = [
  ["低", "low"],
  ["中", "medium"],
  ["高", "high"],
];
const qualityRatios = { "very-low": 0.036, low: 0.06, medium: 0.12, high: 0.24, "very-high": 0.36 };
const hints = {
  gif: "GIF 每帧最多 256 色，渐变区域可能出现色带。半透明像素会按透明阈值处理；想保留柔和边缘，可开启柔化边缘。",
  mp4: "MP4 导出不含音频。浏览器不支持 H.264 时会尝试改用 WebM。",
  webm: "WebM 的 VP9 和 VP8 编码可保留透明背景，播放效果取决于浏览器。",
  apng: "APNG 可保留 256 级透明度。使用 PNG-32 可避免调色板量化。",
  scml: "可使用 Spriter 打开 SCML 工程。逐帧图片会裁去透明边距，并按锚点对齐。",
};

const choiceHints = {
  编码器: "VP9 通常压缩得更小，VP8 更适合只支持旧编码的播放器。",
  画质: "画质越高，视频细节越清楚，导出的文件通常也越大。",
  压缩质量: "压缩强度越高，GIF 的可用颜色越少。出现色带时请降低强度。",
};
const optionHints = {
  色彩模式: ["每一帧单独取色", "各帧共用调色板，减少颜色闪烁", "不同场景分别取色"],
  降噪强度: [
    "保留像素原色",
    "减少轻微闪烁",
    "平衡细节和稳定性",
    "抑制明显的颜色跳变",
    "更强的降噪可能掩盖细微运动",
  ],
  柔化边缘: ["按透明阈值直接切分", "检测半透明区域后启用柔边", "用点阵模拟半透明过渡"],
  编码器: ["VP9：优先考虑体积和细节", "VP8：兼容较旧的播放设备"],
  画质: ["预览用，优先减小体积", "兼顾清晰度和体积", "保留更多细节"],
  压缩质量: ["不进行有损压缩", "轻度压缩，最多 256 色", "最多 192 色", "最多 128 色", "最多 64 色"],
};

/** Resolve project values and fresh defaults once for playback, controls and encoding. */
export function animationSettings(format, settings, hasSourceTiming) {
  const number = Number(settings[format + "Fps"]);
  const max = format === "gif" ? 50 : 60;
  const fps =
    Number.isFinite(number) && number > 0
      ? Math.max(1, Math.min(max, Math.round(number)))
      : (rates[format] ?? 30);
  const repeats = Number(settings[format + "LoopCount"]);
  const quality = settings[format + "Quality"];
  const qualityName = Object.hasOwn(qualityRatios, quality) ? quality : "medium";
  return {
    fps,
    max,
    sourceTiming:
      !["svg", "mp4", "webm"].includes(format) &&
      hasSourceTiming &&
      settings[format + "SourceTiming"] !== false,
    loop: Number.isInteger(repeats) && repeats > 0 ? repeats : Number(settings[format + "Loop"] === false),
    quality: qualityName,
    qualityRatio: qualityRatios[qualityName],
    codec: settings.webmCodec === "vp8" ? "vp8" : "vp9",
    dither: settings.gifDitherEnabled !== false,
    gifCompressionLevel: [0, 1, 2, 3, 4].includes(settings.gifCompressionLevel)
      ? settings.gifCompressionLevel
      : 1,
    gifColorMode: settings.gifColorMode ?? "stable",
    gifDenoiseLevel: settings.gifDenoiseLevel ?? 10,
    gifExportAlphaMode: settings.gifExportAlphaMode ?? "hard",
    gifAlphaThreshold: Math.min(255, Math.max(1, Number(settings.gifAlphaThreshold) || 128)),
  };
}

function integerRow(name, value, max, className, onChange, unit = "") {
  const input = document.createElement("input");
  input.type = "number";
  input.min = "1";
  input.max = String(max);
  input.value = value;
  input.addEventListener("input", () => {
    if (!Number.isFinite(input.valueAsNumber)) return;
    value = Math.max(1, Math.min(max, Math.round(input.valueAsNumber)));
    onChange(value);
  });
  input.addEventListener("change", () => {
    input.value = value;
  });
  const { row, sync } = exportRange(name, input, { className, unit });
  addExportHelp(
    row.firstElementChild,
    name,
    name === "帧率"
      ? "每秒播放的帧数。向右拖动数值可加快播放，手动指定帧率会替换素材原有的帧时长。"
      : "GIF 只支持透明或不透明。低于阈值的像素会变透明；调高阈值可去除更多半透明像素。",
  );
  return {
    row,
    set(next) {
      input.value = value = next;
      sync();
    },
  };
}

function check(name, checked, change) {
  const label = document.createElement("label");
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = checked;
  input.addEventListener("change", () => change(input.checked));
  label.append(name, input);
  return label;
}

/** Keep quick rates and exact numeric input synchronized. Imported delays are opt-out. */
export function buildAnimationControls(
  format,
  options,
  settings,
  hasSourceTiming,
  buildChoice,
  syncDuration,
  redraw,
) {
  const panel = document.createElement("div");
  panel.className = "fp-animation-controls";
  function choice(name, values, value, onChange) {
    const row = buildChoice(name, values, value, onChange);
    const tips =
      format === "webm" && name === "画质"
        ? ["最小体积", ...optionHints.画质, "优先保留细节，体积最大"]
        : optionHints[name];
    if (tips)
      row.querySelectorAll("button").forEach((button, index) => {
        button.title = tips[index];
      });
    if (choiceHints[name]) addExportHelp(row.firstElementChild, name, choiceHints[name]);
    return row;
  }
  const timing = check("保留原始帧时长", options.sourceTiming, (value) => {
    settings[format + "SourceTiming"] = value;
    syncDuration();
  });
  if (hasSourceTiming && ["apng", "gif", "scml", "atlas"].includes(format)) panel.append(timing);
  if (format === "webm") {
    panel.append(
      choice(
        "编码器",
        [
          ["VP9", "vp9"],
          ["VP8", "vp8"],
        ],
        options.codec,
        (codec) => {
          settings.webmCodec = codec;
        },
      ),
    );
  }
  const loop = check("循环播放", options.loop === 0, (checked) => setLoop(checked ? 0 : 1));
  if (["gif", "apng", "scml", "atlas"].includes(format)) panel.append(loop);
  const loopChoices =
    format === "scml"
      ? [
          ["是", 0],
          ["否", 1],
        ]
      : [
          ["无限", 0],
          ["1 次", 1],
          ["2 次", 2],
          ["3 次", 3],
        ];
  const loops = choice("循环次数", loopChoices, options.loop, setLoop);
  function setLoop(value) {
    settings[format + "Loop"] = value === 0;
    if (format === "gif" || format === "apng") settings[format + "LoopCount"] = value;
    loop.querySelector("input").checked = value === 0;
    loops.syncChoice(value);
    syncDuration();
  }
  function setRate(value) {
    settings[format + "Fps"] = value;
    if (timing.isConnected) {
      timing.querySelector("input").checked = false;
      settings[format + "SourceTiming"] = false;
    }
    quick.syncChoice(value);
    syncDuration();
  }
  const fps = integerRow("帧率", options.fps, options.max, format + "-fps-input-wrap", setRate, "fps");
  const values = [...new Set([8, 12, 15, 24, 30, options.fps])].sort((a, b) => a - b);
  const quick = choice(
    "快捷",
    values.map((value) => [value + " fps", value]),
    options.fps,
    (value) => {
      fps.set(value);
      setRate(value);
    },
  );
  const shortcuts = document.createElement("div");
  shortcuts.className = "fp-export-shortcuts";
  shortcuts.append(quick);
  if (["gif", "apng", "scml"].includes(format)) shortcuts.append(loops);
  panel.append(fps.row, shortcuts);
  if (format === "gif") {
    const threshold = integerRow(
      "透明阈值",
      options.gifAlphaThreshold,
      255,
      "gif-alpha-threshold-input-wrap",
      (value) => {
        settings.gifAlphaThreshold = value;
        redraw();
      },
    );
    const details = document.createElement("details");
    const title = document.createElement("summary");
    title.textContent = "⚙ 画质选项";
    const compression = choice(
      "压缩质量",
      [
        ["关闭", 0],
        ["轻度", 1],
        ["标准", 2],
        ["强力", 3],
        ["极限", 4],
      ],
      options.gifCompressionLevel,
      (value) => {
        settings.gifCompressionLevel = value;
        redraw();
      },
    );
    compression.setAttribute("role", "group");
    compression.setAttribute("aria-label", "GIF 压缩");
    details.append(
      title,
      choice(
        "色彩模式",
        [
          ["默认", "default"],
          ["稳定", "stable"],
          ["多场景", "multi-scene"],
        ],
        options.gifColorMode,
        (value) => {
          settings.gifColorMode = value;
          redraw();
        },
      ),
      choice(
        "降噪强度",
        [
          ["无", 0],
          ["轻度", 5],
          ["标准", 10],
          ["强力", 15],
          ["极强", 20],
        ],
        options.gifDenoiseLevel,
        (value) => {
          settings.gifDenoiseLevel = value;
          redraw();
        },
      ),
      compression,
      choice(
        "柔化边缘",
        [
          ["关闭", "hard"],
          ["自动", "auto"],
          ["强制开启", "dither"],
        ],
        options.gifExportAlphaMode,
        (value) => {
          settings.gifExportAlphaMode = value;
          redraw();
        },
      ),
      choice(
        "抖动",
        [
          ["关闭", 0],
          ["开启", 1],
        ],
        Number(options.dither),
        (value) => {
          settings.gifDitherEnabled = Boolean(value);
          redraw();
        },
      ),
    );
    shortcuts.before(threshold.row);
    panel.append(details);
  }
  if (format === "mp4" || format === "webm") {
    const choices =
      format === "mp4" ? qualityChoices : [["最低", "very-low"], ...qualityChoices, ["最高", "very-high"]];
    panel.append(
      choice("画质", choices, options.quality, (value) => {
        settings[format + "Quality"] = value;
      }),
    );
  }
  if (hints[format]) {
    const hint = document.createElement("div");
    hint.className = "fp-export-hint";
    hint.textContent = "💡 " + hints[format];
    panel.append(hint);
  }
  return panel;
}
