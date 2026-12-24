import * as replayKernels from "../../../runtime/runtime/editor-drawing-kernels.mjs";
import { replayBrush, replayEraser, stampStrokeSegment } from "../../../runtime/runtime/editor-replay-drawing.mjs";

// 撤销栈上限
const MAX_HISTORY = 30;

/**
 * 创建编辑画布控制器
 * @param {{
 *   canvas: HTMLCanvasElement,
 *   renderReplayableStrokes?: boolean,
 *   onLinePreview?: (start: {x: number, y: number}|null, end?: {x: number, y: number}) => void,
 *   getBrushBlendMode?: () => "replace"|"overlay"|"add"|"subtract",
 *   getEraserSource?: () => { target: "original"|"saved", snapshot: ImageData|null },
 *   getStrokeMask?: () => Uint8Array|null,
 *   onChange?: (canvas: HTMLCanvasElement, info: { label: string, canUndo: boolean, canRedo: boolean }) => void,
 * }} options onChange 在每次画面变化后触发，供 UI 刷新按钮状态
 */
export function createCanvasEditor({
  canvas,
  onChange,
  renderReplayableStrokes = false,
  getStrokeMask,
  getEraserSource,
  getBrushBlendMode,
  onLinePreview,
} = {}) {
  const ctx = canvas?.getContext?.("2d", { willReadFrequently: true }) ?? null;
  if (!ctx) console.warn("[canvas-editor] 缺少可用的 canvas 2d 上下文，编辑功能不可用");

  // 笔刷参数；setBrush 未传的字段沿用当前值
  let brush = { color: "#ff0000", size: 8, opacity: 1, hardness: 1 };

  // 橡皮擦模式：把笔画合成方式换成 destination-out，擦出透明
  let eraser = false;
  let strokeGeometry = { mode: "free", snapDegrees: 0 };
  let lineAnchorIndex = 0;
  let pendingLineAnchor = null;
  let lineAnchorTime = 0;

  function cancelLineAnchor() {
    pendingLineAnchor = null;
    onLinePreview?.(null);
  }

  let linePointerStart = null;
  let startedFromLineAnchor = false;
  function setStrokeGeometry(geometry) {
    if (geometry.mode !== strokeGeometry.mode) cancelLineAnchor();
    strokeGeometry = geometry;
    if (!drawing) return;
    if (geometry.mode === "line" && strokeSettings.mode !== "line") {
      incrementalStroke = null;
      lineAnchorIndex = strokePoints.length - 1;
    }
    Object.assign(strokeSettings, geometry);
  }


  // 只有画笔类工具才允许直接在画布上落笔；形状/填充等工具由上层接管指针
  let enabled = true;

  // 通道遮罩：关掉某个通道后，笔画只影响剩下的通道（颜色 / 透明度面板的勾选框）
  let channelMask = { rgb: true, alpha: true };

  // 撤销栈 / 重做栈，条目格式 { label, image }：
  // past 记录操作前、future 记录操作后；局部笔迹仅存受影响矩形
  const past = [];
  const future = [];
  // An opaque identity distinguishes two edits at the same stack depth after branching.
  let revision = {};
  // Retaining a descriptor is inexpensive compared with retaining another complete raster.
  const pendingOperations = [];
  let baselineCanvas = null;
  let savedSnapshot = null;
  let strokeBufferCanvas = null;
  let strokeAccumulation = null;

  // 笔画状态
  let drawing = false;
  let pointerId = null;
  let lastPoint = null;
  let strokePoints = [];
  let strokeSnapshot = null;
  let strokeSettings = null;
  let pendingStrokePaint = null;
  let incrementalStroke = null;

  // 事件绑定状态
  let attached = false;
  let previousTouchAction = "";

  // ---------- 快照与历史 ----------

  function snapshot(area) {
    if (!ctx) return null;
    try {
      return area
        ? ctx.getImageData(area.x, area.y, area.width, area.height)
        : ctx.getImageData(0, 0, canvas.width, canvas.height);
    } catch (error) {
      // 画布被跨域图片污染时无法读像素，退化为无撤销
      console.warn("[canvas-editor] 快照失败，该操作不可撤销:", error?.message ?? error);
      return null;
    }
  }

  function trim(stack) {
    while (stack.length > MAX_HISTORY) stack.shift();
  }

  // 新操作入栈：清空重做栈
  function pushHistory(label, image, operation = null, area = null) {
    const previous = revision;
    revision = {};
    pendingOperations.push(operation);
    future.length = 0;
    if (!image) {
      // Undo cannot skip across a step that had no readable raster.
      past.length = 0;
      return;
    }
    past.push({ label, image, area, operation, revision: previous });
    trim(past);
  }

  /**
   * Get operations since the last loadFrame, including edits older than the raster undo limit.
   * A null entry marks an edit with no replay descriptor.
   */
  function getPendingOperations() {
    // An effect group is one undo step, but must replay as separate ordered project operations.
    return pendingOperations.flat();
  }

  function restore(image, area) {
    if (!ctx || !image) return;
    ctx.putImageData(image, area?.x ?? 0, area?.y ?? 0);
  }

  function canUndo() {
    return past.length > 0;
  }

  function canRedo() {
    return future.length > 0;
  }

  function getHistoryLabels() {
    return past.map((entry) => entry.label);
  }

  function emit(label) {
    if (typeof onChange !== "function") return;
    try {
      onChange(canvas, { label, canUndo: canUndo(), canRedo: canRedo() });
    } catch (error) {
      console.warn("[canvas-editor] onChange 回调出错:", error?.message ?? error);
    }
  }

  // ---------- 画面操作 ----------

  // 载入帧：尺寸跟随源画布，并重置历史（旧快照对新画面无意义）
  function loadFrame(sourceCanvas) {
    if (!ctx) return canvas;
    const width = sourceCanvas?.width;
    const height = sourceCanvas?.height;
    if (!width || !height) {
      console.warn("[canvas-editor] loadFrame 需要带有效尺寸的 canvas");
      return canvas;
    }
    if (drawing) onPointerEnd(null);
    cancelLineAnchor();
    baselineCanvas = sourceCanvas;
    savedSnapshot = null;
    strokeBufferCanvas = null;
    canvas.width = width;
    canvas.height = height;
    ctx.clearRect(0, 0, width, height);
    try {
      ctx.drawImage(sourceCanvas, 0, 0, width, height);
    } catch (error) {
      console.warn("[canvas-editor] 绘制帧失败:", error?.message ?? error);
    }
    past.length = 0;
    future.length = 0;
    pendingOperations.length = 0;
    revision = {};
    emit("载入帧");
    return canvas;
  }

  function setBrush(options = {}) {
    const { color, size, opacity, hardness } = options ?? {};
    if (color !== undefined) {
      if (typeof color === "string" && color.trim()) brush.color = color.trim();
      else console.warn("[canvas-editor] 忽略无效颜色:", color);
    }
    if (size !== undefined) {
      if (Number.isFinite(size) && size > 0) brush.size = size;
      else console.warn("[canvas-editor] 忽略无效笔刷尺寸:", size);
    }
    if (opacity !== undefined) {
      if (Number.isFinite(opacity)) brush.opacity = Math.min(1, Math.max(0, opacity));
      else console.warn("[canvas-editor] 忽略无效不透明度:", opacity);
    }
    if (hardness !== undefined) {
      if (Number.isFinite(hardness)) brush.hardness = Math.min(1, Math.max(0, hardness));
      else console.warn("[canvas-editor] 忽略无效硬度:", hardness);
    }
    return { ...brush };
  }

  function clear() {
    if (!ctx) return;
    const before = snapshot();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    pushHistory("清空", before);
    emit("清空");
  }

  /** 切换橡皮擦：擦除时笔刷颜色被忽略，只留透明 */
  function setEraser(enabled) {
    if (eraser !== Boolean(enabled)) cancelLineAnchor();
    eraser = Boolean(enabled);
    return eraser;
  }

  /** 设置通道遮罩：rgb=false 只改透明度，alpha=false 只改颜色 */
  function setChannelMask(next) {
    if (next) {
      if (next.rgb !== undefined) channelMask.rgb = Boolean(next.rgb);
      if (next.alpha !== undefined) channelMask.alpha = Boolean(next.alpha);
    }
    return { ...channelMask };
  }

  /** 开关直接落笔：切到形状 / 填充 / 选区等工具时关闭，避免误画 */
  function setEnabled(next) {
    enabled = Boolean(next);
    if (!enabled && drawing) onPointerEnd(null);
    if (!enabled) cancelLineAnchor();
    return enabled;
  }


  function applyOperation(label, fn, operation) {
    if (!ctx || typeof fn !== "function") return false;
    const before = snapshot();
    fn(ctx, canvas);
    pushHistory(label || "编辑", before, operation);
    emit(label || "编辑");
    return true;
  }

  /** 上层自己已经完成绘制时，用调用前抓好的快照补一条历史（形状工具用） */
  function recordHistory(label, beforeImage, operation) {
    if (!beforeImage) return false;
    pushHistory(label || "编辑", beforeImage, operation);
    emit(label || "编辑");
    return true;
  }

  // 上层取结果画布
  function flush() {
    return canvas;
  }

  function undo() {
    const entry = past.pop();
    if (!entry) return false;
    const current = snapshot(entry.area);
    if (current) {
      future.push({ ...entry, image: current, revision });
      trim(future);
    } else future.length = 0;
    pendingOperations.pop();
    revision = entry.revision;
    restore(entry.image, entry.area);
    emit(entry.label);
    return true;
  }

  function redo() {
    const entry = future.pop();
    if (!entry) return false;
    const current = snapshot(entry.area);
    if (current) {
      past.push({ ...entry, image: current, revision });
      trim(past);
    } else past.length = 0;
    pendingOperations.push(entry.operation);
    revision = entry.revision;
    restore(entry.image, entry.area);
    emit(entry.label);
    return true;
  }

  // ---------- 坐标换算 ----------

  // CSS 显示尺寸与 canvas 像素尺寸不一致时按比例换算
  function toCanvasPoint(event) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null; // 尚未布局
    // The original mouse path receives whole CSS pixels. Pointer events also
    // carry subpixels, so match that grid *before* removing the fractional
    // canvas origin. Touch and pen positions retain their native precision.
    const coordinate = renderReplayableStrokes && event.pointerType === "mouse" ? Math.floor : Number;
    const x = ((coordinate(event.clientX) - rect.left) / rect.width) * canvas.width;
    const y = ((coordinate(event.clientY) - rect.top) / rect.height) * canvas.height;
    return {
      x: Math.min(canvas.width, Math.max(0, x)),
      y: Math.min(canvas.height, Math.max(0, y)),
    };
  }

  // ---------- 笔刷绘制 ----------

  function applyBrushStyle() {
    ctx.globalAlpha = strokeSettings.opacity;
    ctx.strokeStyle = strokeSettings.color;
    ctx.lineWidth = strokeSettings.size;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.globalCompositeOperation = strokeSettings.eraser ? "destination-out" : "source-over";
    const hardness = Number.isFinite(strokeSettings.hardness) ? strokeSettings.hardness : 1;
    ctx.filter = hardness >= 0.99 ? "none" : `blur(${((1 - hardness) * strokeSettings.size * 0.25).toFixed(2)}px)`;
  }

  function strokeDescriptor() {
    const { width, height } = canvas;
    const geometry = {
      points: strokePoints.map(({ x, y }) => ({ nx: x / width, ny: y / height })),
      brushSize: strokeSettings.size / Math.max(width, height),
      ...(strokeSettings.mode === "line" && lineAnchorIndex === 0 && { lineMode: "line" }),
      hardness: Number.isFinite(strokeSettings.hardness) ? strokeSettings.hardness : 1,
      ...(strokeSettings.mask ? { mask: strokeSettings.mask } : {}),
      ...(strokeSettings.eraser && { channels: strokeSettings.channels }),
    };
    if (strokeSettings.eraser) return {
      type: "eraserStroke", ...geometry, restoreTarget: strokeSettings.source?.target ?? "saved",
    };
    const { color, opacity } = strokeSettings;
    const rgb = /^#([a-f0-9]{2})([a-f0-9]{2})([a-f0-9]{2})$/i.exec(color);
    const rgba = /^rgba?\(([^)]+)\)$/i.exec(color);
    const channels = rgb
      ? rgb.slice(1).map((component) => parseInt(component, 16))
      : rgba?.[1].split(",").map(Number);
    if (!channels || channels.length < 3 || !channels.every(Number.isFinite)) return null;
    const [r, g, b, a = 1] = channels;
    return {
      type: "brushStroke",
      ...geometry,
      blendMode: strokeSettings.blendMode,
      ...(strokeSettings.blendMode !== "overlay" && { channelMask: strokeSettings.channels }),
      fillColor: `rgba(${r},${g},${b},${a * opacity})`,
    };
  }

  function eraserReplaySnapshots() {
    const originalSnapshot = strokeSettings.source?.snapshot;
    if (!originalSnapshot) {
      savedSnapshot ??= baselineCanvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    }
    return { initialSnapshot: savedSnapshot, originalSnapshot };
  }

  function reusableStrokeAccumulation(width, height, radius) {
    const blur = Math.max(1, Math.round(radius / 3));
    if (!strokeAccumulation || strokeAccumulation.blurRadius !== blur ||
        strokeAccumulation.accumBuffer.length !== width * height) {
      strokeAccumulation = replayKernels.createStrokeAccumState(width, height, radius);
      return strokeAccumulation;
    }
    strokeAccumulation.lastStampIdx.fill(-1);
    strokeAccumulation.currentPassMax.fill(0);
    strokeAccumulation.accumBuffer.fill(0);
    strokeAccumulation.stampCounter = 0;
    return strokeAccumulation;
  }

  function renderSavedStroke(operation) {
    const { width, height } = canvas;
    const frame = {
      ctx,
      width,
      height,
      mask: () => operation.mask ?? null,
      strokeBuffer: {
        get canvas() {
          return strokeBufferCanvas;
        },
        clear() {
          strokeBufferCanvas ??= replayKernels.createOffscreenCanvas(width, height).canvas;
          const buffer = strokeBufferCanvas.getContext("2d");
          buffer.clearRect(0, 0, width, height);
          return buffer;
        },
      },
    };
    restore(strokeSnapshot);
    if (operation.type === "eraserStroke") {
      replayEraser(operation, { ...frame, ...eraserReplaySnapshots() }, replayKernels);
    } else {
      const [r, g, b, a] = operation.fillColor.slice(5, -1).split(",").map(Number);
      replayBrush(operation, frame, {
        ...replayKernels,
        createStrokeAccumState: reusableStrokeAccumulation,
        resolveOpChannelMask: (op) => op.channelMask ?? { rgb: true, alpha: true },
        parseFillColor: () => [r, g, b, Math.round(255 * a)],
      });
    }
    if (operation.type === "eraserStroke") restoreMaskedChannels(operation.channels, strokeSnapshot);
  }

  // Hard replacement and restore stamps are independent of the stroke bounds.
  // Append only new segments; soft/blended or adjustable line strokes still replay.
  function initIncrementalStroke() {
    incrementalStroke = null;
    if (!renderReplayableStrokes || !strokeSnapshot ||
        strokeSettings.mode === "line" || strokeSettings.hardness < 1 ||
        (!strokeSettings.eraser && strokeSettings.blendMode !== "replace")) return;
    const descriptor = strokeDescriptor();
    if (!descriptor) return;
    const radius = (descriptor.brushSize * Math.max(canvas.width, canvas.height)) / 2;
    if (descriptor.type === "eraserStroke") {
      if (!descriptor.channels.rgb || !descriptor.channels.alpha) return;
      const { initialSnapshot, originalSnapshot } = eraserReplaySnapshots();
      const source = (descriptor.restoreTarget === "original" ? originalSnapshot : null) ?? initialSnapshot;
      if (source) incrementalStroke = { painted: 0, radius, source, tuning: { hardness: 1 } };
      return;
    }
    const [r, g, b, a] = descriptor.fillColor.slice(5, -1).split(",").map(Number);
    incrementalStroke = {
      painted: 0,
      color: [r, g, b, Math.round(255 * a)],
      radius,
      tuning: { hardness: 1, blendMode: "replace", channelMask: strokeSettings.channels },
    };
  }

  function paintNewStrokePoints() {
    const state = incrementalStroke;
    const { width, height } = canvas;
    // Round-trip through normalized coordinates just like project replay.
    const x = (point) => (point.x / width) * width;
    const y = (point) => (point.y / height) * height;
    const points = [];
    const add = (px, py) => points.push([px, py]);
    if (state.painted === 0) {
      add(x(strokePoints[0]), y(strokePoints[0]));
      state.painted = 1;
    }
    for (; state.painted < strokePoints.length; state.painted++) {
      const start = strokePoints[state.painted - 1];
      const end = strokePoints[state.painted];
      stampStrokeSegment(x(start), y(start), x(end), y(end), state.radius, add);
    }
    if (!points.length) return;
    const radius = Math.round(state.radius);
    if (radius < 1) return;
    const mask = strokeSettings.mask;
    const boxes = points.map(([px, py]) => [
      Math.max(0, Math.floor(px - radius)), Math.max(0, Math.floor(py - radius)),
      Math.min(width, Math.ceil(px + radius)), Math.min(height, Math.ceil(py + radius)),
    ]);
    let left = width, top = height, right = 0, bottom = 0;
    for (const [l, t, r, b] of boxes) {
      left = Math.min(left, l);
      top = Math.min(top, t);
      right = Math.max(right, r);
      bottom = Math.max(bottom, b);
    }
    const regionWidth = right - left;
    const regionHeight = bottom - top;
    if (regionWidth <= 0 || regionHeight <= 0) return;
    if (state.bounds) {
      state.bounds.left = Math.min(state.bounds.left, left);
      state.bounds.top = Math.min(state.bounds.top, top);
      state.bounds.right = Math.max(state.bounds.right, right);
      state.bounds.bottom = Math.max(state.bounds.bottom, bottom);
    } else {
      state.bounds = { left, top, right, bottom };
    }
    // Bound readback for scattered points. Preserve the kernel's per-stamp
    // alpha rounding for channel-only edits.
    const { source, color, tuning } = state;
    const partialBrush = tuning.channelMask && (!tuning.channelMask.rgb || !tuning.channelMask.alpha);
    if (partialBrush || regionWidth * regionHeight > 512 * 1024) {
      for (const [px, py] of points) {
        if (source) replayKernels.stampEraserIntoBuffer(ctx, px, py, state.radius, source, width, height, mask, tuning);
        else replayKernels.stampBrushIntoBuffer(ctx, px, py, state.radius, color, width, height, mask, tuning);
      }
      return;
    }
    // One read/write per paint: the same RGBA replaces each touched pixel,
    // even where multiple stamps overlap. Eraser restores from a fixed snapshot.
    const image = ctx.getImageData(left, top, regionWidth, regionHeight);
    const { data } = image;
    const sourceData = source?.data;
    const [r, g, b, alpha] = color ?? [];
    const radiusSquared = radius * radius;
    for (const [index, [px, py]] of points.entries()) {
      const [l, t, rightEdge, bottomEdge] = boxes[index];
      for (let row = t; row < bottomEdge; row++) {
        const dySquared = (row - py) ** 2;
        for (let col = l; col < rightEdge; col++) {
          const dx = col - px;
          if (dx * dx + dySquared > radiusSquared || (mask && mask[row * width + col] !== 255)) continue;
          const offset = 4 * ((row - top) * regionWidth + col - left);
          if (sourceData) {
            const sourceOffset = 4 * (row * source.width + col);
            data[offset] = sourceData[sourceOffset];
            data[offset + 1] = sourceData[sourceOffset + 1];
            data[offset + 2] = sourceData[sourceOffset + 2];
            data[offset + 3] = sourceData[sourceOffset + 3];
          } else {
            data[offset] = r;
            data[offset + 1] = g;
            data[offset + 2] = b;
            data[offset + 3] = alpha;
          }
        }
      }
    }
    ctx.putImageData(image, left, top);
  }

  function scheduleStrokePaint() {
    if (pendingStrokePaint !== null) return;
    pendingStrokePaint = requestAnimationFrame(() => {
      pendingStrokePaint = null;
      if (drawing) redrawStroke();
    });
  }

  function flushStrokePaint() {
    if (pendingStrokePaint === null) return;
    cancelAnimationFrame(pendingStrokePaint);
    pendingStrokePaint = null;
    redrawStroke();
  }

  /** 选区激活时把笔画限定在选区内：选区外恢复成起笔前的像素 */
  function clipStrokeToMask() {
    const mask = strokeSettings?.mask;
    if (!mask || !strokeSnapshot) return;
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const data = image.data;
    const base = strokeSnapshot.data;
    for (let index = 0, offset = 0; index < mask.length; index += 1, offset += 4) {
      if (mask[index]) continue;
      data[offset] = base[offset];
      data[offset + 1] = base[offset + 1];
      data[offset + 2] = base[offset + 2];
      data[offset + 3] = base[offset + 3];
    }
    ctx.putImageData(image, 0, 0);
  }

  /** 通道遮罩：未勾选的通道恢复成起笔前的值 */
  function restoreMaskedChannels(channels = strokeSettings?.channels, baseImage = strokeSnapshot) {
    if (!channels || !baseImage) return;
    if (channels.rgb && channels.alpha) return;
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const data = image.data;
    const base = baseImage.data;
    for (let offset = 0; offset < data.length; offset += 4) {
      if (!channels.rgb) {
        data[offset] = base[offset];
        data[offset + 1] = base[offset + 1];
        data[offset + 2] = base[offset + 2];
      }
      if (!channels.alpha) data[offset + 3] = base[offset + 3];
    }
    ctx.putImageData(image, 0, 0);
  }

  // 按当前笔画点重画整条笔画；零长度线段配圆头笔帽，单击也能留下圆点
  function redrawStroke() {
    if (!strokePoints.length) return;
    if (incrementalStroke) {
      paintNewStrokePoints();
      return;
    }
    if (renderReplayableStrokes && strokeSnapshot) {
      const operation = strokeDescriptor();
      if (operation) {
        renderSavedStroke(operation);
        return;
      }
    }
    const [first] = strokePoints;
    ctx.save();
    applyBrushStyle();
    ctx.beginPath();
    ctx.moveTo(first.x, first.y);
    for (let index = 1; index < strokePoints.length; index += 1) {
      ctx.lineTo(strokePoints[index].x, strokePoints[index].y);
    }
    if (strokePoints.length === 1) ctx.lineTo(first.x, first.y);
    ctx.stroke();
    ctx.restore();
    clipStrokeToMask();
    restoreMaskedChannels();
  }

  function onPointerDown(event) {
    if (!ctx || !enabled) return; // 非画笔类工具不在画布上落笔
    if (event.isPrimary === false) return; // 多指时只跟随主指针
    if (event.button !== 0) return; // 仅左键 / 主指针
    const point = toCanvasPoint(event);
    if (!point) return;
    event.preventDefault();
    if (pendingLineAnchor && event.timeStamp - lineAnchorTime < 350 &&
        Math.hypot(point.x - pendingLineAnchor.x, point.y - pendingLineAnchor.y) < 5) {
      cancelLineAnchor();
      return;
    }

    // Snapshot the mode with the other parameters so one stroke has a single replay record.
    const blendMode = getBrushBlendMode?.() ?? "overlay";
    if (!eraser && blendMode !== "overlay" && !channelMask.rgb && !channelMask.alpha) return;
    // 起笔时保存一次快照，移动过程中不再入栈
    strokeSnapshot = snapshot();
    ctx.save();
    ctx.strokeStyle = brush.color;
    strokeSettings = {
      ...brush,
      ...strokeGeometry,
      color: ctx.strokeStyle,
      eraser,
      source: eraser ? getEraserSource?.() : null,
      blendMode,
      mask: getStrokeMask?.(),
      channels: (eraser || blendMode === "overlay") && renderReplayableStrokes
        ? { rgb: true, alpha: true }
        : { ...channelMask },
    };
    ctx.restore();
    linePointerStart = strokeSettings.mode === "line" ? point : null;
    startedFromLineAnchor = Boolean(linePointerStart && pendingLineAnchor);
    strokePoints = [startedFromLineAnchor ? pendingLineAnchor : point];
    cancelLineAnchor();
    lineAnchorIndex = 0;
    lastPoint = point;
    drawing = true;
    pointerId = event.pointerId;
    try {
      canvas.setPointerCapture?.(event.pointerId);
    } catch (error) {
      console.warn("[canvas-editor] 指针捕获失败:", error?.message ?? error);
    }
    if (startedFromLineAnchor) updateLineEndpoint(point);
    initIncrementalStroke();
    if (!linePointerStart || startedFromLineAnchor) redrawStroke();
  }

  function snapLineEndpoint(start, point, snapDegrees) {
    let end = point;
    const distance = Math.hypot(point.x - start.x, point.y - start.y);
    if (snapDegrees && distance >= 1) {
      const step = (snapDegrees * Math.PI) / 180;
      const angle = Math.round(Math.atan2(point.y - start.y, point.x - start.x) / step) * step;
      end = { x: start.x + distance * Math.cos(angle), y: start.y + distance * Math.sin(angle) };
    }
    return end;
  }

  function updateLineEndpoint(point) {
    strokePoints[lineAnchorIndex + 1] = snapLineEndpoint(strokePoints[lineAnchorIndex], point, strokeSettings.snapDegrees);
  }

  function onPointerMove(event) {
    if (!ctx || !enabled) return;
    if (!drawing) {
      const point = pendingLineAnchor && toCanvasPoint(event);
      if (point) onLinePreview?.(pendingLineAnchor, snapLineEndpoint(pendingLineAnchor, point, strokeGeometry.snapDegrees));
      return;
    }
    if (event.pointerId !== pointerId) return;
    const point = toCanvasPoint(event);
    if (!point) return;
    if (point.x === lastPoint.x && point.y === lastPoint.y) return;
    event.preventDefault();

    if (strokeSettings.mode === "line" && strokeSnapshot) {
      updateLineEndpoint(point);
    } else {
      strokePoints.push(point);
    }
    if (strokeSnapshot) {
      // 用起笔快照重建，避免半透明笔画逐段叠加后变深
      if (renderReplayableStrokes) scheduleStrokePaint();
      else {
        ctx.putImageData(strokeSnapshot, 0, 0);
        redrawStroke();
      }
    } else {
      // 无快照（跨域污染）时退化为逐段叠加
      ctx.save();
      applyBrushStyle();
      ctx.beginPath();
      ctx.moveTo(lastPoint.x, lastPoint.y);
      ctx.lineTo(point.x, point.y);
      ctx.stroke();
      ctx.restore();
    }
    lastPoint = point;
  }

  function trimStrokeHistory(image, bounds) {
    if (!image || !bounds) return { image, area: null };
    const { left: x, top: y, right, bottom } = bounds;
    const width = right - x, height = bottom - y;
    if (width * height >= image.width * image.height * 0.75) return { image, area: null };
    const patch = new ImageData(width, height, { colorSpace: image.colorSpace });
    for (let row = 0; row < height; row++) {
      const start = 4 * ((y + row) * image.width + x);
      patch.data.set(image.data.subarray(start, start + 4 * width), 4 * row * width);
    }
    return { image: patch, area: { x, y, width, height } };
  }

  function onPointerEnd(event) {
    if (!drawing) return;
    if (event && event.pointerId !== pointerId) return;
    flushStrokePaint();
    const point = event?.type === "pointerup" ? toCanvasPoint(event) : null;
    const awaitingEndpoint = point && linePointerStart && strokeSettings.mode === "line" &&
      !startedFromLineAnchor && Math.hypot(point.x - linePointerStart.x, point.y - linePointerStart.y) <= 5;
    if (awaitingEndpoint) {
      pendingLineAnchor = linePointerStart;
      lineAnchorTime = event.timeStamp;
    }
    if (point && linePointerStart && !awaitingEndpoint && strokeSettings.mode === "line" && strokeSnapshot) {
      updateLineEndpoint(point);
      if (!renderReplayableStrokes) ctx.putImageData(strokeSnapshot, 0, 0);
      redrawStroke();
    }
    const operation = awaitingEndpoint ? null : strokeDescriptor();
    if (awaitingEndpoint && strokeSnapshot) restore(strokeSnapshot);

    const history = trimStrokeHistory(strokeSnapshot, incrementalStroke?.bounds);
    drawing = false;
    incrementalStroke = null;
    strokeAccumulation = null;
    strokePoints = [];
    strokeSettings = null;
    lastPoint = null;
    if (pointerId !== null) {
      try {
        canvas.releasePointerCapture?.(pointerId);
      } catch (error) {
        console.warn("[canvas-editor] 释放指针捕获失败:", error?.message ?? error);
      }
    }
    pointerId = null;
    strokeSnapshot = null;
    if (awaitingEndpoint) return;
    pushHistory("笔画", history.image, operation, history.area);
    emit("笔画");
  }

  function hideLinePreview() {
    onLinePreview?.(null);
  }

  // ---------- 绑定 ----------

  function attach() {
    if (attached) return;
    if (!ctx) {
      console.warn("[canvas-editor] 无 2d 上下文，跳过绑定");
      return;
    }
    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerleave", hideLinePreview);
    canvas.addEventListener("dblclick", cancelLineAnchor);
    canvas.addEventListener("pointerup", onPointerEnd);
    canvas.addEventListener("pointercancel", onPointerEnd);
    // 触摸绘制时禁止页面滚动
    previousTouchAction = canvas.style.touchAction;
    canvas.style.touchAction = "none";
    attached = true;
  }

  function detach() {
    if (!attached) return;
    canvas.removeEventListener("pointerdown", onPointerDown);
    canvas.removeEventListener("pointermove", onPointerMove);
    canvas.removeEventListener("pointerleave", hideLinePreview);
    canvas.removeEventListener("dblclick", cancelLineAnchor);
    canvas.removeEventListener("pointerup", onPointerEnd);
    canvas.removeEventListener("pointercancel", onPointerEnd);
    canvas.style.touchAction = previousTouchAction;
    attached = false;
    if (drawing) onPointerEnd(null);
  }

  return {
    loadFrame,
    setBrush,
    setStrokeGeometry,
    isDrawing: () => drawing,
    setEraser,
    setEnabled,
    setChannelMask,
    applyOperation,
    recordHistory,
    attach,
    detach,
    undo,
    redo,
    canUndo,
    canRedo,
    clear,
    flush,
    getHistoryLabels,
    getRevision: () => revision,
    getPendingOperations,
  };
}
