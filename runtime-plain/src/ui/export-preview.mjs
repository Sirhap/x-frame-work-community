import {
  framesNeedDither,
  hardThresholdAlpha,
  orderedDitherAlpha,
} from "../../../runtime/runtime/gif-dither.mjs";
import { animationFrameDelays } from "../core/export-options.mjs";
import { resizeCustomExportFrames } from "./export-geometry.mjs";
import { releaseCanvas } from "../../../runtime/runtime/canvas-resize.mjs";

/** Use local time for a new export name, as shown in the download field. */
export function timestampedExportName(now = new Date()) {
  const pair = (value) => String(value).padStart(2, "0");
  const date = now.getFullYear() + pair(now.getMonth() + 1) + pair(now.getDate());
  return (
    "video-frames-" + date + "-" + pair(now.getHours()) + pair(now.getMinutes()) + pair(now.getSeconds())
  );
}

/** Draw the chosen export geometry, keeping the preview surface within the 512 px long-side limit. */
export function renderExportPreview(canvas, source, target, gif, paintCached) {
  const width = target?.width || source.width;
  const height = target?.height || source.height;
  // Keep the full output size: comparison may need a different shared scale for larger references.
  canvas.dataset.outputWidth = width;
  canvas.dataset.outputHeight = height;
  const ratio = Math.min(1, 512 / Math.max(width, height));
  const previewWidth = Math.max(1, Math.round(width * ratio));
  const previewHeight = Math.max(1, Math.round(height * ratio));
  if (canvas.width !== previewWidth) canvas.width = previewWidth;
  if (canvas.height !== previewHeight) canvas.height = previewHeight;
  canvas.parentElement.style.width = previewWidth + "px";
  const label = width + " × " + height;
  // A prepared GIF frame already covers the whole preview, including its transparent pixels.
  if (paintCached?.()) return label;
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, previewWidth, previewHeight);
  ctx.imageSmoothingEnabled = false;
  const raster = target?.resize ? resizeCustomExportFrames([{ canvas: source }], target)[0].canvas : source;
  try {
    ctx.drawImage(raster, 0, 0, previewWidth, previewHeight);
    if (gif) {
      // Only modify the reduced preview. The export source keeps its original semi-transparent pixels.
      const pixels = ctx.getImageData(0, 0, previewWidth, previewHeight);
      const mode = gif.gifExportAlphaMode;
      const dither = mode === "dither" || (mode === "auto" && framesNeedDither([pixels]));
      const filter = dither ? orderedDitherAlpha : hardThresholdAlpha;
      filter(pixels, gif.gifAlphaThreshold);
      ctx.putImageData(pixels, 0, 0);
    }
  } finally {
    if (raster !== source) releaseCanvas(raster);
  }
  return label;
}

/** Bind a focusable preview slider. Playback may also update the thumb through the returned setter. */
export function previewSlider(slider, label, min, max, step, change) {
  const area = slider.querySelector(".uni-slider-tap-area");
  const track = slider.querySelector(".uni-slider-track");
  const thumbs = slider.querySelectorAll(".uni-slider-thumb,.uni-slider-handle");
  slider.setAttribute("role", "slider");
  slider.setAttribute("aria-label", label);
  slider.setAttribute("aria-valuemin", min);
  slider.setAttribute("aria-valuemax", max);
  const fixed = min === max;
  slider.setAttribute("aria-disabled", String(fixed));
  slider.tabIndex = fixed ? -1 : 0;
  slider.style.touchAction = "pan-y";
  let value = min;
  function sync(next) {
    value = next;
    // A single frame fills the timeline but has no traversable interval.
    const percent = (fixed ? 50 : ((value - min) * 100) / (max - min)) + "%";
    for (const thumb of thumbs) thumb.style.left = percent;
    track.style.width = fixed ? "100%" : percent;
    slider.setAttribute("aria-valuenow", String(value));
  }
  if (fixed) return sync;
  function move(next) {
    const snapped = Math.round(next / step) * step;
    const clamped = Math.max(min, Math.min(max, Number(snapped.toFixed(2))));
    if (clamped === value) return;
    sync(clamped);
    change(clamped);
  }
  function seek(event) {
    const { left, width } = area.getBoundingClientRect();
    if (width > 0) move(min + ((event.clientX - left) / width) * (max - min));
  }
  slider.onpointerdown = (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    slider.setPointerCapture(event.pointerId);
    seek(event);
  };
  slider.onpointermove = (event) => {
    if (slider.hasPointerCapture(event.pointerId)) seek(event);
  };
  slider.onkeydown = (event) => {
    const positions = {
      Home: min,
      End: max,
      ArrowLeft: value - step,
      ArrowDown: value - step,
      ArrowRight: value + step,
      ArrowUp: value + step,
    };
    if (!Object.hasOwn(positions, event.key)) return;
    event.preventDefault();
    move(positions[event.key]);
  };
  return sync;
}

/** Preview timing is millisecond-based; GIF centisecond quantization only belongs in the encoder. */
export function exportPreviewTiming(format, frames, options, freeSpeed) {
  const delays =
    freeSpeed != null
      ? frames.map(() => 550 - freeSpeed)
      : options.sourceTiming
        ? animationFrameDelays(format, frames, options)
        : frames.map(() => Math.round(1000 / options.fps));
  const seconds = delays.reduce((sum, ms) => sum + ms, 0) / 1000;
  const time =
    seconds >= 60
      ? Math.floor(Math.round(seconds) / 60) + "m " + (Math.round(seconds) % 60) + "s"
      : seconds.toFixed(seconds < 1 ? 2 : Number.isInteger(seconds) ? 0 : 1) + "s";
  const rate = freeSpeed != null || options.sourceTiming ? "·" : "· " + options.fps + " fps ·";
  const loopLabel = ["gif", "scml", "svg"].includes(format) && !options.loop;
  const prefix =
    ["mp4", "webm", "apng"].includes(format) && !options.sourceTiming ? "" : loopLabel ? "循环 " : "时长 ";
  return { delays, rate, duration: prefix + time };
}
