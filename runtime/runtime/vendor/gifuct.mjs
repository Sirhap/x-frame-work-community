// GIF 解码：gifuct-js 与其依赖 js-binary-schema-parser 的上游可读源码。
//
//   gifuct-js               2.1.2  MIT   Copyright (c) Matt Way
//   js-binary-schema-parser 2.0.3  MIT   Copyright (c) Matt Way
//
// 本地修改（必须保留，见 decompressFrame 内的注释）：
//   上游把 transparentIndex 读成 `frame.gce.extras.transparentColorIndex`，而 schema 里
//   该字段与 extras 平级，导致 GIF 透明度失效。站点改读 `frame.gce.transparentColorIndex`。

// ── js-binary-schema-parser：二进制 schema 解析器 ────────────────────────────

/** 按 schema 依次从 stream 读取并填充 result。 */
export const parse = (stream, schema, result = {}, parent = result) => {
  if (Array.isArray(schema)) {
    schema.forEach((partSchema) => parse(stream, partSchema, result, parent));
  } else if (typeof schema === "function") {
    schema(stream, result, parent, parse);
  } else {
    const key = Object.keys(schema)[0];
    if (Array.isArray(schema[key])) {
      parent[key] = {};
      parse(stream, schema[key], result, parent[key]);
    } else {
      parent[key] = schema[key](stream, result, parent, parse);
    }
  }
  return result;
};

/** 仅当 conditionFunc 为真时才解析 schema。 */
export const conditional = (schema, conditionFunc) => (stream, result, parent, parse) => {
  if (conditionFunc(stream, result, parent)) {
    parse(stream, schema, result, parent);
  }
};

/** 反复解析 schema 直到 continueFunc 为假，收集成数组。 */
export const loop = (schema, continueFunc) => (stream, result, parent, parse) => {
  const arr = [];
  let lastStreamPos = stream.pos;
  while (continueFunc(stream, result, parent)) {
    const newParent = {};
    parse(stream, schema, result, newParent);
    // 整个文件已解析完但没有终止符、且 stream 位置也不再前进时会无限递归，
    // 这里用位置未变作为保护条件。
    if (stream.pos === lastStreamPos) {
      break;
    }
    lastStreamPos = stream.pos;
    arr.push(newParent);
  }
  return arr;
};

// ── js-binary-schema-parser：Uint8Array 流与读取器 ──────────────────────────

export const buildStream = (uint8Data) => ({
  data: uint8Data,
  pos: 0,
});

export const readByte = () => (stream) => {
  return stream.data[stream.pos++];
};

export const peekByte = (offset = 0) => (stream) => {
  return stream.data[stream.pos + offset];
};

export const readBytes = (length) => (stream) => {
  return stream.data.subarray(stream.pos, (stream.pos += length));
};

export const peekBytes = (length) => (stream) => {
  return stream.data.subarray(stream.pos, stream.pos + length);
};

export const readString = (length) => (stream) => {
  return Array.from(readBytes(length)(stream))
    .map((value) => String.fromCharCode(value))
    .join("");
};

export const readUnsigned = (littleEndian) => (stream) => {
  const bytes = readBytes(2)(stream);
  return littleEndian ? (bytes[1] << 8) + bytes[0] : (bytes[0] << 8) + bytes[1];
};

export const readArray = (byteSize, totalOrFunc) => (stream, result, parent) => {
  const total = typeof totalOrFunc === "function" ? totalOrFunc(stream, result, parent) : totalOrFunc;

  const parser = readBytes(byteSize);
  const arr = new Array(total);
  for (var i = 0; i < total; i++) {
    arr[i] = parser(stream);
  }
  return arr;
};

const subBitsTotal = (bits, startIndex, length) => {
  var result = 0;
  for (var i = 0; i < length; i++) {
    result += bits[startIndex + i] && 2 ** (length - i - 1);
  }
  return result;
};

