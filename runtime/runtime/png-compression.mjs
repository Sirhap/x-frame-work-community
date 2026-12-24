import { LEVEL_OFF, LEVEL_PROFILES, normalizeCompressionLevel } from "../assets/local-zopfli-level.js";
import { encodePngChunk, pngSignature } from "./png-chunks.mjs";
import { createZlibRecompressor } from "./zopfli-client.mjs";

function concat(parts) {
  const merged = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    merged.set(part, offset);
    offset += part.length;
  }
  return merged;
}

function readChunks(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks = [];
  for (let offset = pngSignature.length; offset + 8 <= bytes.length;) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    const start = offset + 8;
    const end = start + length + 4;
    if (end > bytes.length) throw new Error("chunk length exceeds buffer at offset " + offset);
    if (type === "fdAT" && length < 4) throw new Error("fdAT too short at offset " + offset);
    chunks.push({ offset, end, type, payload: bytes.subarray(start, start + length) });
    if (type === "IEND") break;
    offset = end;
  }
  return chunks;
}

function loadPako(loadPng) {
  if (window.pako) return Promise.resolve();
  return new Promise((resolve, reject) => {
    loadPng((status) => {
      if (status === "loaded") resolve();
      else if (status === "failed") reject(new Error("pako load failed"));
    });
  });
}

/** Replace PNG/APNG compressed pixel streams while preserving other chunks. */
export function createPngCompressor({ loadPng, log }) {
  const recompress = createZlibRecompressor(log);
  let pending = Promise.resolve();

  async function recompressPng(bytes, profile, { onProgress, abortSignal }) {
    if (abortSignal?.aborted) return bytes;
    if (!pngSignature.every((byte, index) => bytes[index] === byte)) return bytes;
    let chunks;
    try {
      chunks = readChunks(bytes);
      await loadPako(loadPng);
    } catch (error) {
      log("[png-zopfli]", error.message);
      return bytes;
    }
    if (!window.pako) return bytes;
    const pixelChunks = chunks.filter(({ type }) => type === "IDAT" || type === "fdAT").length;
    const output = [bytes.subarray(0, pngSignature.length)];
    let processed = 0;
    let changed = false;

    for (let index = 0; index < chunks.length;) {
      if (abortSignal?.aborted) return bytes;
      const first = chunks[index++];
      if (first.type === "IDAT") {
        const payloads = [first.payload];
        let end = first.end;
        while (chunks[index]?.type === "IDAT") {
          const next = chunks[index++];
          payloads.push(next.payload);
          end = next.end;
        }
        onProgress?.(processed, pixelChunks);
        const compressed = await recompress(concat(payloads), profile, abortSignal);
        if (compressed) {
          output.push(encodePngChunk("IDAT", compressed));
          changed = true;
        } else {
          output.push(bytes.subarray(first.offset, end));
        }
        processed += payloads.length;
        await new Promise((resolve) => setTimeout(resolve, 0));
      } else if (first.type === "fdAT") {
        onProgress?.(processed, pixelChunks);
        const compressed = await recompress(first.payload.subarray(4), profile, abortSignal);
        if (compressed) {
          const sequence = new DataView(first.payload.buffer, first.payload.byteOffset).getUint32(0);
          output.push(encodePngChunk("fdAT", compressed, sequence));
          changed = true;
        } else {
          output.push(bytes.subarray(first.offset, first.end));
        }
        processed++;
      } else {
        output.push(bytes.subarray(first.offset, first.end));
      }
    }
    if (abortSignal?.aborted || !pixelChunks) return bytes;
    onProgress?.(pixelChunks, pixelChunks);
    if (!changed) return bytes;
    const merged = concat(output);
    return merged.length < bytes.length ? merged : bytes;
  }

  async function compressBytes(input, level, options = {}) {
    const normalized = normalizeCompressionLevel(level);
    if (normalized === LEVEL_OFF) return input;
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    const next = pending.then(() => recompressPng(bytes, LEVEL_PROFILES[normalized], options));
    pending = next.catch(() => {});
    return next;
  }

  async function compressBlob(blob, level, options = {}) {
    const normalized = normalizeCompressionLevel(level);
    if (normalized === LEVEL_OFF) return { blob, compressionFailed: false };
    try {
      const original = await blob.arrayBuffer();
      const compressed = await compressBytes(original, normalized, options);
      if (compressed.length >= original.byteLength) return { blob, compressionFailed: true };
      return { blob: new Blob([compressed], { type: blob.type || "image/png" }), compressionFailed: false };
    } catch (error) {
      log("[png-zopfli] compressPngBlob failed:", error.message);
      return { blob, compressionFailed: true };
    }
  }

  return { compressBytes, compressBlob };
}
