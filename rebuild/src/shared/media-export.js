import {
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  QUALITY_LOW,
  QUALITY_MEDIUM,
  QUALITY_VERY_HIGH,
  QUALITY_VERY_LOW,
  Quality,
  WebMOutputFormat,
  getFirstEncodableVideoCodec,
} from "mediabunny";

const PNG_SIGNATURE = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const textEncoder = new TextEncoder();

const DEFLATE_LENGTH_BASES = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195,
  227, 258,
];
const DEFLATE_LENGTH_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const DEFLATE_DIST_BASES = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097,
  6145, 8193, 12289, 16385, 24577,
];
const DEFLATE_DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
];

let crc32Table = null;
let fixedLitLenReversed = null;

/** 生成并缓存 IEEE 802.3 CRC-32 查找表。 */
function getCrc32Table() {
  if (crc32Table) return crc32Table;
  crc32Table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let bit = 0; bit < 8; bit++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crc32Table[i] = c >>> 0;
  }
  return crc32Table;
}

/** 计算字节序列的 CRC-32 校验和。 */
function crc32(bytes) {
  const table = getCrc32Table();
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** 计算 RFC 1950 Adler-32 校验和。 */
function adler32(bytes) {
  let a = 1;
  let b = 0;
  const MOD = 65521;
  let i = 0;
  while (i < bytes.length) {
    const end = Math.min(bytes.length, i + 5552);
    for (; i < end; i++) {
      a += bytes[i];
      b += a;
    }
    a %= MOD;
    b %= MOD;
  }
  return ((b << 16) | a) >>> 0;
}

function reverseBits(code, length) {
  let result = 0;
  for (let i = 0; i < length; i++) {
    result = (result << 1) | (code & 1);
    code >>>= 1;
  }
  return result;
}

function getFixedLitLenCodes() {
  if (fixedLitLenReversed) return fixedLitLenReversed;
  const codes = new Uint16Array(288);
  const lengths = new Uint8Array(288);
  for (let i = 0; i <= 143; i++) {
    codes[i] = reverseBits(0x30 + i, 8);
    lengths[i] = 8;
  }
  for (let i = 144; i <= 255; i++) {
    codes[i] = reverseBits(0x190 + (i - 144), 9);
    lengths[i] = 9;
  }
  for (let i = 256; i <= 279; i++) {
    codes[i] = reverseBits(i - 256, 7);
    lengths[i] = 7;
  }
  for (let i = 280; i <= 287; i++) {
    codes[i] = reverseBits(0xc0 + (i - 280), 8);
    lengths[i] = 8;
  }
  fixedLitLenReversed = { codes, lengths };
  return fixedLitLenReversed;
}

class BitWriter {
  constructor() {
    this.bytes = [];
    this.bitBuffer = 0;
    this.bitCount = 0;
  }

  writeBits(value, count) {
    this.bitBuffer |= value << this.bitCount;
    this.bitCount += count;
    while (this.bitCount >= 8) {
      this.bytes.push(this.bitBuffer & 0xff);
      this.bitBuffer >>>= 8;
      this.bitCount -= 8;
    }
  }

  flushByte() {
    if (this.bitCount > 0) {
      this.bytes.push(this.bitBuffer & 0xff);
      this.bitBuffer = 0;
      this.bitCount = 0;
    }
  }
}

function findLengthCode(length) {
  for (let i = 0; i < DEFLATE_LENGTH_BASES.length; i++) {
    const base = DEFLATE_LENGTH_BASES[i];
    const next = i + 1 < DEFLATE_LENGTH_BASES.length ? DEFLATE_LENGTH_BASES[i + 1] : 259;
    if (length >= base && length < next) {
      return { code: 257 + i, extraBits: DEFLATE_LENGTH_EXTRA[i], extraVal: length - base };
    }
  }
  return { code: 285, extraBits: 0, extraVal: 0 };
}

function findDistanceCode(distance) {
  for (let i = 0; i < DEFLATE_DIST_BASES.length; i++) {
    const base = DEFLATE_DIST_BASES[i];
    const next = i + 1 < DEFLATE_DIST_BASES.length ? DEFLATE_DIST_BASES[i + 1] : 32769;
    if (distance >= base && distance < next) {
      return { code: i, extraBits: DEFLATE_DIST_EXTRA[i], extraVal: distance - base };
    }
  }
  return { code: 29, extraBits: 13, extraVal: distance - 24577 };
}

/** 构造 RFC 1950 未压缩存储块（compressionLevel === 0）。 */
function encodeZlibStored(data) {
  const maxBlock = 65535;
  const blockCount = Math.max(1, Math.ceil(data.length / maxBlock));
  const out = new Uint8Array(2 + data.length + blockCount * 5 + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let offset = 2;
  let pos = 0;
  for (let b = 0; b < blockCount; b++) {
    const len = Math.min(maxBlock, data.length - pos);
    const isFinal = b === blockCount - 1 ? 1 : 0;
    const nlen = ~len & 0xffff;
    out[offset++] = isFinal;
    out[offset++] = len & 0xff;
    out[offset++] = (len >>> 8) & 0xff;
    out[offset++] = nlen & 0xff;
    out[offset++] = (nlen >>> 8) & 0xff;
    if (len > 0) {
      out.set(data.subarray(pos, pos + len), offset);
      offset += len;
      pos += len;
    }
  }
  const sum = adler32(data);
  out[offset++] = (sum >>> 24) & 0xff;
  out[offset++] = (sum >>> 16) & 0xff;
  out[offset++] = (sum >>> 8) & 0xff;
  out[offset++] = sum & 0xff;
  return out;
}

/** 使用纯 JS LZ77 + Fixed Huffman 将数据编码为 RFC 1950 zlib 流。 */
function deflateZlib(data, level = 6) {
  const clampedLevel = Math.max(0, Math.min(9, Math.round(Number(level) || 0)));
  if (clampedLevel === 0 || data.length === 0) {
    return encodeZlibStored(data);
  }

  const maxChain = clampedLevel <= 2 ? 4 : clampedLevel <= 5 ? 16 : clampedLevel <= 7 ? 48 : 128;
  const goodMatch = clampedLevel >= 8 ? 64 : clampedLevel >= 5 ? 24 : 8;
  const { codes: litCodes, lengths: litLengths } = getFixedLitLenCodes();

  const writer = new BitWriter();
  writer.writeBits(1, 1); // BFINAL = 1
  writer.writeBits(1, 2); // BTYPE = 01 (Fixed Huffman)

  const hashSize = 1 << 15;
  const hashMask = hashSize - 1;
  const head = new Int32Array(hashSize).fill(-1);
  const prev = new Int32Array(data.length).fill(-1);

  const insertHash = (pos) => {
    if (pos + 2 >= data.length) return -1;
    const h = ((data[pos] << 10) ^ (data[pos + 1] << 5) ^ data[pos + 2]) & hashMask;
    const matchHead = head[h];
    prev[pos] = matchHead;
    head[h] = pos;
    return matchHead;
  };

  let pos = 0;
  while (pos < data.length) {
    let bestLen = 0;
    let bestDist = 0;
    let candidate = insertHash(pos);
    if (candidate >= 0 && pos + 2 < data.length) {
      const minPos = Math.max(0, pos - 32768);
      const maxLen = Math.min(258, data.length - pos);
      let chain = 0;
      while (candidate >= minPos && chain < maxChain) {
        if (data[candidate + bestLen] === data[pos + bestLen] && data[candidate] === data[pos]) {
          let len = 0;
          while (len < maxLen && data[candidate + len] === data[pos + len]) {
            len++;
          }
          if (len >= 3 && len > bestLen) {
            bestLen = len;
            bestDist = pos - candidate;
            if (bestLen >= goodMatch || bestLen === maxLen) break;
          }
        }
        candidate = prev[candidate];
        chain++;
      }
    }

    if (bestLen >= 3) {
      const lenEntry = findLengthCode(bestLen);
      writer.writeBits(litCodes[lenEntry.code], litLengths[lenEntry.code]);
      if (lenEntry.extraBits) writer.writeBits(lenEntry.extraVal, lenEntry.extraBits);

      const distEntry = findDistanceCode(bestDist);
      writer.writeBits(reverseBits(distEntry.code, 5), 5);
      if (distEntry.extraBits) writer.writeBits(distEntry.extraVal, distEntry.extraBits);

      const end = pos + bestLen;
      for (let i = pos + 1; i < end; i++) {
        insertHash(i);
      }
      pos = end;
    } else {
      const literal = data[pos++];
      writer.writeBits(litCodes[literal], litLengths[literal]);
    }
  }

  writer.writeBits(litCodes[256], litLengths[256]);
  writer.flushByte();

  // 若高熵数据导致定长霍夫曼膨胀，自动回退为存储块以保证输出最优。
  if (writer.bytes.length >= data.length + Math.ceil(data.length / 65535) * 5) {
    return encodeZlibStored(data);
  }

  const out = new Uint8Array(2 + writer.bytes.length + 4);
  out[0] = 0x78;
  out[1] = clampedLevel >= 8 ? 0xda : clampedLevel <= 2 ? 0x01 : 0x9c;
  out.set(writer.bytes, 2);
  const sum = adler32(data);
  const tail = 2 + writer.bytes.length;
  out[tail] = (sum >>> 24) & 0xff;
  out[tail + 1] = (sum >>> 16) & 0xff;
  out[tail + 2] = (sum >>> 8) & 0xff;
  out[tail + 3] = sum & 0xff;
  return out;
}

/** 构造单个 PNG Chunk（长度 + 类型 + 负载 + CRC32）。 */
function makePngChunk(type, payload) {
  const length = payload.byteLength;
  const chunk = new Uint8Array(12 + length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, length, false);
  chunk.set(textEncoder.encode(type), 4);
  if (length > 0) chunk.set(payload, 8);
  view.setUint32(8 + length, crc32(chunk.subarray(4, 8 + length)), false);
  return chunk;
}

function concatBytes(chunks) {
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function normalizeRgbaInput(rgba, width, height) {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new RangeError("PNG 编码失败：width 和 height 必须为正整数。");
  }
  let view;
  if (rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray) {
    view = rgba;
  } else if (rgba instanceof ArrayBuffer) {
    view = new Uint8Array(rgba);
  } else {
    throw new TypeError("PNG 编码失败：rgba 必须为 Uint8Array、Uint8ClampedArray 或 ArrayBuffer。");
  }
  const expectedLength = width * height * 4;
  if (view.length !== expectedLength) {
    throw new RangeError(`PNG 编码失败：rgba 字节长度应为 ${expectedLength}，实际为 ${view.length}。`);
  }
  return view;
}

/**
 * 使用 4D RGBA Median Cut 算法将图像颜色量化为不超过 maxColors 的调色板。
 * 保留纯透明像素索引 0，且在总色数不超过上限时直接输出无损调色板。
 */
function quantizeRgbaPalette(rgba, maxColors) {
  const colorCounts = new Map();
  let hasZeroAlpha = false;
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a === 0) {
      hasZeroAlpha = true;
      continue;
    }
    const key = ((rgba[i] << 24) | (rgba[i + 1] << 16) | (rgba[i + 2] << 8) | a) >>> 0;
    colorCounts.set(key, (colorCounts.get(key) || 0) + 1);
  }

  const opaqueColors = [];
  for (const [key, count] of colorCounts.entries()) {
    opaqueColors.push({
      r: (key >>> 24) & 0xff,
      g: (key >>> 16) & 0xff,
      b: (key >>> 8) & 0xff,
      a: key & 0xff,
      count,
      key,
    });
  }

  const palette = [];
  if (hasZeroAlpha) {
    palette.push({ r: 0, g: 0, b: 0, a: 0 });
  }
  const budget = Math.max(1, maxColors - palette.length);

  if (opaqueColors.length <= budget) {
    opaqueColors.sort((lhs, rhs) => rhs.count - lhs.count);
    for (const c of opaqueColors) {
      palette.push({ r: c.r, g: c.g, b: c.b, a: c.a });
    }
  } else {
    const createBucket = (items) => {
      let minR = 255;
      let maxR = 0;
      let minG = 255;
      let maxG = 0;
      let minB = 255;
      let maxB = 0;
      let minA = 255;
      let maxA = 0;
      let totalCount = 0;
      for (const item of items) {
        if (item.r < minR) minR = item.r;
        if (item.r > maxR) maxR = item.r;
        if (item.g < minG) minG = item.g;
        if (item.g > maxG) maxG = item.g;
        if (item.b < minB) minB = item.b;
        if (item.b > maxB) maxB = item.b;
        if (item.a < minA) minA = item.a;
        if (item.a > maxA) maxA = item.a;
        totalCount += item.count;
      }
      const ranges = [
        { channel: "r", span: maxR - minR },
        { channel: "g", span: maxG - minG },
        { channel: "b", span: maxB - minB },
        { channel: "a", span: (maxA - minA) * 1.5 },
      ];
      ranges.sort((lhs, rhs) => rhs.span - lhs.span);
      return {
        items,
        totalCount,
        splitChannel: ranges[0].channel,
        score: ranges[0].span * Math.sqrt(totalCount),
      };
    };

    const buckets = [createBucket(opaqueColors)];
    while (buckets.length < budget) {
      let bestIdx = -1;
      let bestScore = -1;
      for (let i = 0; i < buckets.length; i++) {
        if (buckets[i].items.length > 1 && buckets[i].score > bestScore) {
          bestScore = buckets[i].score;
          bestIdx = i;
        }
      }
      if (bestIdx < 0 || bestScore <= 0) break;

      const bucket = buckets.splice(bestIdx, 1)[0];
      const ch = bucket.splitChannel;
      bucket.items.sort((lhs, rhs) => lhs[ch] - rhs[ch]);
      const half = bucket.totalCount / 2;
      let acc = 0;
      let splitAt = 1;
      for (let i = 0; i < bucket.items.length - 1; i++) {
        acc += bucket.items[i].count;
        if (acc >= half) {
          splitAt = i + 1;
          break;
        }
      }
      buckets.push(createBucket(bucket.items.slice(0, splitAt)));
      buckets.push(createBucket(bucket.items.slice(splitAt)));
    }

    const quantized = buckets.map((bucket) => {
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumA = 0;
      for (const item of bucket.items) {
        sumR += item.r * item.count;
        sumG += item.g * item.count;
        sumB += item.b * item.count;
        sumA += item.a * item.count;
      }
      return {
        r: Math.round(sumR / bucket.totalCount),
        g: Math.round(sumG / bucket.totalCount),
        b: Math.round(sumB / bucket.totalCount),
        a: Math.round(sumA / bucket.totalCount),
        count: bucket.totalCount,
      };
    });
    quantized.sort((lhs, rhs) => rhs.count - lhs.count);
    for (const c of quantized) {
      palette.push({ r: c.r, g: c.g, b: c.b, a: c.a });
    }
  }

  if (palette.length === 0) {
    palette.push({ r: 0, g: 0, b: 0, a: 255 });
  }

  const startOpaqueIndex = hasZeroAlpha ? 1 : 0;
  const indexLookup = new Map();
  for (const item of opaqueColors) {
    let bestIndex = startOpaqueIndex < palette.length ? startOpaqueIndex : 0;
    let bestDist = Infinity;
    for (let i = startOpaqueIndex; i < palette.length; i++) {
      const p = palette[i];
      const dr = item.r - p.r;
      const dg = item.g - p.g;
      const db = item.b - p.b;
      const da = item.a - p.a;
      const dist = dr * dr + dg * dg + db * db + 2 * da * da;
      if (dist < bestDist) {
        bestDist = dist;
        bestIndex = i;
        if (dist === 0) break;
      }
    }
    indexLookup.set(item.key, bestIndex);
  }

  const pixelCount = rgba.length / 4;
  const indices = new Uint8Array(pixelCount);
  for (let p = 0; p < pixelCount; p++) {
    const offset = p * 4;
    const a = rgba[offset + 3];
    if (a === 0) {
      indices[p] = 0;
    } else {
      const key = ((rgba[offset] << 24) | (rgba[offset + 1] << 16) | (rgba[offset + 2] << 8) | a) >>> 0;
      indices[p] = indexLookup.get(key) ?? 0;
    }
  }

  return { palette, indices };
}

