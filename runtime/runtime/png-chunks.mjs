export const pngSignature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value;
});

/** Write a PNG chunk with a freshly computed CRC. fdAT includes its sequence number. */
export function encodePngChunk(type, payload, sequence) {
  const prefixLength = sequence === undefined ? 0 : 4;
  const length = prefixLength + payload.byteLength;
  const chunk = new Uint8Array(length + 12);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, length);
  for (let index = 0; index < 4; index++) chunk[4 + index] = type.charCodeAt(index);
  if (prefixLength) view.setUint32(8, sequence);
  chunk.set(payload, 8 + prefixLength);
  let crc = 0xffffffff;
  for (let index = 4; index < 8 + length; index++) {
    crc = crcTable[(crc ^ chunk[index]) & 255] ^ (crc >>> 8);
  }
  view.setUint32(8 + length, crc ^ 0xffffffff);
  return chunk;
}