export const readBits = (schema) => (stream) => {
  const byte = readByte()(stream);
  // 把字节展开成位数组
  const bits = new Array(8);
  for (var i = 0; i < 8; i++) {
    bits[7 - i] = !!(byte & (1 << i));
  }
  // 按 schema 把位数组还原成各字段
  return Object.keys(schema).reduce((res, key) => {
    const def = schema[key];
    if (def.length) {
      res[key] = subBitsTotal(bits, def.index, def.length);
    } else {
      res[key] = bits[def.index];
    }
    return res;
  }, {});
};

// ── js-binary-schema-parser：GIF schema ─────────────────────────────────────

// 以 0x00 结尾的子块序列
var subBlocksSchema = {
  blocks: (stream) => {
    const terminator = 0x00;
    const chunks = [];
    const streamSize = stream.data.length;
    var total = 0;
    for (var size = readByte()(stream); size !== terminator; size = readByte()(stream)) {
      // 文件损坏、终止符不对时 size 可能变成 undefined，这里保护避免死循环
      if (!size) break;
      // 捕获没有终止符的损坏文件
      if (stream.pos + size >= streamSize) {
        const availableSize = streamSize - stream.pos;
        chunks.push(readBytes(availableSize)(stream));
        total += availableSize;
        break;
      }
      chunks.push(readBytes(size)(stream));
      total += size;
    }
    const result = new Uint8Array(total);
    var offset = 0;
    for (var i = 0; i < chunks.length; i++) {
      result.set(chunks[i], offset);
      offset += chunks[i].length;
    }
    return result;
  },
};

// 图形控制扩展
const gceSchema = conditional(
  {
    gce: [
      { codes: readBytes(2) },
      { byteSize: readByte() },
      {
        extras: readBits({
          future: { index: 0, length: 3 },
          disposal: { index: 3, length: 3 },
          userInput: { index: 6 },
          transparentColorGiven: { index: 7 },
        }),
      },
      { delay: readUnsigned(true) },
      { transparentColorIndex: readByte() },
      { terminator: readByte() },
    ],
  },
  (stream) => {
    var codes = peekBytes(2)(stream);
    return codes[0] === 0x21 && codes[1] === 0xf9;
  },
);

// 图像块
const imageSchema = conditional(
  {
    image: [
      { code: readByte() },
      {
        descriptor: [
          { left: readUnsigned(true) },
          { top: readUnsigned(true) },
          { width: readUnsigned(true) },
          { height: readUnsigned(true) },
          {
            lct: readBits({
              exists: { index: 0 },
              interlaced: { index: 1 },
              sort: { index: 2 },
              future: { index: 3, length: 2 },
              size: { index: 5, length: 3 },
            }),
          },
        ],
      },
      conditional(
        {
          lct: readArray(3, (stream, result, parent) => {
            return Math.pow(2, parent.descriptor.lct.size + 1);
          }),
        },
        (stream, result, parent) => {
          return parent.descriptor.lct.exists;
        },
      ),
      { data: [{ minCodeSize: readByte() }, subBlocksSchema] },
    ],
  },
  (stream) => {
    return peekByte()(stream) === 0x2c;
  },
);

// 纯文本块
const textSchema = conditional(
  {
    text: [
      { codes: readBytes(2) },
      { blockSize: readByte() },
      {
        preData: (stream, result, parent) => readBytes(parent.text.blockSize)(stream),
      },
      subBlocksSchema,
    ],
  },
  (stream) => {
    var codes = peekBytes(2)(stream);
    return codes[0] === 0x21 && codes[1] === 0x01;
  },
);

// 应用扩展块
const applicationSchema = conditional(
  {
    application: [
      { codes: readBytes(2) },
      { blockSize: readByte() },
      { id: (stream, result, parent) => readString(parent.blockSize)(stream) },
      subBlocksSchema,
    ],
  },
  (stream) => {
    var codes = peekBytes(2)(stream);
    return codes[0] === 0x21 && codes[1] === 0xff;
  },
);

// 注释块
const commentSchema = conditional(
  {
    comment: [{ codes: readBytes(2) }, subBlocksSchema],
  },
  (stream) => {
    var codes = peekBytes(2)(stream);
    return codes[0] === 0x21 && codes[1] === 0xfe;
  },
);