const ZOPFLI_LEVEL_MAP = Object.freeze({
  off: 0,
  standard: 6,
  max: 9,
});


export function resolvePngCompressionLevel(options = {}) {
  const raw = options?.zopfliLevel !== undefined ? options.zopfliLevel : options?.compressionLevel;
  if (raw === undefined || raw === null) return 6;
  if (typeof raw === "boolean") return raw ? 6 : 0;
  if (typeof raw === "string") {
    const key = raw.trim().toLowerCase();
    if (key in ZOPFLI_LEVEL_MAP) return ZOPFLI_LEVEL_MAP[key];
    if (key === "") return 6;
  }
  const num = Number(raw);
  if (!Number.isFinite(num)) return 6;
  return Math.max(0, Math.min(9, Math.round(num)));
}

/**
 * 将 RGBA 像素数组量化为 8-bit 调色板并编码为合规的索引色 PNG（IHDR + PLTE + tRNS + IDAT + IEND）。
 * @param {Uint8Array|Uint8ClampedArray|ArrayBuffer} rgba RGBA 像素数据
 * @param {number} width 图像宽度（正整数）
 * @param {number} height 图像高度（正整数）
 * @param {{ maxColors?: number, compressionLevel?: number|string, zopfliLevel?: number|string }} [options] 量化与压缩参数
 * @returns {Uint8Array} 合规 PNG-8 字节流
 */
export function encodePng8Quantized(rgba, width, height, options = {}) {
  const pixels = normalizeRgbaInput(rgba, width, height);
  const maxColors = Math.max(2, Math.min(256, Math.floor(Number(options.maxColors ?? 256)) || 256));
  const compressionLevel = resolvePngCompressionLevel(options);

  const { palette, indices } = quantizeRgbaPalette(pixels, maxColors);

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth = 8
  ihdr[9] = 3; // color type = 3 (indexed)
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const plte = new Uint8Array(palette.length * 3);
  let lastAlphaIndex = -1;
  for (let i = 0; i < palette.length; i++) {
    plte[i * 3] = palette[i].r;
    plte[i * 3 + 1] = palette[i].g;
    plte[i * 3 + 2] = palette[i].b;
    if (palette[i].a < 255) lastAlphaIndex = i;
  }

  const chunks = [PNG_SIGNATURE, makePngChunk("IHDR", ihdr), makePngChunk("PLTE", plte)];
  if (lastAlphaIndex >= 0) {
    const trns = new Uint8Array(lastAlphaIndex + 1);
    for (let i = 0; i <= lastAlphaIndex; i++) {
      trns[i] = palette[i].a;
    }
    chunks.push(makePngChunk("tRNS", trns));
  }

  const scanlines = new Uint8Array((width + 1) * height);
  for (let y = 0; y < height; y++) {
    const dst = y * (width + 1);
    scanlines[dst] = 0; // filter 0 (None)
    scanlines.set(indices.subarray(y * width, (y + 1) * width), dst + 1);
  }

  const compressed = deflateZlib(scanlines, compressionLevel);
  chunks.push(makePngChunk("IDAT", compressed));
  chunks.push(makePngChunk("IEND", new Uint8Array(0)));
  return concatBytes(chunks);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function filterScanline(filterType, row, prevRow, bpp, out) {
  out[0] = filterType;
  for (let i = 0; i < row.length; i++) {
    const left = i >= bpp ? row[i - bpp] : 0;
    const up = prevRow ? prevRow[i] : 0;
    const upLeft = prevRow && i >= bpp ? prevRow[i - bpp] : 0;
    let predicted = 0;
    if (filterType === 1) predicted = left;
    else if (filterType === 2) predicted = up;
    else if (filterType === 3) predicted = (left + up) >>> 1;
    else if (filterType === 4) predicted = paethPredictor(left, up, upLeft);
    out[i + 1] = (row[i] - predicted) & 0xff;
  }
}

/**
 * 编码真彩 32-bit RGBA PNG，支持通过 compressionLevel (0..9) 或 zopfliLevel 控制无损压缩等级。
 * @param {Uint8Array|Uint8ClampedArray|ArrayBuffer} rgba RGBA 像素数据
 * @param {number} width 图像宽度
 * @param {number} height 图像高度
 * @param {{ compressionLevel?: number|string, zopfliLevel?: number|string }} [options] 压缩参数（0/"off" 为不压缩，6/"standard" 为标准，9/"max" 为最高）
 * @returns {Uint8Array} 合规 PNG-32 字节流
 */
export function encodePng32(rgba, width, height, options = {}) {
  const pixels = normalizeRgbaInput(rgba, width, height);
  const compressionLevel = resolvePngCompressionLevel(options);

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth = 8
  ihdr[9] = 6; // color type = 6 (RGBA)
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const scanlines = new Uint8Array((stride + 1) * height);
  const candidate = new Uint8Array(stride + 1);
  const bestLine = new Uint8Array(stride + 1);

  for (let y = 0; y < height; y++) {
    const row = pixels.subarray(y * stride, (y + 1) * stride);
    const prevRow = y > 0 ? pixels.subarray((y - 1) * stride, y * stride) : null;
    const dstOffset = y * (stride + 1);

    if (compressionLevel === 0) {
      scanlines[dstOffset] = 0;
      scanlines.set(row, dstOffset + 1);
    } else if (compressionLevel <= 5) {
      filterScanline(1, row, prevRow, 4, candidate);
      scanlines.set(candidate, dstOffset);
    } else {
      let bestScore = Infinity;
      for (let f = 0; f <= 4; f++) {
        filterScanline(f, row, prevRow, 4, candidate);
        let score = 0;
        for (let i = 1; i < candidate.length; i++) {
          const v = candidate[i];
          score += v < 128 ? v : 256 - v;
        }
        if (score < bestScore) {
          bestScore = score;
          bestLine.set(candidate);
        }
      }
      scanlines.set(bestLine, dstOffset);
    }
  }

  const compressed = deflateZlib(scanlines, compressionLevel);
  return concatBytes([
    PNG_SIGNATURE,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", compressed),
    makePngChunk("IEND", new Uint8Array(0)),
  ]);
}

function escapeXml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function safeFileStem(value, fallback = "animation") {
  const stem = String(value || fallback)
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}._-]+/gu, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 96);
  return stem && !/^\.{1,2}$/.test(stem) ? stem : fallback;
}

function formatScmlNumber(value) {
  if (!Number.isFinite(value)) return "0";
  let str = Number(value).toFixed(6);
  if (str.includes(".")) {
    str = str.replace(/0+$/, "").replace(/\.$/, "");
  }
  return str === "" || str === "-0" ? "0" : str;
}

function nextPow2(value) {
  const v = Math.floor(Number(value) || 0);
  if (v <= 1) return 1;
  let pot = 1;
  while (pot < v) pot *= 2;
  return pot;
}

function maxCellsForSize(limit, cellSize, padding) {
  if (cellSize <= 0) return 1;
  return Math.max(1, Math.floor((limit + padding) / (cellSize + padding)));
}


