/**
 * 计算把源矩形适配进目标画布时的缩放与偏移。
 *
 * @param {number} sourceWidth
 * @param {number} sourceHeight
 * @param {number} targetWidth
 * @param {number} targetHeight
 * @param {{mode?: string, scale?: number|null, scaleX?: number|null,
 *          scaleY?: number|null, offsetX?: number|null, offsetY?: number|null}} [options]
 * @returns {{ox: number, oy: number, drawW: number, drawH: number}}
 */
export function computeFitGeometry(
  sourceWidth,
  sourceHeight,
  targetWidth,
  targetHeight,
  options
) {
  if ("stretch" === ((options && options["mode"]) || "fit"))
    return { ox: 0x0, oy: 0x0, drawW: targetWidth, drawH: targetHeight };
  const containScale = Math["min"](targetWidth / sourceWidth, targetHeight / sourceHeight),
    uniformScale = options && null != options["scale"] ? options["scale"] : containScale,
    scaleX = options && null != options["scaleX"] ? options["scaleX"] : uniformScale,
    scaleY = options && null != options["scaleY"] ? options["scaleY"] : uniformScale,
    drawW = Math["round"](sourceWidth * scaleX),
    drawH = Math["round"](sourceHeight * scaleY);
  return {
    ox: options && null != options["offsetX"] ? options["offsetX"] : Math["round"]((targetWidth - drawW) / 0x2),
    oy: options && null != options["offsetY"] ? options["offsetY"] : Math["round"]((targetHeight - drawH) / 0x2),
    drawW: drawW,
    drawH: drawH,
  };
}
