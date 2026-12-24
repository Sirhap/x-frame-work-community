// UPNG's browser build uses window for itself and pako. Only the dedicated worker global is aliased.
self.window = self;
importScripts(
  "/static/vendor/pako-1.0.11-pako.min.js",
  "/static/vendor/upng-js-2.1.0-UPNG.min.js",
);

/** 按 PNG 块结构（[长度 4][类型 4][数据][CRC 4]）逐块查找，返回类型字段下标 */
function findChunkType(bytes, type) {
  let offset = 8; // 跳过 8 字节 PNG 签名
  while (offset + 12 <= bytes.length) {
    const length =
      ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>>
      0;
    const current = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7],
    );
    if (current === type) return offset + 4;
    offset += 12 + length;
  }
  return -1;
}

/**
 * 改写 APNG 的循环次数。UPNG.encode 的第 4 个参数是调色板颜色数而不是循环次数，
 * 而 acTL 的 num_plays 被固定写成 0（无限循环），所以只能做字节后处理。
 */
function patchApngLoop(buffer, loop) {
  const bytes = new Uint8Array(buffer);
  // 0 本身就是 UPNG 写出的无限循环，直接返回原字节，保证默认产物不变
  if (!(loop > 0)) return bytes;
  // acTL 结构：[长度 4][类型 4][帧数 4][循环次数 4][CRC 4]，单帧 APNG 没有该块
  const typeOffset = findChunkType(bytes, "acTL");
  if (typeOffset < 0) return bytes;
  const playsOffset = typeOffset + 8;
  for (let index = 0; index < 4; index += 1) {
    bytes[playsOffset + index] = (loop >>> (24 - index * 8)) & 0xff;
  }
  // 数据变了要重算 CRC，覆盖范围是「类型 + 数据」共 12 字节
  const checksum = globalThis.UPNG.crc.crc(bytes, typeOffset, 12);
  for (let index = 0; index < 4; index += 1) {
    bytes[typeOffset + 12 + index] = (checksum >>> (24 - index * 8)) & 0xff;
  }
  return bytes;
}

self.onmessage = ({ data: job }) => {
  try {
    const { buffers, width, height, paletteSize, delays, loop } = job;
    const result = patchApngLoop(UPNG.encode(buffers, width, height, paletteSize, delays), loop).buffer;
    self.postMessage({ result }, [result]);
  } catch (error) {
    self.postMessage({ error: error?.message || "APNG 编码失败" });
  }
};