export function computeTrimBox(rgba, width, height) {
  let w = width;
  let h = height;
  let buffer = rgba;
  if (w === undefined && h === undefined && rgba && typeof rgba === "object" && rgba.data) {
    buffer = rgba.data;
    w = rgba.width;
    h = rgba.height;
  }
  const pixels = normalizeRgbaInput(buffer, w, h);
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    const rowOffset = y * w * 4;
    for (let x = 0; x < w; x++) {
      if (pixels[rowOffset + x * 4 + 3] !== 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}


export function planSpriteSheetLayout({
  frameCount,
  frameW,
  frameH,
  trimBoxes = null,
  columns = null,
  columnsAuto = false,
  padding = 0,
  maxSize = null,
  potAlign = false,
  browserMax = null,
} = {}) {
  const count = Math.max(0, Math.floor(Number(frameCount) || 0));
  const baseW = Math.floor(Number(frameW) || 0);
  const baseH = Math.floor(Number(frameH) || 0);

  let cellW = baseW;
  let cellH = baseH;
  let hasTrim = false;
  if (Array.isArray(trimBoxes) && trimBoxes.length > 0) {
    let maxTrimW = 0;
    let maxTrimH = 0;
    for (const box of trimBoxes) {
      if (box && Number(box.w) > 0 && Number(box.h) > 0) {
        if (box.w > maxTrimW) maxTrimW = Math.floor(box.w);
        if (box.h > maxTrimH) maxTrimH = Math.floor(box.h);
      }
    }
    if (maxTrimW > 0 && maxTrimH > 0) {
      cellW = maxTrimW;
      cellH = maxTrimH;
      hasTrim = true;
    }
  }

  if (count <= 0 || cellW <= 0 || cellH <= 0) {
    return {
      pages: [],
      columns: 0,
      rows: 0,
      pageCols: 0,
      pageRows: 0,
      effectiveMaxSize: 0,
      cellW: 0,
      cellH: 0,
    };
  }

  const safePadding = Math.max(0, Math.floor(Number(padding) || 0));
  const parsedMax = maxSize != null && Number(maxSize) > 0 ? Math.floor(Number(maxSize)) : null;
  const safeBrowserMax =
    browserMax != null && Number(browserMax) > 0
      ? Math.floor(Number(browserMax))
      : Math.max(4096, parsedMax || 0, cellW, cellH);
  const effectiveMaxSize = parsedMax != null ? Math.min(parsedMax, safeBrowserMax) : safeBrowserMax;

  let targetCols = columnsAuto ? null : columns;
  if (targetCols == null || !(Number(targetCols) > 0)) {
    targetCols = Math.max(1, Math.ceil(Math.sqrt(count)));
  } else {
    targetCols = Math.floor(Number(targetCols));
  }
  targetCols = Math.max(1, Math.min(targetCols, count));

  const rows = Math.ceil(count / targetCols);
  const pageCols = Math.max(1, Math.min(targetCols, maxCellsForSize(effectiveMaxSize, cellW, safePadding)));
  const pageRows = Math.max(1, maxCellsForSize(effectiveMaxSize, cellH, safePadding));
  const perPage = pageCols * pageRows;
  const pageCount = Math.ceil(count / perPage);

  const pages = [];
  for (let p = 0; p < pageCount; p++) {
    const start = p * perPage;
    const framesInPage = Math.min(count, start + perPage) - start;
    if (framesInPage <= 0) continue;
    const colsInPage = Math.min(pageCols, framesInPage);
    const rowsInPage = Math.max(1, Math.ceil(framesInPage / colsInPage));
    const frames = [];
    for (let i = 0; i < framesInPage; i++) {
      const index = start + i;
      const col = i % colsInPage;
      const row = Math.floor(i / colsInPage);
      const trim = hasTrim ? trimBoxes[index] : null;
      frames.push({
        index,
        x: col * (cellW + safePadding),
        y: row * (cellH + safePadding),
        w: trim && trim.w > 0 ? trim.w : cellW,
        h: trim && trim.h > 0 ? trim.h : cellH,
      });
    }
    let sheetW = colsInPage * cellW + (colsInPage - 1) * safePadding;
    let sheetH = rowsInPage * cellH + (rowsInPage - 1) * safePadding;
    if (potAlign) {
      sheetW = nextPow2(sheetW);
      sheetH = nextPow2(sheetH);
    }
    pages.push({ sheetW, sheetH, frames });
  }

  return {
    pages,
    columns: targetCols,
    rows,
    pageCols,
    pageRows,
    effectiveMaxSize,
    cellW,
    cellH,
  };
}

/**
 * 在同一组图集内分配唯一帧名，保留每个源文件名的首次出现。
 * @param {Array<string|null|undefined>} sourceNames 按帧顺序排列的原始名称
 * @returns {string[]}
 */
export function resolveSpriteFrameNames(sourceNames) {
  const sourceNameSet = new Set(sourceNames.filter(Boolean));
  const usedNames = new Set();
  const nextSuffix = new Map();
  const digits = Math.max(3, String(sourceNames.length).length);

  return sourceNames.map((sourceName, index) => {
    const name = sourceName || `${String(index + 1).padStart(digits, "0")}.png`;
    if (!usedNames.has(name) && (sourceName || !sourceNameSet.has(name))) {
      usedNames.add(name);
      return name;
    }
    const dot = name.lastIndexOf(".");
    const extensionStart = dot > name.lastIndexOf("/") + 1 ? dot : name.length;
    const base = name.slice(0, extensionStart);
    const extension = name.slice(extensionStart);
    let suffix = nextSuffix.get(name) || 2;
    let candidate = `${base}_${suffix}${extension}`;
    while (sourceNameSet.has(candidate) || usedNames.has(candidate)) {
      suffix += 1;
      candidate = `${base}_${suffix}${extension}`;
    }
    nextSuffix.set(name, suffix + 1);
    usedNames.add(candidate);
    return candidate;
  });
}


export function buildSpriteSheetDescriptors(input = {}, extraOptions = null) {
  const isTwoArgCall =
    extraOptions !== null &&
    typeof extraOptions === "object" &&
    input !== null &&
    typeof input === "object" &&
    !("layoutPage" in input);
  const resolvedOptions = isTwoArgCall
    ? {
        ...extraOptions,
        layoutPage: extraOptions.layoutPage || (Array.isArray(input.pages) ? input.pages[0] : input),
        cellW: extraOptions.cellW ?? input.cellW,
        cellH: extraOptions.cellH ?? input.cellH,
        sourceW: extraOptions.sourceW ?? input.frameW ?? input.sourceW,
        sourceH: extraOptions.sourceH ?? input.frameH ?? input.sourceH,
      }
    : input || {};

  const {
    layoutPage,
    sheetImageName = "spritesheet.png",
    cellW,
    cellH,
    sourceW,
    sourceH,
    trimBoxes = null,
    formatFrameName,
    formats = {},
    fps = 12,
    durations,
    loop = true,
    animationName = "animation",
    stem,
  } = resolvedOptions;

  if (!layoutPage || !Array.isArray(layoutPage.frames)) {
    throw new Error("生成 Sprite Sheet 描述文件失败：缺少有效 layoutPage。");
  }
  const resolvedCellW = Number(cellW) > 0 ? Number(cellW) : Number(sourceW) || 1;
  const resolvedCellH = Number(cellH) > 0 ? Number(cellH) : Number(sourceH) || 1;
  const resolvedSourceW = Number(sourceW) > 0 ? Number(sourceW) : resolvedCellW;
  const resolvedSourceH = Number(sourceH) > 0 ? Number(sourceH) : resolvedCellH;
  const hasTrim = Array.isArray(trimBoxes);
  const nameOf =
    typeof formatFrameName === "function"
      ? formatFrameName
      : (index) => `frame_${String(index + 1).padStart(4, "0")}.png`;

  const descriptors = [];
  const hasNamedFormat =
    formats.json || formats.plist || formats.tpsheet || formats.tpsheetUnity || formats["tpsheet-unity"];
  const frameNames = hasNamedFormat
    ? resolveSpriteFrameNames(layoutPage.frames.map((frame) => nameOf(frame.index)))
    : [];

  if (formats.json) {
    const framesObj = Object.fromEntries(
      layoutPage.frames.map((f, index) => {
        const trim = hasTrim ? trimBoxes[f.index] : null;
        const isTrimmed = hasTrim && trim != null;
        return [
          frameNames[index],
          {
            frame: isTrimmed
              ? { x: f.x, y: f.y, w: trim.w, h: trim.h }
              : { x: f.x, y: f.y, w: resolvedCellW, h: resolvedCellH },
            rotated: false,
            trimmed: isTrimmed,
            spriteSourceSize: isTrimmed
              ? { x: trim.x, y: trim.y, w: trim.w, h: trim.h }
              : { x: 0, y: 0, w: resolvedSourceW, h: resolvedSourceH },
            sourceSize: { w: resolvedSourceW, h: resolvedSourceH },
          },
        ];
      }),
    );
    const content = {
      frames: framesObj,
      meta: {
        app: "FramePacker",
        version: "1.0",
        image: sheetImageName,
        format: "RGBA8888",
        size: { w: layoutPage.sheetW, h: layoutPage.sheetH },
        scale: "1",
      },
    };
    descriptors.push({
      format: "json",
      ext: "json",
      content,
      text: JSON.stringify(content, null, 2),
    });
  }

  if (formats.plist) {
    const lines = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0">',
      "<dict>",
      "\t<key>frames</key>",
      "\t<dict>",
    ];
    for (const [index, f] of layoutPage.frames.entries()) {
      const frameName = frameNames[index];
      const trim = hasTrim ? trimBoxes[f.index] : null;
      const isTrimmed = hasTrim && trim != null;
      const w = isTrimmed ? trim.w : resolvedCellW;
      const h = isTrimmed ? trim.h : resolvedCellH;
      let offsetX = 0;
      let offsetY = 0;
      if (isTrimmed) {
        offsetX = trim.x + trim.w / 2 - resolvedSourceW / 2;
        offsetY = resolvedSourceH / 2 - (trim.y + trim.h / 2);
      }
      offsetX = Math.round(offsetX);
      offsetY = Math.round(offsetY);
      lines.push(`\t\t<key>${escapeXml(frameName)}</key>`);
      lines.push("\t\t<dict>");
      lines.push("\t\t\t<key>aliases</key>");
      lines.push("\t\t\t<array/>");
      lines.push("\t\t\t<key>spriteOffset</key>");
      lines.push(`\t\t\t<string>{${offsetX},${offsetY}}</string>`);
      lines.push("\t\t\t<key>spriteSize</key>");
      lines.push(`\t\t\t<string>{${w},${h}}</string>`);
      lines.push("\t\t\t<key>spriteSourceSize</key>");
      lines.push(`\t\t\t<string>{${resolvedSourceW},${resolvedSourceH}}</string>`);
      lines.push("\t\t\t<key>textureRect</key>");
      lines.push(`\t\t\t<string>{{${f.x},${f.y}},{${w},${h}}}</string>`);
      lines.push("\t\t\t<key>textureRotated</key>");
      lines.push("\t\t\t<false/>");
      lines.push("\t\t</dict>");
    }
    lines.push("\t</dict>");
    lines.push("\t<key>metadata</key>");
    lines.push("\t<dict>");
    lines.push("\t\t<key>format</key>");
    lines.push("\t\t<integer>3</integer>");
    lines.push("\t\t<key>pixelFormat</key>");
    lines.push("\t\t<string>RGBA8888</string>");
    lines.push("\t\t<key>realTextureFileName</key>");
    lines.push(`\t\t<string>${escapeXml(sheetImageName)}</string>`);
    lines.push("\t\t<key>size</key>");
    lines.push(`\t\t<string>{${layoutPage.sheetW},${layoutPage.sheetH}}</string>`);
    lines.push("\t\t<key>textureFileName</key>");
    lines.push(`\t\t<string>${escapeXml(sheetImageName)}</string>`);
    lines.push("\t</dict>");
    lines.push("</dict>");
    lines.push("</plist>");
    lines.push("");
    const text = lines.join("\n");
    descriptors.push({
      format: "plist",
      ext: "plist",
      content: text,
      text,
    });
  }

  if (formats.tpsheet) {
    const sprites = [];
    for (const [index, f] of layoutPage.frames.entries()) {
      const frameName = frameNames[index];
      const trim = hasTrim ? trimBoxes[f.index] : null;
      const isTrimmed = hasTrim && trim != null;
      const w = isTrimmed ? trim.w : resolvedCellW;
      const h = isTrimmed ? trim.h : resolvedCellH;
      let mx = 0;
      let my = 0;
      let mw = 0;
      let mh = 0;
      if (isTrimmed) {
        mx = trim.x;
        my = trim.y;
        mw = resolvedSourceW - trim.w;
        mh = resolvedSourceH - trim.h;
      }
      sprites.push({
        filename: frameName,
        region: { x: f.x, y: f.y, w, h },
        margin: { x: mx, y: my, w: mw, h: mh },
      });
    }
    const content = { textures: [{ image: sheetImageName, sprites }] };
    descriptors.push({
      format: "tpsheet",
      ext: "tpsheet",
      content,
      text: JSON.stringify(content, null, 2),
    });
  }

  if (formats.tpsheetUnity || formats["tpsheet-unity"]) {
    const lines = [
      "#",
      "# Sprite sheet data for Unity.",
      "#",
      '# To import these sprites into your Unity project, download "TexturePackerImporter":',
      "# https://www.codeandweb.com/texturepacker/unity",
      "#",
      "# $TexturePacker:SmartUpdate:a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6:b1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6:c1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6$",
      "#",
      ":format=40300",
      `:texture=${sheetImageName}`,
      `:size=${layoutPage.sheetW}x${layoutPage.sheetH}`,
      ":pivotpoints=enabled",
      ":borders=disabled",
      ":alphahandling=ClearTransparentPixels",
    ];
    if (hasTrim) {
      lines.push(`# FramePacker:sourceSize=${resolvedSourceW}x${resolvedSourceH}`);
    }
    lines.push("");
    for (const [index, f] of layoutPage.frames.entries()) {
      const frameName = frameNames[index];
      const trim = hasTrim ? trimBoxes[f.index] : null;
      const isTrimmed = hasTrim && trim != null;
      const rx = f.x;
      const rw = isTrimmed ? trim.w : resolvedCellW;
      const rh = isTrimmed ? trim.h : resolvedCellH;
      const ry = layoutPage.sheetH - f.y - rh;
      const trimX = isTrimmed ? trim.x : 0;
      const trimY = isTrimmed ? trim.y : 0;
      // Unity 纹理坐标以左下角为原点，将未裁边原图中心映射至裁边矩形归一化枢轴
      const px = (resolvedSourceW / 2 - trimX) / rw;
      const py = (trimY + rh - resolvedSourceH / 2) / rh;
      lines.push(
        `${frameName};${rx};${ry};${rw};${rh}; ${px};${py}; 0;0;0;0; 4;0;0;${rw};0;${rw};${rh};0;${rh}; 2;0;1;2;0;2;3`,
      );
    }
    const text = lines.join("\n");
    descriptors.push({
      format: "tpsheet-unity",
      ext: "tpsheet",
      content: text,
      text,
    });
  }

  if (formats.tres) {
    const baseImageName =
      String(sheetImageName || "spritesheet.png")
        .split("/")
        .pop() || "spritesheet.png";
    const derivedStem = baseImageName.replace(/\.[^.]+$/, "") || "spritesheet";
    const resolvedStem =
      typeof stem === "string" && stem.trim() ? stem.trim().replace(/\.tres$/i, "") : derivedStem;
    const texturePath = String(sheetImageName || "spritesheet.png").replace(/["\\\r\n]/g, "_");
    const safeAnimName = String(animationName || resolvedStem || "animation").replace(/["\\\r\n]/g, "_");
    const safeFps =
      Number.isFinite(Number(fps)) && Number(fps) > 0 ? Math.max(1, Math.min(120, Number(fps))) : 12;
    const safeLoop = loop !== false;
    const loadSteps = 1 + layoutPage.frames.length + 1;

    const subResources = [];
    const animFrames = [];
    for (let i = 0; i < layoutPage.frames.length; i++) {
      const f = layoutPage.frames[i];
      const trim = hasTrim ? trimBoxes[f.index] : null;
      const isTrimmed = hasTrim && trim != null;
      const w = isTrimmed ? trim.w : resolvedCellW;
      const h = isTrimmed ? trim.h : resolvedCellH;
      const subId = `AtlasTexture_${i + 1}`;
      const subLines = [
        `[sub_resource type="AtlasTexture" id="${subId}"]`,
        'atlas = ExtResource("1")',
        `region = Rect2(${f.x}, ${f.y}, ${w}, ${h})`,
      ];
      if (isTrimmed) {
        const marginW = Math.max(0, resolvedSourceW - w);
        const marginH = Math.max(0, resolvedSourceH - h);
        subLines.push(`margin = Rect2(${trim.x}, ${trim.y}, ${marginW}, ${marginH})`);
      }
      subResources.push(subLines.join("\n"));
      const millis = durations?.[f.index];
      const duration = Number.isFinite(millis) && millis > 0 ? (millis * safeFps) / 1000 : "1.0";
      animFrames.push(`{ "duration": ${duration}, "texture": SubResource("${subId}") }`);
    }

    const tresSections = [
      `; Generated by X-Frame`,
      `[gd_resource type="SpriteFrames" load_steps=${loadSteps} format=3]`,
      "",
      `[ext_resource type="Texture2D" path="${texturePath}" id="1"]`,
    ];
    if (subResources.length > 0) {
      tresSections.push("", subResources.join("\n\n"));
    }
    tresSections.push(
      "",
      "[resource]",
      "animations = [{",
      `"frames": [${animFrames.join(", ")}],`,
      `"loop": ${safeLoop ? "true" : "false"},`,
      `"name": &"${safeAnimName}",`,
      `"speed": ${safeFps}`,
      "}]",
      "",
    );

    const text = tresSections.join("\n");
    descriptors.push({
      format: "tres",
      ext: "tres",
      key: `${resolvedStem}.tres`,
      content: text,
      text,
    });
  }

  return descriptors;
}

function parseColorString(color) {
  const str = String(color || "#808080").trim();
  if (str.startsWith("#")) {
    const hex = str.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) : 255;
      if ([r, g, b, a].every(Number.isFinite)) return [r, g, b, a];
    } else if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) : 255;
      if ([r, g, b, a].every(Number.isFinite)) return [r, g, b, a];
    }
  }
  const rgbMatch = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(str);
  if (rgbMatch) {
    const r = Math.max(0, Math.min(255, Math.round(Number(rgbMatch[1]))));
    const g = Math.max(0, Math.min(255, Math.round(Number(rgbMatch[2]))));
    const b = Math.max(0, Math.min(255, Math.round(Number(rgbMatch[3]))));
    const a =
      rgbMatch[4] !== undefined ? Math.max(0, Math.min(255, Math.round(Number(rgbMatch[4]) * 255))) : 255;
    return [r, g, b, a];
  }
  return [128, 128, 128, 255];
}

function computeFitGeometry(srcW, srcH, targetW, targetH, options = {}) {
  if (options.fitMode === "stretch") {
    return { ox: 0, oy: 0, drawW: targetW, drawH: targetH };
  }
  const autoScale = Math.min(targetW / srcW, targetH / srcH);
  const baseScale =
    options.scale != null && Number.isFinite(Number(options.scale)) ? Number(options.scale) : autoScale;
  const sx =
    options.scaleX != null && Number.isFinite(Number(options.scaleX)) ? Number(options.scaleX) : baseScale;
  const sy =
    options.scaleY != null && Number.isFinite(Number(options.scaleY)) ? Number(options.scaleY) : baseScale;
  const drawW = Math.max(1, Math.round(srcW * sx));
  const drawH = Math.max(1, Math.round(srcH * sy));
  const ox =
    options.offsetX != null && Number.isFinite(Number(options.offsetX))
      ? Math.round(Number(options.offsetX))
      : Math.round((targetW - drawW) / 2);
  const oy =
    options.offsetY != null && Number.isFinite(Number(options.offsetY))
      ? Math.round(Number(options.offsetY))
      : Math.round((targetH - drawH) / 2);
  return { ox, oy, drawW, drawH };
}

function resampleRgbaNearest(src, srcW, srcH, dstW, dstH) {
  if (srcW === dstW && srcH === dstH) return new Uint8ClampedArray(src);
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(srcH - 1, Math.floor((y * srcH) / dstH));
    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(srcW - 1, Math.floor((x * srcW) / dstW));
      const si = (sy * srcW + sx) * 4;
      const di = (y * dstW + x) * 4;
      out[di] = src[si];
      out[di + 1] = src[si + 1];
      out[di + 2] = src[si + 2];
      out[di + 3] = src[si + 3];
    }
  }
  return out;
}

