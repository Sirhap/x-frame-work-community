import { exportTimeline } from "./local-export-options.js";

function readEbmlSize(bytes, offset) {
  if (offset >= bytes.length) return null;
  const firstByte = bytes[offset];
  if (0 === firstByte) return null;
  let lengthSize = 0,
    mask = 128;
  for (; 0 == (firstByte & mask) && lengthSize < 8;) (lengthSize++, (mask >>= 1));
  lengthSize++;
  if (offset + lengthSize > bytes.length) return null;

  let value = firstByte & (mask - 1);
  // The width marker is excluded. An eight-byte unknown size starts with 0x01, not 0xff.
  let unknown = value === mask - 1;
  for (let byteIndex = 1; byteIndex < lengthSize; byteIndex++) {
    const byte = bytes[offset + byteIndex];
    unknown = unknown && byte === 255;
    value = 256 * value + byte;
  }
  return { value, length: lengthSize, unknown };
}
function writeEbmlSize(bytes, offset, value, lengthSize) {
  const marker = 128 >> (lengthSize - 1);
  // Segment sizes can occupy eight bytes. Arithmetic avoids the 32-bit shift limit.
  for (let byteIndex = lengthSize - 1; byteIndex > 0; byteIndex--) {
    bytes[offset + byteIndex] = value % 256;
    value = Math.floor(value / 256);
  }
  bytes[offset] = marker | value;
}
function readEbmlElementId(bytes, offset) {
  if (offset >= bytes.length) return null;
  const firstByte = bytes[offset];
  if (0 === firstByte) return null;
  let idLength = 0,
    mask = 128;
  for (; 0 == (firstByte & mask) && idLength < 8;) (idLength++, (mask >>= 1));
  idLength++;
  let id = 0;
  for (let byteIndex = 0; byteIndex < idLength && !(offset + byteIndex >= bytes.length); byteIndex++)
    id = 256 * id + bytes[offset + byteIndex];
  return { id, length: idLength };
}
function parseEbmlBlockHeader(bytes, offset, end) {
  if (end - offset < 4) return null;
  const firstByte = bytes[offset];
  if (0 === firstByte) return null;
  let trackLen = 0,
    mask = 128;
  for (; 0 == (firstByte & mask) && trackLen < 4;) (trackLen++, (mask >>= 1));
  if ((trackLen++, offset + trackLen + 3 > end)) return null;
  const flagsOffset = offset + trackLen + 2;
  return { trackLen, tsOffset: offset + trackLen, flagsOffset, isKeyframe: 0 != (128 & bytes[flagsOffset]) };
}
function backfillEbmlElementSize(bytes, element, dataEnd) {
  const elementId = readEbmlElementId(bytes, element.offset),
    sizeInfo = readEbmlSize(bytes, element.offset + elementId.length);
  if (!sizeInfo.unknown) {
    const newSize = dataEnd - (element.offset + elementId.length + sizeInfo.length);
    writeEbmlSize(bytes, element.offset + elementId.length, newSize, sizeInfo.length);
  }
}
export async function patchWebmDuration(webmBlob, targetFrameCount, fps, durations) {
  try {
    const arrayBuffer = await webmBlob.arrayBuffer(),
      bytes = new Uint8Array(arrayBuffer),
      view = new DataView(arrayBuffer),
      segment = (function (bytes) {
        let cursor = 0;
        for (; cursor < bytes.length;) {
          const elementId = readEbmlElementId(bytes, cursor);
          if (!elementId) break;
          const sizeInfo = readEbmlSize(bytes, cursor + elementId.length);
          if (!sizeInfo) break;
          const dataStart = cursor + elementId.length + sizeInfo.length;
          if (408125543 === elementId.id)
            return {
              dataStart,
              end: sizeInfo.unknown ? bytes.length : Math.min(dataStart + sizeInfo.value, bytes.length),
            };
          cursor = sizeInfo.unknown ? bytes.length : dataStart + sizeInfo.value;
        }
        return null;
      })(bytes);
    if (!segment) return webmBlob;
    const { tscale, durationOffset, dataLen, dataOffset } = (function (bytes, start, end) {
      let tscale = 1000000,
        durationOffset = -1,
        dataLen = 0,
        dataOffset = -1,
        cursor = start;
      for (; cursor < end;) {
        const elementId = readEbmlElementId(bytes, cursor);
        if (!elementId) break;
        const sizeInfo = readEbmlSize(bytes, cursor + elementId.length);
        if (!sizeInfo) break;
        const dataStart = cursor + elementId.length + sizeInfo.length,
          elementEnd = sizeInfo.unknown ? end : Math.min(dataStart + sizeInfo.value, end);
        if (357149030 === elementId.id) {
          let infoCursor = dataStart;
          for (; infoCursor < elementEnd;) {
            const childId = readEbmlElementId(bytes, infoCursor);
            if (!childId) break;
            const childSize = readEbmlSize(bytes, infoCursor + childId.length);
            if (!childSize) break;
            const childDataStart = infoCursor + childId.length + childSize.length,
              childEnd = Math.min(childDataStart + childSize.value, elementEnd);
            if (2807729 === childId.id) {
              tscale = 0;
              for (let byteIndex = 0; byteIndex < childSize.value; byteIndex++)
                tscale = 256 * tscale + bytes[childDataStart + byteIndex];
            } else
              17545 === childId.id &&
                ((durationOffset = infoCursor), (dataLen = childSize.value), (dataOffset = childDataStart));
            infoCursor = childEnd;
          }
          break;
        }
        cursor = elementEnd;
      }
      return { tscale, durationOffset, dataLen, dataOffset };
    })(bytes, segment.dataStart, segment.end);
    if (durationOffset >= 0 && (4 === dataLen || 8 === dataLen)) {
      const durationValue = (1000000000 * (targetFrameCount / fps)) / tscale;
      4 === dataLen
        ? view.setFloat32(dataOffset, durationValue, false)
        : view.setFloat64(dataOffset, durationValue, false);
    }
    const clusters = [];
    let cursor = segment.dataStart;
    for (; cursor < segment.end;) {
      const elementId = readEbmlElementId(bytes, cursor);
      if (!elementId) break;
      const sizeInfo = readEbmlSize(bytes, cursor + elementId.length);
      if (!sizeInfo) break;
      const dataStart = cursor + elementId.length + sizeInfo.length,
        elementEnd = sizeInfo.unknown ? segment.end : Math.min(dataStart + sizeInfo.value, segment.end);
      if (524531317 === elementId.id) {
        let clusterTimestamp = 0;
        const blocks = [];
        let childCursor = dataStart;
        for (; childCursor < elementEnd;) {
          const childId = readEbmlElementId(bytes, childCursor);
          if (!childId) break;
          const childSize = readEbmlSize(bytes, childCursor + childId.length);
          if (!childSize) break;
          const childDataStart = childCursor + childId.length + childSize.length,
            childEnd = childSize.unknown
              ? elementEnd
              : Math.min(childDataStart + childSize.value, elementEnd);
          if (231 === childId.id) {
            clusterTimestamp = 0;
            for (let byteIndex = 0; byteIndex < childSize.value; byteIndex++)
              clusterTimestamp = 256 * clusterTimestamp + bytes[childDataStart + byteIndex];
          } else {
            if (163 === childId.id) {
              const blockHeader = parseEbmlBlockHeader(bytes, childDataStart, childEnd);
              if (blockHeader) {
                const relativeTs = view.getInt16(blockHeader.tsOffset, false);
                blocks.push({ ...blockHeader, absTs: clusterTimestamp + relativeTs });
              }
            } else {
              if (160 === childId.id) {
                let groupCursor = childDataStart;
                for (; groupCursor < childEnd;) {
                  const groupChildId = readEbmlElementId(bytes, groupCursor);
                  if (!groupChildId) break;
                  const groupChildSize = readEbmlSize(bytes, groupCursor + groupChildId.length);
                  if (!groupChildSize) break;
                  const groupChildDataStart = groupCursor + groupChildId.length + groupChildSize.length,
                    groupChildEnd = Math.min(groupChildDataStart + groupChildSize.value, childEnd);
                  if (161 === groupChildId.id) {
                    const blockHeader = parseEbmlBlockHeader(bytes, groupChildDataStart, groupChildEnd);
                    if (blockHeader) {
                      const relativeTs = view.getInt16(blockHeader.tsOffset, false);
                      blocks.push({ ...blockHeader, absTs: clusterTimestamp + relativeTs });
                    }
                  }
                  groupCursor = groupChildEnd;
                }
              }
            }
          }
          childCursor = childEnd;
        }
        clusters.push({ offset: cursor, end: elementEnd, timestamp: clusterTimestamp, blocks });
      }
      cursor = elementEnd;
    }
    const allBlocks = clusters.flatMap((cluster) => cluster.blocks),
      blockCount = allBlocks.length,
      frameDurationMs = 1000 / fps,
      variableTimeline = exportTimeline(durations, frameDurationMs);
    let writtenFrames = 0;
    for (const cluster of clusters)
      for (const block of cluster.blocks) {
        if (writtenFrames >= targetFrameCount) break;
        let relativeTs =
          Math.round(variableTimeline?.[writtenFrames].position ?? writtenFrames * frameDurationMs) -
          cluster.timestamp;
        (relativeTs < -32768 && (relativeTs = -32768),
          relativeTs > 32767 && (relativeTs = 32767),
          view.setInt16(block.tsOffset, relativeTs, false),
          0 === writtenFrames && (bytes[block.flagsOffset] |= 128),
          writtenFrames++);
      }
    if (blockCount <= targetFrameCount) return new Blob([arrayBuffer], { type: "video/webm" });
    const cutOffset =
        (function (bytes, clusters, startClusterIndex, skipBlockCount, keepBlockCount, limitEnd) {
          let skippedBlocks = 0,
            keptBlocks = 0;
          for (let clusterIndex = startClusterIndex; clusterIndex < clusters.length; clusterIndex++) {
            const cluster = clusters[clusterIndex],
              elementId = readEbmlElementId(bytes, cluster.offset),
              sizeInfo = readEbmlSize(bytes, cluster.offset + elementId.length),
              dataStart = cluster.offset + elementId.length + sizeInfo.length,
              elementEnd = sizeInfo.unknown ? limitEnd : Math.min(dataStart + sizeInfo.value, limitEnd);
            let childCursor = dataStart;
            for (; childCursor < elementEnd;) {
              const childId = readEbmlElementId(bytes, childCursor);
              if (!childId) break;
              const childSize = readEbmlSize(bytes, childCursor + childId.length);
              if (!childSize) break;
              const childDataStart = childCursor + childId.length + childSize.length,
                childEnd = childSize.unknown
                  ? elementEnd
                  : Math.min(childDataStart + childSize.value, elementEnd);
              if (163 === childId.id || 160 === childId.id) {
                if (skippedBlocks < skipBlockCount) skippedBlocks++;
                else {
                  if (!(keptBlocks < keepBlockCount)) return childCursor;
                  keptBlocks++;
                }
              }
              childCursor = childEnd;
            }
          }
          return null;
        })(bytes, clusters, 0, 0, targetFrameCount, segment.end) || segment.end,
      firstClusterOffset = clusters[0].offset,
      headBytes = bytes.slice(segment.dataStart, firstClusterOffset),
      keptBytes = bytes.slice(firstClusterOffset, cutOffset),
      keptLength = headBytes.length + keptBytes.length;
    !(function (bytes, targetId, newSize) {
      let cursor = 0;
      for (; cursor < bytes.length;) {
        const elementId = readEbmlElementId(bytes, cursor);
        if (!elementId) break;
        const sizeInfo = readEbmlSize(bytes, cursor + elementId.length);
        if (!sizeInfo) break;
        if (elementId.id === targetId)
          return void (
            sizeInfo.unknown || writeEbmlSize(bytes, cursor + elementId.length, newSize, sizeInfo.length)
          );
        cursor = sizeInfo.unknown
          ? bytes.length
          : cursor + elementId.length + sizeInfo.length + sizeInfo.value;
      }
    })(bytes, 408125543, keptLength);
    for (const cluster of clusters)
      if (cutOffset <= cluster.end) {
        backfillEbmlElementSize(bytes, cluster, cutOffset);
        break;
      }
    const prefixBytes = bytes.slice(0, segment.dataStart),
      outBuffer = new ArrayBuffer(prefixBytes.length + keptLength),
      outBytes = new Uint8Array(outBuffer);
    return (
      outBytes.set(prefixBytes, 0),
      outBytes.set(headBytes, prefixBytes.length),
      outBytes.set(keptBytes, prefixBytes.length + headBytes.length),
      new Blob([outBuffer], { type: "video/webm" })
    );
  } catch (err) {
    return webmBlob;
  }
}
