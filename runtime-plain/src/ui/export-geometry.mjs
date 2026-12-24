import { scrubExportNumber, exportRange, addExportHelp } from "./export-number.mjs";
import { resizeImageToCanvas } from "../../../runtime/runtime/canvas-resize.mjs";

function dimension(value) {
  const number = Math.round(Number(value));
  return number ? Math.sign(number) * Math.min(4096, Math.abs(number)) : 256;
}

function labeledControl(name, control) {
  const label = document.createElement("label");
  label.append(`${name} `, control);
  return label;
}

/** Bind the signed image size and the shared legacy geometry fields to native inputs. */
export function attachCustomExportDimensions(anchor, settings, sourceWidth, sourceHeight) {
  const panel = document.createElement("div");
  panel.className = "fp-custom-export-dimensions";
  const fitControls = document.createElement("fieldset");
  const sizeControls = {};
  const scaleControls = {};
  const aspect = sourceWidth / sourceHeight;
  if (settings.customHeight == null && settings.keepAspectRatio !== false) {
    settings.customHeight = dimension(Math.max(1, Math.abs(dimension(settings.customWidth)) / aspect));
  }
  const ranges = new Map();
  const offsets = {};
  const refreshRanges = () => {
    for (const [field, input] of Object.entries(offsets)) {
      const limit = Math.abs(dimension(settings[field === "exportOffsetX" ? "customWidth" : "customHeight"]));
      input.min = String(-limit);
      input.max = String(limit);
      settings[field] = Math.max(-limit, Math.min(limit, Number(settings[field]) || 0));
      input.value = String(settings[field]);
    }
    for (const sync of ranges.values()) sync();
  };
  const containScale = () =>
    Math.min(
      Math.abs(dimension(settings.customWidth)) / sourceWidth,
      Math.abs(dimension(settings.customHeight)) / sourceHeight,
    );
  const scalePercent = (field) =>
    Math.round(100 * (Number(settings[field]) > 0 ? settings[field] : containScale()));
  const updateReadouts = () => {
    for (const [field, input] of Object.entries(sizeControls))
      input.value = String(dimension(settings[field]));
    for (const [field, input] of Object.entries(scaleControls)) input.value = String(scalePercent(field));
  };
  function numberControl(host, name, { min, max, get, set }) {
    const input = document.createElement("input");
    input.type = "number";
    input.min = String(min);
    input.max = String(max);
    input.value = String(get());
    input.addEventListener("input", () => {
      if (Number.isFinite(input.valueAsNumber))
        set(Math.min(Number(input.max), Math.max(Number(input.min), Math.round(input.valueAsNumber))));
    });
    input.addEventListener("change", () => {
      input.value = String(get());
    });
    if (host === fitControls) {
      const { row, sync } = exportRange(name, input, {
        caption: name.startsWith("横") ? "水平" : "垂直",
        unit: name.includes("缩放") ? "%" : "px",
      });
      ranges.set(input, sync);
      host.append(row);
    } else {
      input.setAttribute("aria-label", name);
      const label = labeledControl(name.includes("宽") ? "宽" : "× 高", scrubExportNumber(input));
      label.append(" px");
      host.append(label);
    }
    return input;
  }
  function checkbox(host, name, field, onChange) {
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = settings[field] !== false;
    input.addEventListener("change", () => {
      settings[field] = input.checked;
      if (input.checked) onChange();
    });
    host.append(labeledControl(name, input));
  }
  function select(host, name, field, value, choices, onChange = () => {}) {
    const input = document.createElement("select");
    for (const [id, label] of choices) input.add(new Option(label, id));
    input.value = value;
    input.addEventListener("change", () => {
      settings[field] = input.value;
      onChange(input.value);
    });
    host.append(labeledControl(name, input));
    return input;
  }
  function matchDimension(field, pixels) {
    const sign = Math.sign(dimension(settings[field]));
    settings[field] = dimension(sign * Math.max(1, Math.round(pixels)));
    sizeControls[field].value = String(settings[field]);
  }
  for (const [field, name, linkedField, ratio] of [
    ["customWidth", "自定义宽度", "customHeight", 1 / aspect],
    ["customHeight", "自定义高度", "customWidth", aspect],
  ]) {
    sizeControls[field] = numberControl(panel, name, {
      min: -4096,
      max: 4096,
      get: () => dimension(settings[field]),
      set(value) {
        if (!value) return;
        settings[field] = value;
        if (settings.keepAspectRatio !== false) matchDimension(linkedField, Math.abs(value) * ratio);
        for (const [key, input] of Object.entries(scaleControls)) input.value = String(scalePercent(key));
      },
    });
  }
  checkbox(panel, "保持宽高比", "keepAspectRatio", () => {
    matchDimension("customHeight", Math.abs(dimension(settings.customWidth)) / aspect);
    updateReadouts();
  });
  const hint = document.createElement("div");
  hint.className = "fp-export-hint";
  hint.textContent = "ⓘ 分辨率输入负值可将该轴镜像翻转";
  panel.append(hint);
  select(panel, "缩放算法", "scalingAlgorithm", settings.scalingAlgorithm === "pixel" ? "pixel" : "smooth", [
    ["smooth", "平滑缩放"],
    ["pixel", "像素风格"],
  ]);
  select(
    panel,
    "适配方式",
    "exportFitMode",
    settings.exportFitMode === "stretch" ? "stretch" : "fit",
    [
      ["fit", "适应"],
      ["stretch", "拉伸"],
    ],
    (mode) => {
      fitControls.disabled = mode === "stretch";
    },
  );
  fitControls.disabled = settings.exportFitMode === "stretch";

  const shortcuts = document.createElement("div");
  shortcuts.className = "fp-export-fit";
  shortcuts.textContent = "缩放　快捷：";
  for (const [name, combine] of [
    ["完整显示", Math.min],
    ["铺满画面", Math.max],
  ]) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = name;
    button.addEventListener("click", () => {
      settings.exportScaleX = settings.exportScaleY = combine(
        Math.abs(dimension(settings.customWidth)) / sourceWidth,
        Math.abs(dimension(settings.customHeight)) / sourceHeight,
      );
      settings.exportOffsetX = settings.exportOffsetY = 0;
      updateReadouts();
      panel.dispatchEvent(new Event("change", { bubbles: true }));
    });
    shortcuts.append(button);
  }
  fitControls.append(shortcuts);
  let lastScale = "exportScaleX";
  for (const [field, name, linkedField] of [
    ["exportScaleX", "横向缩放 (%)", "exportScaleY"],
    ["exportScaleY", "纵向缩放 (%)", "exportScaleX"],
  ]) {
    const max = Math.max(300, scalePercent(field));
    scaleControls[field] = numberControl(fitControls, name, {
      min: 1,
      max,
      get: () => scalePercent(field),
      set(value) {
        lastScale = field;
        settings[field] = value / 100;
        if (settings.syncScale === false) return;
        settings[linkedField] = settings[field];
        scaleControls[linkedField].value = String(value);
      },
    });
  }
  checkbox(shortcuts, "同步缩放", "syncScale", () => {
    settings.exportScaleX = settings.exportScaleY = scalePercent(lastScale) / 100;
    updateReadouts();
  });
  const offsetTitle = document.createElement("strong");
  offsetTitle.textContent = "画面偏移";
  fitControls.append(offsetTitle);
  for (const [field, name] of [
    ["exportOffsetX", "横向偏移"],
    ["exportOffsetY", "纵向偏移"],
  ]) {
    const range = Math.max(4096, Math.abs(Number(settings[field]) || 0));
    offsets[field] = numberControl(fitControls, name, {
      min: -range,
      max: range,
      get: () => Number(settings[field]) || 0,
      set: (value) => {
        settings[field] = value;
      },
    });
  }
  const color = document.createElement("input");
  color.type = "color";
  color.value = settings.exportFillColor || "#808080";
  color.addEventListener("input", () => {
    settings.exportFillColor = color.value;
    settings.fillColorManual = true;
  });
  const strategy = settings.exportFillStrategy || "solid";
  color.disabled = strategy !== "solid";
  select(
    fitControls,
    "填充方式",
    "exportFillStrategy",
    strategy,
    [
      ["solid", "纯色"],
      ["transparent", "透明"],
      ["edge", "边缘"],
    ],
    (value) => {
      color.disabled = value !== "solid";
    },
  );
  fitControls.append(labeledControl("填充颜色", color));
  panel.append(fitControls);
  panel.addEventListener("input", (event) => {
    if (!Object.values(offsets).includes(event.target)) refreshRanges();
  });
  panel.addEventListener("change", refreshRanges);
  refreshRanges();
  anchor.after(panel);
  return panel;
}