function resampleRgbaBilinearStep(src, srcW, srcH, dstW, dstH) {
  if (srcW === dstW && srcH === dstH) return new Uint8ClampedArray(src);
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;
  for (let y = 0; y < dstH; y++) {
    const fyPos = (y + 0.5) * scaleY - 0.5;
    const y0 = Math.max(0, Math.min(srcH - 1, Math.floor(fyPos)));
    const y1 = Math.max(0, Math.min(srcH - 1, y0 + 1));
    const fy = Math.max(0, Math.min(1, fyPos - y0));
    const wy0 = 1 - fy;
    const wy1 = fy;
    for (let x = 0; x < dstW; x++) {
      const fxPos = (x + 0.5) * scaleX - 0.5;
      const x0 = Math.max(0, Math.min(srcW - 1, Math.floor(fxPos)));
      const x1 = Math.max(0, Math.min(srcW - 1, x0 + 1));
      const fx = Math.max(0, Math.min(1, fxPos - x0));
      const wx0 = 1 - fx;
      const wx1 = fx;

      const i00 = (y0 * srcW + x0) * 4;
      const i10 = (y0 * srcW + x1) * 4;
      const i01 = (y1 * srcW + x0) * 4;
      const i11 = (y1 * srcW + x1) * 4;

      const w00 = wx0 * wy0;
      const w10 = wx1 * wy0;
      const w01 = wx0 * wy1;
      const w11 = wx1 * wy1;

      const a00 = src[i00 + 3];
      const a10 = src[i10 + 3];
      const a01 = src[i01 + 3];
      const a11 = src[i11 + 3];
      const alpha = a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11;

      const di = (y * dstW + x) * 4;
      if (alpha > 1e-4) {
        const r =
          (src[i00] * a00 * w00 + src[i10] * a10 * w10 + src[i01] * a01 * w01 + src[i11] * a11 * w11) / alpha;
        const g =
          (src[i00 + 1] * a00 * w00 +
            src[i10 + 1] * a10 * w10 +
            src[i01 + 1] * a01 * w01 +
            src[i11 + 1] * a11 * w11) /
          alpha;
        const b =
          (src[i00 + 2] * a00 * w00 +
            src[i10 + 2] * a10 * w10 +
            src[i01 + 2] * a01 * w01 +
            src[i11 + 2] * a11 * w11) /
          alpha;
        out[di] = Math.round(r);
        out[di + 1] = Math.round(g);
        out[di + 2] = Math.round(b);
        out[di + 3] = Math.round(alpha);
      }
    }
  }
  return out;
}

function resampleRgbaSmooth(src, srcW, srcH, dstW, dstH) {
  let cur = src;
  let cw = srcW;
  let ch = srcH;
  while (cw / 2 > dstW || ch / 2 > dstH) {
    const nw = Math.max(Math.round(cw / 2), dstW);
    const nh = Math.max(Math.round(ch / 2), dstH);
    cur = resampleRgbaBilinearStep(cur, cw, ch, nw, nh);
    cw = nw;
    ch = nh;
  }
  while (cw * 2 < dstW || ch * 2 < dstH) {
    const nw = Math.min(cw * 2, dstW);
    const nh = Math.min(ch * 2, dstH);
    cur = resampleRgbaBilinearStep(cur, cw, ch, nw, nh);
    cw = nw;
    ch = nh;
  }
  return resampleRgbaBilinearStep(cur, cw, ch, dstW, dstH);
}

function drawCanvasProgressiveSmooth(sourceCanvas, srcW, srcH, dstW, dstH, createCanvas) {
  let cur = sourceCanvas;
  let cw = srcW;
  let ch = srcH;
  const stepDraw = (nextW, nextH) => {
    const tmp = createCanvas(nextW, nextH);
    const ctx = tmp.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(cur, 0, 0, nextW, nextH);
    if (cur !== sourceCanvas) {
      try {
        cur.width = 0;
        cur.height = 0;
      } catch {
        // 忽略释放临时画布异常
      }
    }
    cur = tmp;
    cw = nextW;
    ch = nextH;
  };
  while (cw / 2 > dstW || ch / 2 > dstH) {
    stepDraw(Math.max(Math.round(cw / 2), dstW), Math.max(Math.round(ch / 2), dstH));
  }
  while (cw * 2 < dstW || ch * 2 < dstH) {
    stepDraw(Math.min(cw * 2, dstW), Math.min(ch * 2, dstH));
  }
  if (cw !== dstW || ch !== dstH || cur === sourceCanvas) {
    stepDraw(dstW, dstH);
  }
  return cur;
}


