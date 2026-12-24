/**
 * Pick a shared background from the four corners of a composited frame.
 * @param {HTMLCanvasElement | OffscreenCanvas} canvas
 * @returns {{strategy: "transparent" | "solid", color: string | null}}
 */
export function detectCanvasCornerFill(canvas) {
  const transparent = { strategy: "transparent", color: null };
  const { width, height } = canvas;
  if (width <= 0 || height <= 0) return transparent;
  const context = canvas.getContext("2d");
  if (!context) return transparent;

  const corners = [
    [0, 0],
    [width - 1, 0],
    [0, height - 1],
    [width - 1, height - 1],
  ];
  let color = null;
  for (const [x, y] of corners) {
    const [r, g, b, alpha] = context.getImageData(x, y, 1, 1).data;
    if (alpha !== 255) return transparent;

    // Quantize colors downward by 16 so a variation within one bin still agrees.
    const quantized =
      "#" +
      [r, g, b]
        .map((channel) => (channel & 0xf0).toString(16).padStart(2, "0"))
        .join("")
        .toUpperCase();
    if (color !== null && color !== quantized) return transparent;
    color = quantized;
  }
  return { strategy: "solid", color };
}