/** Resolve the stored custom geometry into a shared canvas resize operation. */
export function customExportGeometry(settings, sourceWidth, sourceHeight) {
  const signedWidth = dimension(settings.customWidth);
  const signedHeight = dimension(settings.customHeight);
  const width = Math.abs(signedWidth);
  const height = Math.abs(signedHeight);
  const contain = Math.min(width / sourceWidth, height / sourceHeight);
  const scaleX = Number(settings.exportScaleX) > 0 ? Number(settings.exportScaleX) : contain;
  const scaleY = Number(settings.exportScaleY) > 0 ? Number(settings.exportScaleY) : contain;
  return {
    width,
    height,
    algorithm: settings.scalingAlgorithm === "pixel" ? "pixel" : "smooth",
    resize: {
      mode: settings.exportFitMode === "stretch" ? "stretch" : "fit",
      flipX: signedWidth < 0,
      flipY: signedHeight < 0,
      scaleX,
      scaleY,
      fill: {
        strategy: settings.exportFillStrategy || "solid",
        color: settings.exportFillColor || "#808080",
      },
      offset: {
        x: Math.round((width - Math.round(sourceWidth * scaleX)) / 2) + (Number(settings.exportOffsetX) || 0),
        y:
          Math.round((height - Math.round(sourceHeight * scaleY)) / 2) +
          (Number(settings.exportOffsetY) || 0),
      },
    },
  };
}