export function scaleCanvasRaster(source, targetW, targetH, options = {}) {
  const outW = Math.floor(Number(targetW) || 0);
  const outH = Math.floor(Number(targetH) || 0);
  if (outW <= 0 || outH <= 0) {
    throw new RangeError("scaleCanvasRaster 失败：targetW 和 targetH 必须为正整数。");
  }
  if (!source) {
    throw new TypeError("scaleCanvasRaster 失败：source 不能为空。");
  }

  const algorithm = options?.algorithm === "pixel" ? "pixel" : "smooth";
  const fitMode = options?.fitMode === "stretch" ? "stretch" : "fit";
  const fillStrategy = ["transparent", "solid", "edge"].includes(options?.fillStrategy)
    ? options.fillStrategy
    : "transparent";
  const fillColor = options?.fillColor || "#808080";
  const flipX = options?.flipX === true;
  const flipY = options?.flipY === true;

  const rawBuffer = source.data ?? source.rgba ?? null;
  if (
    rawBuffer &&
    (rawBuffer instanceof Uint8Array ||
      rawBuffer instanceof Uint8ClampedArray ||
      rawBuffer instanceof ArrayBuffer)
  ) {
    const srcW = Math.floor(Number(source.width) || 0);
    const srcH = Math.floor(Number(source.height) || 0);
    const srcPixels = normalizeRgbaInput(rawBuffer, srcW, srcH);
    const { ox, oy, drawW, drawH } = computeFitGeometry(srcW, srcH, outW, outH, { ...options, fitMode });
    const resized =
      algorithm === "pixel"
        ? resampleRgbaNearest(srcPixels, srcW, srcH, drawW, drawH)
        : resampleRgbaSmooth(srcPixels, srcW, srcH, drawW, drawH);

    const out = new Uint8ClampedArray(outW * outH * 4);
    if (fillStrategy === "solid") {
      const [fr, fg, fb, fa] = parseColorString(fillColor);
      for (let i = 0; i < out.length; i += 4) {
        out[i] = fr;
        out[i + 1] = fg;
        out[i + 2] = fb;
        out[i + 3] = fa;
      }
    }

    for (let dy = 0; dy < drawH; dy++) {
      const ty = oy + dy;
      if (ty < 0 || ty >= outH) continue;
      for (let dx = 0; dx < drawW; dx++) {
        const tx = ox + dx;
        if (tx < 0 || tx >= outW) continue;
        const si = (dy * drawW + dx) * 4;
        const di = (ty * outW + tx) * 4;
        if (fillStrategy === "solid" && resized[si + 3] < 255) {
          const sa = resized[si + 3] / 255;
          const inv = 1 - sa;
          out[di] = Math.round(resized[si] * sa + out[di] * inv);
          out[di + 1] = Math.round(resized[si + 1] * sa + out[di + 1] * inv);
          out[di + 2] = Math.round(resized[si + 2] * sa + out[di + 2] * inv);
          out[di + 3] = Math.round((sa + (out[di + 3] / 255) * inv) * 255);
        } else {
          out[di] = resized[si];
          out[di + 1] = resized[si + 1];
          out[di + 2] = resized[si + 2];
          out[di + 3] = resized[si + 3];
        }
      }
    }

    if (fillStrategy === "edge") {
      for (let y = 0; y < outH; y++) {
        const sy = Math.max(0, Math.min(drawH - 1, y - oy));
        for (let x = 0; x < outW; x++) {
          if (x >= ox && x < ox + drawW && y >= oy && y < oy + drawH) continue;
          const sx = Math.max(0, Math.min(drawW - 1, x - ox));
          const si = (sy * drawW + sx) * 4;
          const di = (y * outW + x) * 4;
          out[di] = resized[si];
          out[di + 1] = resized[si + 1];
          out[di + 2] = resized[si + 2];
          out[di + 3] = resized[si + 3];
        }
      }
    }

    if (flipX || flipY) {
      const flipped = new Uint8ClampedArray(out.length);
      for (let y = 0; y < outH; y++) {
        const sy = flipY ? outH - 1 - y : y;
        for (let x = 0; x < outW; x++) {
          const sx = flipX ? outW - 1 - x : x;
          const si = (sy * outW + sx) * 4;
          const di = (y * outW + x) * 4;
          flipped[di] = out[si];
          flipped[di + 1] = out[si + 1];
          flipped[di + 2] = out[si + 2];
          flipped[di + 3] = out[si + 3];
        }
      }
      return { width: outW, height: outH, data: flipped };
    }
    return { width: outW, height: outH, data: out };
  }

  const createCanvas = options?.createCanvas || createDefaultCanvas;
  const srcW = Math.floor(Number(source.naturalWidth || source.width) || 0);
  const srcH = Math.floor(Number(source.naturalHeight || source.height) || 0);
  if (srcW <= 0 || srcH <= 0) {
    throw new RangeError("scaleCanvasRaster 失败：source 缺少有效宽高。");
  }

  const { ox, oy, drawW, drawH } = computeFitGeometry(srcW, srcH, outW, outH, { ...options, fitMode });
  let scaledLayer = source;
  if (algorithm === "smooth" && (drawW !== srcW || drawH !== srcH)) {
    scaledLayer = drawCanvasProgressiveSmooth(source, srcW, srcH, drawW, drawH, createCanvas);
  }

  const outCanvas = createCanvas(outW, outH);
  const ctx = outCanvas.getContext("2d");
  if (!ctx) {
    throw new Error("scaleCanvasRaster 失败：无法获取 2D Canvas 上下文。");
  }
  ctx.clearRect(0, 0, outW, outH);
  if (fillStrategy === "solid") {
    ctx.fillStyle = fillColor;
    ctx.fillRect(0, 0, outW, outH);
  }
  if (algorithm === "pixel") {
    ctx.imageSmoothingEnabled = false;
  } else {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
  }

  // 先在未翻转坐标系下绘制目标图形与边缘延伸，最后统一翻转，确保与 RGBA 路径几何严格一致
  ctx.drawImage(scaledLayer, ox, oy, drawW, drawH);

  if (fillStrategy === "edge" && (ox > 0 || oy > 0 || ox + drawW < outW || oy + drawH < outH)) {
    const prevSmoothing = ctx.imageSmoothingEnabled;
    ctx.imageSmoothingEnabled = false;
    const clampLeft = Math.max(0, ox);
    const clampRight = Math.min(outW, ox + drawW);
    const clampTop = Math.max(0, oy);
    const clampBottom = Math.min(outH, oy + drawH);
    const midW = clampRight - clampLeft;
    const midH = clampBottom - clampTop;
    if (midW > 0 && midH > 0) {
      // 先延伸左右边界到整行，再纵向拉伸整行，即可一次性无缝补齐上下左右四边与四个角区域
      if (clampLeft > 0) {
        ctx.drawImage(outCanvas, clampLeft, clampTop, 1, midH, 0, clampTop, clampLeft, midH);
      }
      if (clampRight < outW) {
        ctx.drawImage(
          outCanvas,
          clampRight - 1,
          clampTop,
          1,
          midH,
          clampRight,
          clampTop,
          outW - clampRight,
          midH,
        );
      }
      if (clampTop > 0) {
        ctx.drawImage(outCanvas, 0, clampTop, outW, 1, 0, 0, outW, clampTop);
      }
      if (clampBottom < outH) {
        ctx.drawImage(outCanvas, 0, clampBottom - 1, outW, 1, 0, clampBottom, outW, outH - clampBottom);
      }
    }
    ctx.imageSmoothingEnabled = prevSmoothing;
  }

  if (flipX || flipY) {
    const snapCanvas = createCanvas(outW, outH);
    const snapCtx = snapCanvas.getContext("2d");
    if (snapCtx) {
      snapCtx.imageSmoothingEnabled = false;
      snapCtx.drawImage(outCanvas, 0, 0);
      ctx.clearRect(0, 0, outW, outH);
      ctx.save();
      if (flipX) {
        ctx.translate(outW, 0);
        ctx.scale(-1, 1);
      }
      if (flipY) {
        ctx.translate(0, outH);
        ctx.scale(1, -1);
      }
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(snapCanvas, 0, 0);
      ctx.restore();
    }
    try {
      snapCanvas.width = 0;
      snapCanvas.height = 0;
    } catch {
      // 忽略清理临时画布异常
    }
  }

  if (scaledLayer !== source) {
    try {
      scaledLayer.width = 0;
      scaledLayer.height = 0;
    } catch {
      // 忽略清理临时画布异常
    }
  }
  return outCanvas;
}

function hashByteSlice(bytes) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < bytes.length; i++) {
    const v = bytes[i];
    h1 = Math.imul((h1 ^ v) >>> 0, 0x01000193) >>> 0;
    h2 = Math.imul((h2 ^ (v + i)) >>> 0, 0x01000193) >>> 0;
  }
  return `${h1.toString(36)}:${h2.toString(36)}`;
}

