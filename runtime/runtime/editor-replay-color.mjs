export function replayFloodFill(op, frame, kernels) {
  const { ctx, width, height } = frame;
  const color = kernels.parseFillColor(op.fillColor);
  const mask = frame.mask(op);
  const blendMode = op.blendMode ?? "replace";
  const channelMask = blendMode === "overlay" ? { rgb: true, alpha: true } : kernels.resolveOpChannelMask(op);
  const restoreEdges = blendMode === "replace" && channelMask.rgb && channelMask.alpha;
  return kernels.runFloodFill(ctx, op.nx * width, op.ny * height, color, op.tolerance, width, height, mask, {
    blendMode,
    channelMask,
    edgeRestoreRadius: restoreEdges ? (op.edgeRestoreRadius ?? 0) : 0,
    edgeRestoreMode: op.edgeRestoreMode ?? 0,
  });
}
