import { createFrame } from "../utils/state.mjs";
import { createWorkspaceArchiveEdit, editableArchive } from "../utils/project-edit.mjs";
import { releaseCanvas } from "../../../runtime/runtime/canvas-resize.mjs";

/**
 * Stage independent base rasters without copying the source's operations or undo stack.
 * Nothing enters the workspace until every raster has been encoded successfully.
 */
export async function stageEditorFrames(frames, source, images, suffix) {
  const context = frames.map(editableArchive).find(Boolean)?.context;
  const layers = context?.layers;
  if (context && !context.registry.some((layer) => layer?.id === "L0" && layer.visible !== false)) {
    throw new Error("请先显示默认图层，以便显示新帧的底图");
  }
  const { width, height, duration, workspaceOrder } = source;
  const base = (source.fileName || source.name || "frame").replace(/\.[^.]+$/, "");
  const names = new Set(frames.map((frame) => frame.fileName ?? frame.name));
  const staged = [];
  let sequence = 1;
  try {
    for (const image of images) {
      let name;
      do name = base + "-" + suffix + "-" + sequence++ + ".png";
      while (names.has(name));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const frame = {
        ...createFrame({ canvas, width, height, duration, name }),
        fileName: name,
        workspaceOrder,
      };
      staged.push(frame);
      canvas
        .getContext("2d")
        .drawImage(image, Math.floor((width - image.width) / 2), Math.floor((height - image.height) / 2));
      if (context) frame.archiveEdit = await createWorkspaceArchiveEdit(frame, frames, context);
    }
    if (context?.layers !== layers) throw new Error("工程图层已更改，请重试");
    return staged;
  } catch (error) {
    for (const { canvas } of staged) releaseCanvas(canvas);
    throw error;
  }
}