function bytesEqual(a, b) {
  if (a === b) return true;
  if (!a || !b || a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function toUint8View(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof Uint8ClampedArray)
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return null;
}


export function enforceEvenDimensions(width, height) {
  const rawW = Math.max(1, Math.ceil(Number(width) || 0));
  const rawH = Math.max(1, Math.ceil(Number(height) || 0));
  const evenW = Math.max(2, rawW + (rawW & 1));
  const evenH = Math.max(2, rawH + (rawH & 1));
  return {
    width: evenW,
    height: evenH,
    adjusted: evenW !== Number(width) || evenH !== Number(height),
  };
}

/**
 * 按模板生成帧文件名（不含扩展名）。
 * 支持 `{name}`、`{n}`（默认至少 3 位补零）、`{n:03}`（指定补零宽度）、
 * `{n:auto}`（按总帧数自动补零位数）与 `{n0}` / `{n0:03}` / `{n0:auto}`（0-based 序号）。
 * @param {string} template 命名模板
 * @param {number} index 0-based 帧索引
 * @param {number} total 总帧数
 * @param {string} [filename="frame"] 基础文件名
 * @returns {string} 格式化后的帧名称
 */
export function formatFrameName(template, index, total, filename = "frame") {
  const safeIndex = Math.max(0, Math.floor(Number(index) || 0));
  const safeTotal = Math.max(1, Math.floor(Number(total) || 1));
  const autoDigits1 = Math.max(1, String(safeTotal).length);
  const autoDigits0 = Math.max(1, String(Math.max(0, safeTotal - 1)).length);
  const defaultDigits = Math.max(3, autoDigits1);

  let text = String(template || "{n:03}").replace(/\{name\}/g, String(filename ?? "frame"));
  let replaced = false;

  text = text.replace(/\{n0(?::(auto|0*(\d+)))?\}/g, (_match, spec, digits) => {
    replaced = true;
    if (spec === "auto") return String(safeIndex).padStart(autoDigits0, "0");
    if (digits) return String(safeIndex).padStart(Number(digits), "0");
    return String(safeIndex);
  });

  text = text.replace(/\{n:(auto|0*(\d+))\}/g, (_match, spec, digits) => {
    replaced = true;
    if (spec === "auto") return String(safeIndex + 1).padStart(autoDigits1, "0");
    return String(safeIndex + 1).padStart(Number(digits), "0");
  });

  if (/\{n\}/.test(text)) {
    replaced = true;
    text = text.replace(/\{n\}/g, String(safeIndex + 1).padStart(defaultDigits, "0"));
  }

  if (!replaced) {
    return `${text}_${String(safeIndex + 1).padStart(defaultDigits, "0")}`;
  }
  return text;
}

const SCML_TILE_GRID_CANDIDATES = Object.freeze([32, 64, 128, 256]);
const SCML_TILE_SIZE_RATIO_LIMIT = 0.75;

function resolveScmlAnchor(anchor, pivotX, pivotY, centerPivot) {
  const normalized = typeof anchor === "string" ? anchor.trim().toLowerCase() : "";
  if (normalized === "bottom-center") return { anchor: "bottom-center", pivotX: 0.5, pivotY: 0 };
  if (normalized === "center") return { anchor: "center", pivotX: 0.5, pivotY: 0.5 };
  if (normalized === "top-left") return { anchor: "top-left", pivotX: 0, pivotY: 1 };
  if (normalized === "bottom-left") return { anchor: "bottom-left", pivotX: 0, pivotY: 0 };

  const px =
    pivotX !== undefined && Number.isFinite(Number(pivotX))
      ? Number(pivotX)
      : centerPivot !== undefined
        ? 0.5
        : 0;
  const py =
    pivotY !== undefined && Number.isFinite(Number(pivotY))
      ? Number(pivotY)
      : centerPivot === true
        ? 0.5
        : centerPivot === false
          ? 0
          : 1;
  return { anchor: normalized || null, pivotX: px, pivotY: py };
}

function cropRgbaRect(rgba, srcW, srcH, rx, ry, rw, rh) {
  const out = new Uint8Array(rw * rh * 4);
  const srcStride = srcW * 4;
  const dstStride = rw * 4;
  for (let row = 0; row < rh; row++) {
    const srcStart = (ry + row) * srcStride + rx * 4;
    out.set(rgba.subarray(srcStart, srcStart + dstStride), row * dstStride);
  }
  return out;
}

function hasOpaquePixelInRect(rgba, srcW, rx, ry, rw, rh) {
  const srcStride = srcW * 4;
  for (let row = 0; row < rh; row++) {
    const base = (ry + row) * srcStride + rx * 4;
    for (let col = 0; col < rw; col++) {
      if (rgba[base + col * 4 + 3] !== 0) return true;
    }
  }
  return false;
}

function encodeScmlRgbaPng(rgbaView, width, height, { imageFormat, maxColors, compressionLevel }) {
  return imageFormat === "png8"
    ? encodePng8Quantized(rgbaView, width, height, { maxColors, compressionLevel })
    : encodePng32(rgbaView, width, height, { compressionLevel });
}

function computeTrimmedFrameSpec(rgbaView, width, height, basePivotX, basePivotY) {
  const ax = basePivotX * width;
  const ay = (1 - basePivotY) * height;
  const trimBox = computeTrimBox(rgbaView, width, height);
  if (!trimBox) {
    return {
      width: 1,
      height: 1,
      rgba: new Uint8Array(4),
      pivotX: basePivotX,
      pivotY: basePivotY,
      trimBox: { x: 0, y: 0, w: 1, h: 1 },
      offsetX: 0,
      offsetY: 0,
      empty: true,
    };
  }
  const { x: tx, y: ty, w: tw, h: th } = trimBox;
  const croppedRgba =
    tx === 0 && ty === 0 && tw === width && th === height
      ? rgbaView
      : cropRgbaRect(rgbaView, width, height, tx, ty, tw, th);
  return {
    width: tw,
    height: th,
    rgba: croppedRgba,
    pivotX: (ax - tx) / tw,
    pivotY: (ty + th - ay) / th,
    trimBox,
    offsetX: tx - ax,
    offsetY: ay - (ty + th),
    empty: false,
  };
}

function evaluateTimelineTilePlan(timelineItems, encodeOpts) {
  let anyTileable = false;
  let wholeBytes = 0;
  const wholeSeen = new Map();

  for (const item of timelineItems) {
    if (!item.rgbaView) return null;
    if (item.width > SCML_TILE_GRID_CANDIDATES[0] || item.height > SCML_TILE_GRID_CANDIDATES[0]) {
      anyTileable = true;
    }
    const wholeTrimmed = computeTrimmedFrameSpec(
      item.rgbaView,
      item.width,
      item.height,
      item.basePivotX,
      item.basePivotY,
    );
    const wholeKey = `${wholeTrimmed.width}x${wholeTrimmed.height}:${hashByteSlice(wholeTrimmed.rgba)}`;
    let bucket = wholeSeen.get(wholeKey);
    let matched = false;
    if (bucket) {
      for (const existing of bucket) {
        if (bytesEqual(existing.rgba, wholeTrimmed.rgba)) {
          matched = true;
          break;
        }
      }
    }
    if (!matched) {
      const pngBytes = encodeScmlRgbaPng(
        wholeTrimmed.rgba,
        wholeTrimmed.width,
        wholeTrimmed.height,
        encodeOpts,
      );
      wholeBytes += pngBytes.byteLength;
      if (!bucket) {
        bucket = [];
        wholeSeen.set(wholeKey, bucket);
      }
      bucket.push({ rgba: wholeTrimmed.rgba, bytes: pngBytes });
    }
  }

  if (!anyTileable || wholeBytes <= 0) return null;

  let bestPlan = null;
  for (const tileSize of SCML_TILE_GRID_CANDIDATES) {
    const canSplit = timelineItems.some(
      (item) => Math.ceil(item.width / tileSize) * Math.ceil(item.height / tileSize) > 1,
    );
    if (!canSplit) continue;

    const tileSeen = new Map();
    const frameTilesList = [];
    const occupiedSlots = new Map();
    let tiledBytes = 0;
    let abortedBudget = false;

    for (let fIdx = 0; fIdx < timelineItems.length; fIdx++) {
      const item = timelineItems[fIdx];
      const cols = Math.ceil(item.width / tileSize);
      const rows = Math.ceil(item.height / tileSize);
      const frameTiles = [];

      for (let gy = 0; gy < rows; gy++) {
        const ty = gy * tileSize;
        const th = Math.min(tileSize, item.height - ty);
        for (let gx = 0; gx < cols; gx++) {
          const tx = gx * tileSize;
          const tw = Math.min(tileSize, item.width - tx);
          if (!hasOpaquePixelInRect(item.rgbaView, item.width, tx, ty, tw, th)) continue;

          const tileRgba = cropRgbaRect(item.rgbaView, item.width, item.height, tx, ty, tw, th);
          const tileKey = `${tw}x${th}:${hashByteSlice(tileRgba)}`;
          let bucket = tileSeen.get(tileKey);
          let encodedPng = null;
          if (bucket) {
            for (const existing of bucket) {
              if (bytesEqual(existing.rgba, tileRgba)) {
                encodedPng = existing.png;
                break;
              }
            }
          }
          if (!encodedPng) {
            encodedPng = encodeScmlRgbaPng(tileRgba, tw, th, encodeOpts);
            tiledBytes += encodedPng.byteLength;
            if (tiledBytes > wholeBytes * SCML_TILE_SIZE_RATIO_LIMIT) {
              abortedBudget = true;
              break;
            }
            if (!bucket) {
              bucket = [];
              tileSeen.set(tileKey, bucket);
            }
            bucket.push({ rgba: tileRgba, png: encodedPng });
          }

          const slotKey = `${gx}_${gy}`;
          if (!occupiedSlots.has(slotKey)) {
            occupiedSlots.set(slotKey, { gx, gy });
          }
          frameTiles.push({
            slotKey,
            gx,
            gy,
            tx,
            ty,
            tw,
            th,
            rgba: tileRgba,
            png: encodedPng,
          });
        }
        if (abortedBudget) break;
      }
      if (abortedBudget) break;
      frameTilesList.push(frameTiles);
    }

    if (!abortedBudget && tiledBytes <= wholeBytes * SCML_TILE_SIZE_RATIO_LIMIT) {
      if (!bestPlan || tiledBytes < bestPlan.tiledBytes) {
        bestPlan = {
          tileSize,
          tiledBytes,
          wholeBytes,
          occupiedSlots,
          frameTilesList,
        };
      }
    }
  }

  return bestPlan;
}


export function buildScmlArchiveEntries({
  projectName = "animation",
  entityName,
  animationName,
  folderName = "images",
  frames,
  layers = null,
  frameRate = 24,
  scale = 1,
  pivotX,
  pivotY,
  centerPivot,
  anchor,
  trim = false,
  imageFormat = "png32",
  maxColors = 256,
  compressionLevel = 6,
  zopfliLevel,
  looping = true,
  smartCompress = false,
} = {}) {
  const hasTopLayers = Array.isArray(layers) && layers.length > 0;
  if ((!Array.isArray(frames) || frames.length === 0) && !hasTopLayers) {
    throw new Error("SCML 导出至少需要 1 帧素材。");
  }

  let frameList = Array.isArray(frames) ? frames : [];
  if (frameList.length === 0 && hasTopLayers) {
    const firstWithFrames = layers.find((l) => Array.isArray(l?.frames) && l.frames.length > 0);
    const inferredCount = firstWithFrames ? firstWithFrames.frames.length : 1;
    frameList = Array.from({ length: inferredCount }, () => ({}));
  }

  const safeFps = Math.max(1, Math.min(240, Number(frameRate) || 24));
  const safeScale = Number.isFinite(Number(scale)) && Number(scale) > 0 ? Number(scale) : 1;
  const stem = safeFileStem(projectName, "animation");
  const resolvedEntityName = entityName ? safeFileStem(entityName, stem) : stem;
  const resolvedAnimName = animationName ? safeFileStem(animationName, stem) : stem;
  const resolvedFolder = String(folderName || "images").replace(/^\/+|\/+$/g, "") || "images";
  const resolvedCompression = resolvePngCompressionLevel({ compressionLevel, zopfliLevel });
  const resolvedAnchor = resolveScmlAnchor(anchor, pivotX, pivotY, centerPivot);
  const defaultPivotX = resolvedAnchor.pivotX;
  const defaultPivotY = resolvedAnchor.pivotY;

  const intervalMs = Math.round(1000 / safeFps);
  const digits = Math.max(3, String(frameList.length).length);

  const hasExplicitDurations = frameList.some(
    (frame) => Number.isFinite(Number(frame?.durationMs)) && Number(frame.durationMs) > 0,
  );
  const totalDurationMs = hasExplicitDurations
    ? frameList.reduce(
        (sum, frame) => sum + Math.max(1, Math.round(Number(frame?.durationMs) || intervalMs)),
        0,
      )
    : Math.round((frameList.length / safeFps) * 1000);

  const hasPerFrameLayers = frameList.some(
    (frame) => Array.isArray(frame?.layers) && frame.layers.length > 0,
  );
  const isMultiLayer = hasPerFrameLayers || hasTopLayers;

  const imageFiles = [];
  const imageEntries = [];
  const usedNames = new Set();
  const dedupBuckets = new Map();
  let deduplicatedCount = 0;
  let totalRefCount = 0;

  const registerImageAsset = ({
    width,
    height,
    rgba,
    rawData,
    leafName,
    timeMs,
    durationMs,
    objPivotX,
    objPivotY,
    trimmed = false,
    trimBox = null,
    offsetX = 0,
    offsetY = 0,
  }) => {
    totalRefCount++;
    const rgbaView = toUint8View(rgba);
    const dataView = toUint8View(rawData);

    if (smartCompress) {
      const fingerprintSource = rgbaView || dataView;
      if (fingerprintSource) {
        const key = `${width}x${height}:${hashByteSlice(fingerprintSource)}`;
        const bucket = dedupBuckets.get(key);
        if (bucket) {
          for (const existing of bucket) {
            if (bytesEqual(existing.fingerprintSource, fingerprintSource)) {
              deduplicatedCount++;
              return existing.fileId;
            }
          }
        }
      }
    }

    let fileName = `${resolvedFolder}/${leafName}.png`;
    if (usedNames.has(fileName)) {
      fileName = `${resolvedFolder}/${leafName}_${String(imageFiles.length + 1).padStart(digits, "0")}.png`;
    }
    usedNames.add(fileName);

    let imageData = rawData ?? null;
    if (rgbaView && (imageFormat === "png8" || !imageData)) {
      imageData = encodeScmlRgbaPng(rgbaView, width, height, {
        imageFormat,
        maxColors,
        compressionLevel: resolvedCompression,
      });
    }

    const fileId = imageFiles.length;
    const fileRecord = {
      id: fileId,
      name: fileName,
      width,
      height,
      pivotX: objPivotX,
      pivotY: objPivotY,
      timeMs,
      durationMs,
    };
    if (trimmed) {
      fileRecord.trimmed = true;
      fileRecord.trimBox = trimBox;
      fileRecord.offsetX = offsetX;
      fileRecord.offsetY = offsetY;
    }
    imageFiles.push(fileRecord);
    imageEntries.push({
      name: fileName,
      data: imageData,
    });

    if (smartCompress) {
      const fingerprintSource = rgbaView || dataView || toUint8View(imageData);
      if (fingerprintSource) {
        const key = `${width}x${height}:${hashByteSlice(fingerprintSource)}`;
        const bucket = dedupBuckets.get(key) || [];
        bucket.push({ fileId, fingerprintSource });
        dedupBuckets.set(key, bucket);
      }
    }

    return fileId;
  };

  const collectedFrames = [];
  const timelineItemsMap = new Map();
  let cursorMs = 0;

  for (let i = 0; i < frameList.length; i++) {
    const frame = frameList[i] || {};
    const timeMs = hasExplicitDurations ? cursorMs : Math.round((i * 1000) / safeFps);
    const nextTimeMs = hasExplicitDurations
      ? cursorMs + Math.max(1, Math.round(Number(frame?.durationMs) || intervalMs))
      : Math.round(((i + 1) * 1000) / safeFps);
    const durationMs = Math.max(1, nextTimeMs - timeMs);
    cursorMs = nextTimeMs;

    let frameLayerSpecs = [];
    if (hasPerFrameLayers) {
      frameLayerSpecs = (Array.isArray(frame.layers) ? frame.layers : [])
        .filter((l) => l && l.visible !== false)
        .map((l, idx) => ({
          ...l,
          _timelineKey: l.id ?? l.name ?? `layer_${idx}`,
          _timelineName: l.name ? String(l.name) : `layer_${idx}`,
        }));
    } else if (hasTopLayers) {
      const hasBaseImage = Boolean(frame.rgba || frame.png || frame.data);
      const belowLayers = [];
      const aboveLayers = [];
      layers.forEach((layer, idx) => {
        if (!layer || layer.visible === false) return;
        const perFrameItem = Array.isArray(layer.frames) ? layer.frames[i] : null;
        if (Array.isArray(layer.frames) && !perFrameItem) return;
        const merged = {
          ...layer,
          ...(perFrameItem && typeof perFrameItem === "object" ? perFrameItem : {}),
          _timelineKey: layer.id ?? layer.name ?? `layer_${idx}`,
          _timelineName: layer.name ? String(layer.name) : `layer_${idx}`,
        };
        if (layer.placement === "below") belowLayers.push(merged);
        else aboveLayers.push(merged);
      });
      if (hasBaseImage) {
        const baseSpec = {
          ...frame,
          _timelineKey: "__base__",
          _timelineName: stem,
        };
        frameLayerSpecs = [...belowLayers, baseSpec, ...aboveLayers];
      } else {
        frameLayerSpecs = [...belowLayers, ...aboveLayers];
      }
    } else {
      frameLayerSpecs = [
        {
          ...frame,
          _timelineKey: "__base__",
          _timelineName: stem,
        },
      ];
    }

    const preparedLayers = [];
    for (let layerPos = 0; layerPos < frameLayerSpecs.length; layerPos++) {
      const layer = frameLayerSpecs[layerPos];
      const width = Math.max(0, Math.floor(Number(layer.width ?? frame.width) || 0));
      const height = Math.max(0, Math.floor(Number(layer.height ?? frame.height) || 0));
      if (!width || !height) {
        throw new RangeError(`SCML 导出失败：第 ${i + 1} 帧缺少有效宽高。`);
      }

      const basePivotX = Number.isFinite(Number(layer.pivotX)) ? Number(layer.pivotX) : defaultPivotX;
      const basePivotY = Number.isFinite(Number(layer.pivotY)) ? Number(layer.pivotY) : defaultPivotY;
      const rawLeafSource =
        layer.name ||
        (isMultiLayer
          ? `${stem}_${layer._timelineName}_${String(i + 1).padStart(digits, "0")}`
          : `${stem}_${String(i + 1).padStart(digits, "0")}`);
      const leafName = safeFileStem(
        String(rawLeafSource).replace(/\.png$/i, ""),
        `frame_${String(i + 1).padStart(digits, "0")}`,
      );

      const prepared = {
        frameIndex: i,
        timelineKey: layer._timelineKey,
        timelineName: layer._timelineName,
        width,
        height,
        rgbaView: toUint8View(layer.rgba),
        rawData: layer.png ?? layer.data ?? null,
        leafName,
        basePivotX,
        basePivotY,
        x: Number.isFinite(Number(layer.x)) ? Number(layer.x) : 0,
        y: Number.isFinite(Number(layer.y)) ? Number(layer.y) : 0,
        angle: Number.isFinite(Number(layer.angle)) ? Number(layer.angle) : 0,
        scaleX:
          Number.isFinite(Number(layer.scaleX)) && Number(layer.scaleX) > 0
            ? Number(layer.scaleX)
            : safeScale,
        scaleY:
          Number.isFinite(Number(layer.scaleY)) && Number(layer.scaleY) > 0
            ? Number(layer.scaleY)
            : safeScale,
        alpha: Number.isFinite(Number(layer.opacity)) ? Math.max(0, Math.min(1, Number(layer.opacity))) : 1,
        zIndex: Number.isInteger(layer.zIndex) ? layer.zIndex : null,
        timelineOccIndex: 0,
      };

      let list = timelineItemsMap.get(prepared.timelineKey);
      if (!list) {
        list = [];
        timelineItemsMap.set(prepared.timelineKey, list);
      }
      prepared.timelineOccIndex = list.length;
      list.push(prepared);
      preparedLayers.push(prepared);
    }

    collectedFrames.push({
      id: i,
      timeMs,
      durationMs,
      layers: preparedLayers,
    });
  }

  const timelineTilePlans = new Map();
  let chosenTileSize = null;
  if (smartCompress) {
    const encodeOpts = {
      imageFormat,
      maxColors,
      compressionLevel: resolvedCompression,
    };
    for (const [timelineKey, items] of timelineItemsMap.entries()) {
      const plan = evaluateTimelineTilePlan(items, encodeOpts);
      if (plan) {
        timelineTilePlans.set(timelineKey, plan);
        if (chosenTileSize === null || plan.tileSize < chosenTileSize) {
          chosenTileSize = plan.tileSize;
        }
      }
    }
  }

  const mainlineFrames = [];
  const timelineList = [];
  const timelineIndexMap = new Map();

  const ensureTimeline = (timelineKey, timelineName) => {
    if (timelineIndexMap.has(timelineKey)) {
      return timelineIndexMap.get(timelineKey);
    }
    const idx = timelineList.length;
    timelineIndexMap.set(timelineKey, idx);
    timelineList.push({
      id: idx,
      name: timelineName,
      keys: [],
    });
    return idx;
  };

  for (const frameInfo of collectedFrames) {
    const refs = [];
    for (const prepared of frameInfo.layers) {
      const tilePlan = timelineTilePlans.get(prepared.timelineKey);
      if (tilePlan) {
        const frameTiles = tilePlan.frameTilesList[prepared.timelineOccIndex] || [];
        const ax = prepared.basePivotX * prepared.width;
        const ay = (1 - prepared.basePivotY) * prepared.height;
        const baseZ = prepared.zIndex !== null ? prepared.zIndex : refs.length;
        for (let tIdx = 0; tIdx < frameTiles.length; tIdx++) {
          const tile = frameTiles[tIdx];
          const tileTimelineKey = `${prepared.timelineKey}__tile_${tile.slotKey}`;
          const tileTimelineName = `${prepared.timelineName}_tile_${tile.slotKey}`;
          const tileLeafName = `${prepared.leafName}_tile_${tile.slotKey}`;
          const tileOffsetX = (tile.tx - ax) * prepared.scaleX;
          const tileOffsetY = (ay - tile.ty) * prepared.scaleY;

          const fileId = registerImageAsset({
            width: tile.tw,
            height: tile.th,
            rgba: tile.rgba,
            rawData: tile.png,
            leafName: tileLeafName,
            timeMs: frameInfo.timeMs,
            durationMs: frameInfo.durationMs,
            objPivotX: 0,
            objPivotY: 1,
            trimmed: true,
            trimBox: { x: tile.tx, y: tile.ty, w: tile.tw, h: tile.th },
            offsetX: tileOffsetX,
            offsetY: tileOffsetY,
          });

          const timelineIdx = ensureTimeline(tileTimelineKey, tileTimelineName);
          const timeline = timelineList[timelineIdx];
          const keyIdx = timeline.keys.length;
          timeline.keys.push({
            id: keyIdx,
            timeMs: frameInfo.timeMs,
            fileId,
            x: prepared.x + tileOffsetX,
            y: prepared.y + tileOffsetY,
            angle: prepared.angle,
            scaleX: prepared.scaleX,
            scaleY: prepared.scaleY,
            pivotX: 0,
            pivotY: 1,
            alpha: prepared.alpha,
          });

          refs.push({
            id: refs.length,
            timeline: timelineIdx,
            key: keyIdx,
            zIndex: baseZ + tIdx,
          });
        }
        continue;
      }

      let assetWidth = prepared.width;
      let assetHeight = prepared.height;
      let assetRgba = prepared.rgbaView;
      let assetRawData = prepared.rawData;
      let objPivotX = prepared.basePivotX;
      let objPivotY = prepared.basePivotY;
      let trimmed = false;
      let trimBox = null;
      let offsetX = 0;
      let offsetY = 0;

      if (trim && prepared.rgbaView) {
        const trimmedSpec = computeTrimmedFrameSpec(
          prepared.rgbaView,
          prepared.width,
          prepared.height,
          prepared.basePivotX,
          prepared.basePivotY,
        );
        assetWidth = trimmedSpec.width;
        assetHeight = trimmedSpec.height;
        assetRgba = trimmedSpec.rgba;
        assetRawData = null;
        objPivotX = trimmedSpec.pivotX;
        objPivotY = trimmedSpec.pivotY;
        trimmed = true;
        trimBox = trimmedSpec.trimBox;
        offsetX = trimmedSpec.offsetX;
        offsetY = trimmedSpec.offsetY;
      }

      const fileId = registerImageAsset({
        width: assetWidth,
        height: assetHeight,
        rgba: assetRgba,
        rawData: assetRawData,
        leafName: prepared.leafName,
        timeMs: frameInfo.timeMs,
        durationMs: frameInfo.durationMs,
        objPivotX,
        objPivotY,
        trimmed,
        trimBox,
        offsetX,
        offsetY,
      });

      const timelineIdx = ensureTimeline(prepared.timelineKey, prepared.timelineName);
      const timeline = timelineList[timelineIdx];
      const keyIdx = timeline.keys.length;
      timeline.keys.push({
        id: keyIdx,
        timeMs: frameInfo.timeMs,
        fileId,
        x: prepared.x,
        y: prepared.y,
        angle: prepared.angle,
        scaleX: prepared.scaleX,
        scaleY: prepared.scaleY,
        pivotX: objPivotX,
        pivotY: objPivotY,
        alpha: prepared.alpha,
      });

      const zIndex = prepared.zIndex !== null ? prepared.zIndex : refs.length;
      refs.push({
        id: refs.length,
        timeline: timelineIdx,
        key: keyIdx,
        zIndex,
      });
    }

    mainlineFrames.push({
      id: frameInfo.id,
      timeMs: frameInfo.timeMs,
      refs,
    });
  }

  const useSpriteTimelines = isMultiLayer || timelineList.length > 1;
  const fileElements = imageFiles
    .map(
      (file) =>
        `    <file id="${file.id}" name="${escapeXml(file.name)}" width="${file.width}" height="${file.height}" pivot_x="0" pivot_y="1" />`,
    )
    .join("\n");

  const mainlineKeys = mainlineFrames
    .map((mf) => {
      const refLines = mf.refs
        .map(
          (ref) =>
            `          <object_ref id="${ref.id}" timeline="${ref.timeline}" key="${ref.key}" z_index="${ref.zIndex}" />`,
        )
        .join("\n");
      return `        <key id="${mf.id}" time="${mf.timeMs}">\n${refLines}\n        </key>`;
    })
    .join("\n");

  const timelineBlocks = timelineList
    .map((tl) => {
      const keyLines = tl.keys
        .map(
          (k) =>
            `        <key id="${k.id}" time="${k.timeMs}" spin="0">\n          <object folder="0" file="${k.fileId}" x="${formatScmlNumber(k.x)}" y="${formatScmlNumber(k.y)}" angle="${formatScmlNumber(k.angle)}" scale_x="${formatScmlNumber(k.scaleX)}" scale_y="${formatScmlNumber(k.scaleY)}" pivot_x="${formatScmlNumber(k.pivotX)}" pivot_y="${formatScmlNumber(k.pivotY)}" a="${formatScmlNumber(k.alpha)}" />\n        </key>`,
        )
        .join("\n");
      const typeAttr = useSpriteTimelines ? ' type="sprite"' : "";
      return `      <timeline id="${tl.id}" name="${escapeXml(tl.name)}"${typeAttr}>\n${keyLines}\n      </timeline>`;
    })
    .join("\n");

  const scmlXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<spriter_data scml_version="1.0" generator="FramePacker" generator_version="b4">',
    `  <folder id="0" name="${escapeXml(resolvedFolder)}">`,
    fileElements,
    "  </folder>",
    `  <entity id="0" name="${escapeXml(resolvedEntityName)}">`,
    `    <animation id="0" name="${escapeXml(resolvedAnimName)}" length="${totalDurationMs}" interval="${intervalMs}" looping="${looping ? "true" : "false"}">`,
    "      <mainline>",
    mainlineKeys,
    "      </mainline>",
    timelineBlocks,
    "    </animation>",
    "  </entity>",
    "</spriter_data>",
    "",
  ].join("\n");

  const scmlFileName = `${stem}.scml`;
  const smartCompressStrategy = !smartCompress ? "none" : timelineTilePlans.size > 0 ? "tile" : "dedup";
  return {
    scmlFileName,
    scmlXml,
    entries: [{ name: scmlFileName, data: scmlXml }, ...imageEntries],
    imageFiles,
    totalDurationMs,
    intervalMs,
    trim: Boolean(trim),
    anchor: resolvedAnchor.anchor,
    smartCompress: Boolean(smartCompress),
    smartCompressed: deduplicatedCount > 0 || timelineTilePlans.size > 0,
    smartCompressStrategy,
    tileSize: chosenTileSize,
    deduplicatedCount,
    uniqueFileCount: imageFiles.length,
    totalRefCount,
    reuseRatio: totalRefCount > 0 ? 1 - imageFiles.length / totalRefCount : 0,
  };
}

