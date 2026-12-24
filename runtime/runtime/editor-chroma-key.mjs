import { cleanChromaKey } from "./pixel-operations.mjs";

/** Apply the cleanup and optional despill while retaining source RGB outside the selection. */
export function createChromaKeyCleanup({ parseFillColor, applyMainBandDespill }) {
  return async function applyChromaKeyClean(image, key, fill, strength, softness, options = {}) {
    const mask = options?.mask || null;
    const despill = Number.isFinite(options?.despillStrength) ? options.despillStrength : 70;
    const keyColor = [key[0], key[1], key[2]];
    const cleaned = await cleanChromaKey(image, keyColor, parseFillColor(fill), strength, softness, { mask });
    if (despill > 0) {
      const raster = { data: cleaned.data, width: cleaned.width, height: cleaned.height };
      applyMainBandDespill(raster, { type: "despill", refColor: keyColor, strength: despill / 100 });
      if (mask) {
        for (let pixel = 0; pixel < cleaned.width * cleaned.height; pixel++) {
          if (mask[pixel] !== 0) continue;
          const offset = pixel * 4;
          cleaned.data.set(image.data.subarray(offset, offset + 3), offset);
        }
      }
    }
    if (typeof ImageData !== "function" || cleaned instanceof ImageData) return cleaned;
    return new ImageData(cleaned.data, cleaned.width, cleaned.height);
  };
}