const gifSchema = [
  { header: [{ signature: readString(3) }, { version: readString(3) }] },
  {
    lsd: [
      { width: readUnsigned(true) },
      { height: readUnsigned(true) },
      {
        gct: readBits({
          exists: { index: 0 },
          resolution: { index: 1, length: 3 },
          sort: { index: 4 },
          size: { index: 5, length: 3 },
        }),
      },
      { backgroundColorIndex: readByte() },
      { pixelAspectRatio: readByte() },
    ],
  },
  conditional(
    {
      gct: readArray(3, (stream, result) => Math.pow(2, result.lsd.gct.size + 1)),
    },
    (stream, result) => result.lsd.gct.exists,
  ),
  // 内容帧
  {
    frames: loop(
      [gceSchema, applicationSchema, commentSchema, imageSchema, textSchema],
      (stream) => {
        var nextCode = peekByte()(stream);
        // 不检查终止符，而是检查是否还存在扩展块或图像块，避免无限循环
        return nextCode === 0x21 || nextCode === 0x2c;
      },
    ),
  },
];

// ── gifuct-js：LZW 解压 ──────────────────────────────────────────────────────

/**
 * LZW 解压的 JavaScript 移植。
 * 原始 Java 实现：https://gist.github.com/devunwired/4479231
 */
export const lzw = (minCodeSize, data, pixelCount) => {
  const MAX_STACK_SIZE = 4096;
  const nullCode = -1;
  const npix = pixelCount;
  var available,
    clear,
    code_mask,
    code_size,
    end_of_information,
    in_code,
    old_code,
    bits,
    code,
    i,
    datum,
    data_size,
    first,
    top,
    bi,
    pi;

  const dstPixels = new Array(pixelCount);
  const prefix = new Array(MAX_STACK_SIZE);
  const suffix = new Array(MAX_STACK_SIZE);
  const pixelStack = new Array(MAX_STACK_SIZE + 1);

  // 初始化 GIF 数据流解码器
  data_size = minCodeSize;
  clear = 1 << data_size;
  end_of_information = clear + 1;
  available = clear + 2;
  old_code = nullCode;
  code_size = data_size + 1;
  code_mask = (1 << code_size) - 1;
  for (code = 0; code < clear; code++) {
    prefix[code] = 0;
    suffix[code] = code;
  }

  // 解码 GIF 像素流
  var datum, bits, count, first, top, pi, bi;
  datum = bits = count = first = top = pi = bi = 0;
  for (i = 0; i < npix; ) {
    if (top === 0) {
      if (bits < code_size) {
        // 取下一个字节
        datum += data[bi] << bits;

        bits += 8;
        bi++;
        continue;
      }
      // 取下一个码
      code = datum & code_mask;
      datum >>= code_size;
      bits -= code_size;
      // 解释该码
      if (code > available || code == end_of_information) {
        break;
      }
      if (code == clear) {
        // 重置解码器
        code_size = data_size + 1;
        code_mask = (1 << code_size) - 1;
        available = clear + 2;
        old_code = nullCode;
        continue;
      }
      if (old_code == nullCode) {
        pixelStack[top++] = suffix[code];
        old_code = code;
        first = code;
        continue;
      }
      in_code = code;
      if (code == available) {
        pixelStack[top++] = first;
        code = old_code;
      }
      while (code > clear) {
        pixelStack[top++] = suffix[code];
        code = prefix[code];
      }

      first = suffix[code] & 0xff;
      pixelStack[top++] = first;

      // 有空间时才把新串加入码表；没有就继续用当前码表直到遇到 clear 码
      // （GIF 规范里的延迟 clear 实现）
      if (available < MAX_STACK_SIZE) {
        prefix[available] = old_code;
        suffix[available] = first;
        available++;
        if ((available & code_mask) === 0 && available < MAX_STACK_SIZE) {
          code_size++;
          code_mask += available;
        }
      }
      old_code = in_code;
    }
    // 从像素栈弹出一个像素
    top--;
    dstPixels[pi++] = pixelStack[top];
    i++;
  }

  for (i = pi; i < npix; i++) {
    dstPixels[i] = 0; // 补齐缺失像素
  }

  return dstPixels;
};