function resolveMediaBunnyQuality(quality) {
  if (quality instanceof Quality) return quality;
  const presets = {
    "very-low": QUALITY_VERY_LOW,
    low: QUALITY_LOW,
    medium: QUALITY_MEDIUM,
    high: QUALITY_HIGH,
    "very-high": QUALITY_VERY_HIGH,
  };
  if (typeof quality === "string" && presets[quality]) return presets[quality];
  if (typeof quality === "number" && Number.isFinite(quality)) {
    return new Quality(Math.max(0, Math.min(1, quality)));
  }
  return QUALITY_HIGH;
}

function createDefaultCanvas(width, height) {
  if (typeof OffscreenCanvas === "function") {
    return new OffscreenCanvas(width, height);
  }
  if (typeof document !== "undefined" && typeof document.createElement === "function") {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  throw new Error("当前环境缺少 Canvas / OffscreenCanvas，无法进行视频编码。");
}

function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  if (signal.reason instanceof Error) throw signal.reason;
  const error = new Error(typeof signal.reason === "string" ? signal.reason : "视频导出已取消。");
  error.name = "AbortError";
  throw error;
}

async function resolveFrameDrawable(frame) {
  if (!frame) return { drawable: null, close: null };
  if (typeof frame.read === "function") {
    const image = await frame.read();
    return {
      drawable: image,
      close: () => {
        if (typeof image?.close === "function") image.close();
      },
    };
  }
  const drawable = frame.image ?? frame.canvas ?? frame.source ?? frame;
  return { drawable, close: null };
}

