/** Whether a workspace overlay contributes pixels to the composite. */
export function hasGlobalLayerContent(layer) {
  return Boolean(layer?.visible && layer.painted && layer.canvas?.width > 0 && layer.canvas.height > 0);
}

/** Composite visible workspace overlays over a source without modifying its pixels. */
export function compositeGlobalLayers(source, layers, output = null) {
  if (!source || !layers?.some(hasGlobalLayerContent)) return source;
  const canvas = output ?? document.createElement("canvas");
  if (canvas.width !== source.width) canvas.width = source.width;
  if (canvas.height !== source.height) canvas.height = source.height;
  const context = canvas.getContext("2d");
  if (output) context.clearRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0);
  for (const layer of layers) {
    if (hasGlobalLayerContent(layer)) context.drawImage(layer.canvas, 0, 0);
  }
  return canvas;
}

/** Prepare the export frames and reuse the original workset when no overlay contributes pixels. */
export function compositeFramesWithGlobalLayers(frames, layers) {
  if (!layers?.some(hasGlobalLayerContent)) return frames;
  return frames.map((frame) => ({ ...frame, canvas: compositeGlobalLayers(frame.canvas, layers) }));
}
