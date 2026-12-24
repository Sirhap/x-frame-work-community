import { detectCanvasCornerFill } from "./canvas-corner-fill.mjs";
import { releaseCanvas, resizeImageToCanvas } from "./canvas-resize.mjs";

const MAX_CANVAS_SIDE = 8192;
const MAX_CANVAS_PIXELS = 33_554_432;

/** Prepare fresh frame canvases so a failed conversion never partially alters the workset. */
export function refitFrameCanvases(
  frames,
  width,
  height,
  { algorithm = "smooth", draw, sample = frames[0]?.canvas } = {},
) {
  const maxSide = frames.reduce(
    (limit, { canvas }) => Math.max(limit, canvas.width, canvas.height),
    MAX_CANVAS_SIDE,
  );
  const maxArea = frames.reduce(
    (limit, { canvas }) => Math.max(limit, canvas.width * canvas.height),
    MAX_CANVAS_PIXELS,
  );
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > maxSide ||
    height > maxSide ||
    width * height > maxArea
  ) {
    throw new RangeError("画布尺寸超出支持范围");
  }

  const drawOptions = draw ?? { mode: "fit", scaleX: 1, scaleY: 1, fill: detectCanvasCornerFill(sample) };
  const refitted = [];
  try {
    for (const frame of frames) {
      const canvas = resizeImageToCanvas(frame.canvas, width, height, algorithm, drawOptions);
      if (!canvas) throw new Error(`无法适配帧 ${frame.name}`);
      refitted.push({ ...frame, canvas, width, height, archiveEdit: null });
    }
    return refitted;
  } catch (error) {
    for (const frame of refitted) releaseCanvas(frame.canvas);
    throw error;
  }
}