/**
 * 使用 mediabunny 与 WebCodecs 将序列帧编码为 MP4 或透明/不透明 WebM 视频。
 * @param {{
 *   frames: Array<any>,
 *   width: number,
 *   height: number,
 *   fps?: number,
 *   format?: "mp4" | "webm",
 *   codec?: "vp9" | "vp8" | "av1" | "avc" | "hevc",
 *   quality?: "very-low" | "low" | "medium" | "high" | "very-high" | number | Quality,
 *   transparent?: boolean,
 *   backgroundColor?: string,
 *   signal?: AbortSignal,
 *   onProgress?: (current: number, total: number) => void,
 *   createCanvas?: (width: number, height: number) => HTMLCanvasElement | OffscreenCanvas,
 * }} options 视频编码参数
 * @returns {Promise<{ bytes: Uint8Array, buffer: ArrayBuffer, blob: Blob|null, mimeType: string, codec: string, format: "mp4" | "webm", width: number, height: number, fps: number, frameCount: number }>}
 */
export async function encodeVideoWithMediaBunny({
  frames,
  width,
  height,
  fps = 24,
  format = "mp4",
  codec: preferredCodec,
  quality = "high",
  transparent,
  backgroundColor = "#000000",
  signal,
  onProgress,
  createCanvas = createDefaultCanvas,
} = {}) {
  throwIfAborted(signal);

  const normalizedFormat = String(format || "mp4").toLowerCase();
  if (normalizedFormat !== "mp4" && normalizedFormat !== "webm") {
    throw new Error(`不支持的视频格式 "${format}"，仅支持 "mp4" 或 "webm"。`);
  }
  if (!Array.isArray(frames) || frames.length === 0) {
    throw new Error("视频导出至少需要 1 帧素材。");
  }
  const targetWidth = Math.floor(Number(width) || 0);
  const targetHeight = Math.floor(Number(height) || 0);
  if (targetWidth <= 0 || targetHeight <= 0) {
    throw new RangeError("视频导出失败：width 和 height 必须为正整数。");
  }
  const safeFps = Math.max(1, Math.min(120, Number(fps) || 24));

  if (typeof VideoEncoder !== "function") {
    throw new Error(
      `当前环境不支持 WebCodecs VideoEncoder，无法编码 ${normalizedFormat.toUpperCase()} 视频。请使用桌面端 Chrome、Edge 或新版 Safari。`,
    );
  }

  const wantAlpha = normalizedFormat === "webm" ? transparent !== false : false;
  const outputFormat = normalizedFormat === "webm" ? new WebMOutputFormat() : new Mp4OutputFormat();
  const supported = outputFormat.getSupportedVideoCodecs();
  const baseOrder = normalizedFormat === "webm" ? ["vp9", "vp8", "av1"] : ["avc", "hevc", "vp9", "av1"];
  const normalizedPreferred = typeof preferredCodec === "string" ? preferredCodec.trim().toLowerCase() : "";
  const preferredOrder =
    normalizedPreferred && baseOrder.includes(normalizedPreferred)
      ? [normalizedPreferred, ...baseOrder.filter((c) => c !== normalizedPreferred)]
      : baseOrder;
  const candidateCodecs = preferredOrder.filter((codec) => supported.includes(codec));
  const resolvedQuality = resolveMediaBunnyQuality(quality);

  let codec = await getFirstEncodableVideoCodec(candidateCodecs, {
    width: targetWidth,
    height: targetHeight,
    quality: resolvedQuality,
    frameRate: safeFps,
    alpha: wantAlpha ? "keep" : "discard",
  });

  if (!codec) {
    const dimensionHint =
      normalizedFormat === "mp4" && (targetWidth % 2 !== 0 || targetHeight % 2 !== 0)
        ? `当前尺寸 ${targetWidth}×${targetHeight} 包含奇数边长，部分 MP4/H.264 硬件编码器要求宽高为偶数；`
        : "";
    const alphaHint = wantAlpha
      ? "当前设备或浏览器不支持透明通道 WebM（VP9/VP8 alpha）编码，可改用不透明背景或 APNG；"
      : "";
    throw new Error(
      `无法启动 ${normalizedFormat.toUpperCase()} 编码器（已检查：${candidateCodecs.join(", ") || "无可用编码器"}）。${dimensionHint}${alphaHint}请检查浏览器 WebCodecs 硬件/Codec 支持情况。`,
    );
  }

  const canvas = createCanvas(targetWidth, targetHeight);
  const context = canvas.getContext("2d", { alpha: wantAlpha, willReadFrequently: false });
  if (!context) {
    throw new Error("无法获取视频编码所需 2D Canvas 上下文。");
  }

  const target = new BufferTarget();
  const output = new Output({ format: outputFormat, target });
  const videoSource = new CanvasSource(canvas, {
    codec,
    quality: resolvedQuality,
    alpha: wantAlpha ? "keep" : "discard",
  });

  output.addVideoTrack(videoSource, {
    frameRate: safeFps,
    canBeTransparent: wantAlpha,
  });

  let finalized = false;
  try {
    await output.start();
    throwIfAborted(signal);

    let timestampSec = 0;
    const defaultDurationSec = 1 / safeFps;

    for (let i = 0; i < frames.length; i++) {
      throwIfAborted(signal);
      const frame = frames[i];
      const durationSec =
        Number.isFinite(Number(frame?.durationMs)) && Number(frame.durationMs) > 0
          ? Number(frame.durationMs) / 1000
          : defaultDurationSec;

      context.clearRect(0, 0, targetWidth, targetHeight);
      if (!wantAlpha) {
        context.fillStyle = backgroundColor || "#000000";
        context.fillRect(0, 0, targetWidth, targetHeight);
      }
      context.imageSmoothingEnabled = false;

      const { drawable, close } = await resolveFrameDrawable(frame);
      try {
        throwIfAborted(signal);
        if (drawable) {
          const srcW = Number(frame?.width || drawable.width || targetWidth);
          const srcH = Number(frame?.height || drawable.height || targetHeight);
          const fit = Math.min(targetWidth / srcW, targetHeight / srcH);
          const drawW = Math.max(1, Math.round(srcW * fit));
          const drawH = Math.max(1, Math.round(srcH * fit));
          const drawX = Math.floor((targetWidth - drawW) / 2);
          const drawY = targetHeight - drawH;
          context.drawImage(drawable, drawX, drawY, drawW, drawH);
        }
      } finally {
        if (close) close();
      }

      throwIfAborted(signal);
      await videoSource.add(timestampSec, durationSec);
      timestampSec += durationSec;
      onProgress?.(i + 1, frames.length);
    }

    throwIfAborted(signal);
    videoSource.close();
    await output.finalize();
    finalized = true;

    const buffer = target.buffer;
    const bytes = new Uint8Array(buffer);
    const mimeType = await output.getMimeType();
    const blob = typeof Blob === "function" ? new Blob([bytes], { type: mimeType }) : null;
    return {
      bytes,
      buffer,
      blob,
      mimeType,
      codec,
      format: normalizedFormat,
      width: targetWidth,
      height: targetHeight,
      fps: safeFps,
      frameCount: frames.length,
    };
  } catch (error) {
    try {
      videoSource.close();
    } catch {
      // 忽略关闭源时的次生错误
    }
    if (!finalized) {
      await output.cancel().catch(() => {});
    }
    if (signal?.aborted) {
      throwIfAborted(signal);
    }
    throw new Error(`${normalizedFormat.toUpperCase()} 视频编码失败（codec=${codec}）：${error.message}`, {
      cause: error,
    });
  } finally {
    if ("width" in canvas && "height" in canvas) {
      try {
        canvas.width = 1;
        canvas.height = 1;
      } catch {
        // 忽略只读或已释放画布清理异常
      }
    }
  }
}