/** Resize the composed custom output using the same geometry rules as the source workspace. */
export function resizeCustomExportFrames(frames, { width, height, algorithm, resize, background }) {
  return frames.map((frame) => {
    const canvas = resizeImageToCanvas(frame.canvas, width, height, algorithm, resize);
    if (!canvas) throw new Error("无法生成自定义导出画布");
    if (background) {
      const context = canvas.getContext("2d");
      context.save();
      context.globalCompositeOperation = "destination-over";
      context.fillStyle = background;
      context.fillRect(0, 0, width, height);
      context.restore();
    }
    return { ...frame, canvas, width, height };
  });
}

export const mp4Resolutions = {
  "480p": [854, 480],
  "720p": [1280, 720],
  "1080p": [1920, 1080],
};

/** MP4 is opaque and H.264 requires even dimensions. Preserve mirror signs until layout. */
export function mp4Geometry(label, settings, width, height) {
  const custom = label === "自定义";
  let [w, h] = custom
    ? [dimension(settings.customWidth), dimension(settings.customHeight)]
    : (mp4Resolutions[label] ?? [width, height]);
  const even = (n) => Math.max(2, Math.floor(n / 2) * 2);
  const side = (n) => Math.min(custom ? 3840 : Infinity, Math.abs(n));
  const ratio = custom ? Math.min(1, Math.sqrt(8294400 / (side(w) * side(h)))) : 1;
  const fillColor = settings.mp4FillColor || "#808080";
  const geometry = customExportGeometry(
    {
      ...(custom ? settings : { scalingAlgorithm: settings.scalingAlgorithm }),
      customWidth: Math.sign(w) * even(side(w) * ratio),
      customHeight: Math.sign(h) * even(side(h) * ratio),
      exportFillStrategy: "solid",
      exportFillColor: fillColor,
    },
    width,
    height,
  );
  return { ...geometry, background: fillColor };
}

/** Pick a flat color specifically for video, without changing alpha in any other output. */
export function mp4BackgroundControl(settings, autoColor, refresh) {
  const row = document.createElement("div");
  row.className = "fp-mp4-background";
  const label = document.createElement("label");
  const picker = document.createElement("input");
  picker.type = "color";
  const hex = document.createElement("output");
  const reset = document.createElement("button");
  reset.type = "button";
  reset.textContent = "自动";
  function select(color, manual) {
    settings.mp4FillColor = picker.value = color || "#808080";
    settings.mp4FillColorManual = manual;
    hex.value = picker.value.toUpperCase();
  }
  picker.addEventListener("input", () => {
    select(picker.value, true);
    refresh();
  });
  reset.addEventListener("click", () => {
    select(autoColor(), false);
    refresh();
  });
  const caption = document.createElement("span");
  caption.textContent = "背景填充色";
  picker.setAttribute("aria-label", "背景填充色");
  addExportHelp(caption, "视频底色", "MP4 不支持透明背景。选择颜色来填充透明区域，或点击自动从画面四角重新取色。");
  label.append(picker);
  row.append(caption, label, hex, reset);
  row.sync = () =>
    select(settings.mp4FillColorManual ? settings.mp4FillColor : autoColor(), !!settings.mp4FillColorManual);
  return row;
}
