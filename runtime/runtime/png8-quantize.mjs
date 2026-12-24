function encodeIndexedPng(encoder, context, width, height) {
  const { data } = context.getImageData(0, 0, width, height);
  return new Blob([encoder.encode([data.buffer], width, height, 256)], { type: "image/png" });
}

/** Encode a canvas with the local 256-color PNG encoder. */
export async function quantizeCanvasToPng8(canvas, { UPNG, pako }) {
  if (UPNG == null || pako == null) return null;
  try {
    const { width, height } = canvas;
    return encodeIndexedPng(UPNG, canvas.getContext("2d"), width, height);
  } catch {
    return null;
  }
}

export async function quantizeBlobToPng8(blob, { windowRef, documentRef, decodeImage }) {
  const { UPNG, pako } = windowRef;
  if (UPNG == null || pako == null) return null;
  try {
    const image = await decodeImage(blob);
    const canvas = documentRef.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    return encodeIndexedPng(UPNG, context, image.naturalWidth, image.naturalHeight);
  } catch {
    return null;
  }
}