// ── gifuct-js：去隔行 ───────────────────────────────────────────────────────

/** 去隔行函数，来自 https://github.com/shachaf/jsgif */
export const deinterlace = (pixels, width) => {
  const newPixels = new Array(pixels.length);
  const rows = pixels.length / width;
  const cpRow = function (toRow, fromRow) {
    const fromPixels = pixels.slice(fromRow * width, (fromRow + 1) * width);
    newPixels.splice.apply(newPixels, [toRow * width, width].concat(fromPixels));
  };

  // 见附录 E
  const offsets = [0, 4, 2, 1];
  const steps = [8, 8, 4, 2];

  var fromRow = 0;
  for (var pass = 0; pass < 4; pass++) {
    for (var toRow = offsets[pass]; toRow < rows; toRow += steps[pass]) {
      cpRow(toRow, fromRow);
      fromRow++;
    }
  }

  return newPixels;
};

// ── gifuct-js：对外接口 ──────────────────────────────────────────────────────

export const parseGIF = (arrayBuffer) => {
  const byteData = new Uint8Array(arrayBuffer);
  return parse(buildStream(byteData), gifSchema);
};

const generatePatch = (image) => {
  const totalPixels = image.pixels.length;
  const patchData = new Uint8ClampedArray(totalPixels * 4);
  for (var i = 0; i < totalPixels; i++) {
    const pos = i * 4;
    const colorIndex = image.pixels[i];
    const color = image.colorTable[colorIndex] || [0, 0, 0];
    patchData[pos] = color[0];
    patchData[pos + 1] = color[1];
    patchData[pos + 2] = color[2];
    patchData[pos + 3] = colorIndex !== image.transparentIndex ? 255 : 0;
  }

  return patchData;
};

export const decompressFrame = (frame, gct, buildImagePatch) => {
  if (!frame.image) {
    console.warn("gif frame does not have associated image.");
    return;
  }

  const { image } = frame;

  // 像素总数
  const totalPixels = image.descriptor.width * image.descriptor.height;
  // LZW 解压
  var pixels = lzw(image.data.minCodeSize, image.data.blocks, totalPixels);

  // 需要时去隔行
  if (image.descriptor.lct.interlaced) {
    pixels = deinterlace(pixels, image.descriptor.width);
  }

  const resultImage = {
    pixels: pixels,
    dims: {
      top: frame.image.descriptor.top,
      left: frame.image.descriptor.left,
      width: frame.image.descriptor.width,
      height: frame.image.descriptor.height,
    },
  };

  // 颜色表
  if (image.descriptor.lct && image.descriptor.lct.exists) {
    resultImage.colorTable = image.lct;
  } else {
    resultImage.colorTable = gct;
  }

  // 逐帧的图形控制信息
  if (frame.gce) {
    resultImage.delay = (frame.gce.delay || 10) * 10; // 转成毫秒
    resultImage.disposalType = frame.gce.extras.disposal;
    // 透明度
    if (frame.gce.extras.transparentColorGiven) {
      // 本地修改（保留）：上游 2.1.x 这里写的是 `frame.gce.extras.transparentColorIndex`，
      // 但 GIF schema 把 transparentColorIndex 放在 gce 下、与 extras 平级，
      // 所以上游那行永远读到 undefined，generatePatch 的
      // `colorIndex !== image.transparentIndex` 恒为真，GIF 透明度实际失效。
      // 站点改读 gce.transparentColorIndex，透明像素才真正变成 alpha 0。
      resultImage.transparentIndex = frame.gce.transparentColorIndex;
    }
  }

  // 需要时生成画布可用的 ImageData
  if (buildImagePatch) {
    resultImage.patch = generatePatch(resultImage);
  }

  return resultImage;
};

export const decompressFrames = (parsedGif, buildImagePatches) => {
  return parsedGif.frames
    .filter((f) => f.image)
    .map((f) => decompressFrame(f, parsedGif.gct, buildImagePatches));
};
