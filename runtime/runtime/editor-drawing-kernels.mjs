// Canvas drawing and composition used by both the editor and saved operations.

function fillRectPixels(ctx, x, y, width, height, color, mask, channelMask) {
  const rectX = Math.round(x),
    rectY = Math.round(y),
    rectWidth = Math.round(width),
    rectHeight = Math.round(height);
  if (rectWidth <= 0 || rectHeight <= 0) return;
  const effectiveMask = channelMask || { rgb: true, alpha: true };
  if (!effectiveMask.rgb && !effectiveMask.alpha) return;
  const canvas = ctx.canvas,
    canvasWidth = canvas.width,
    canvasHeight = canvas.height,
    left = Math.max(0, rectX),
    top = Math.max(0, rectY),
    right = Math.min(canvasWidth, rectX + rectWidth),
    bottom = Math.min(canvasHeight, rectY + rectHeight);
  if (left >= right || top >= bottom) return;
  const regionWidth = right - left,
    regionHeight = bottom - top,
    regionImage = ctx.getImageData(left, top, regionWidth, regionHeight),
    regionData = regionImage.data,
    fillR = color[0],
    fillG = color[1],
    fillB = color[2],
    fillA = color.length > 3 ? color[3] : 255,
    writeAllChannels = effectiveMask.rgb && effectiveMask.alpha;
  if (null == mask) {
    if (writeAllChannels) {
      for (let offset = 0, dataLength = regionData.length; offset < dataLength; offset += 4)
        ((regionData[offset] = fillR),
          (regionData[offset + 1] = fillG),
          (regionData[offset + 2] = fillB),
          (regionData[offset + 3] = fillA));
    } else {
      for (let offset = 0, dataLength = regionData.length; offset < dataLength; offset += 4)
        writePixelByChannelMask(regionData, offset, fillR, fillG, fillB, fillA, effectiveMask);
    }
  } else {
    if (writeAllChannels)
      for (let row = 0; row < regionHeight; row++) {
        const rowOffset = (top + row) * canvasWidth;
        for (let col = 0; col < regionWidth; col++) {
          if (255 !== mask[rowOffset + left + col]) continue;
          const pixelOffset = 4 * (row * regionWidth + col);
          ((regionData[pixelOffset] = fillR),
            (regionData[pixelOffset + 1] = fillG),
            (regionData[pixelOffset + 2] = fillB),
            (regionData[pixelOffset + 3] = fillA));
        }
      }
    else
      for (let row = 0; row < regionHeight; row++) {
        const rowOffset = (top + row) * canvasWidth;
        for (let col = 0; col < regionWidth; col++) {
          if (255 !== mask[rowOffset + left + col]) continue;
          writePixelByChannelMask(
            regionData,
            4 * (row * regionWidth + col),
            fillR,
            fillG,
            fillB,
            fillA,
            effectiveMask,
          );
        }
      }
  }
  ctx.putImageData(regionImage, left, top);
}
function fillEllipsePixels(ctx, centerX, centerY, radiusX, radiusY, color, mask, channelMask) {
  const absRadiusX = Math.abs(radiusX),
    absRadiusY = Math.abs(radiusY);
  if (absRadiusX < 1 || absRadiusY < 1) return;
  const effectiveMask = channelMask || { rgb: true, alpha: true };
  if (!effectiveMask.rgb && !effectiveMask.alpha) return;
  const canvas = ctx.canvas,
    canvasWidth = canvas.width,
    canvasHeight = canvas.height,
    left = Math.max(0, Math.floor(centerX - absRadiusX)),
    top = Math.max(0, Math.floor(centerY - absRadiusY)),
    right = Math.min(canvasWidth, Math.ceil(centerX + absRadiusX)),
    bottom = Math.min(canvasHeight, Math.ceil(centerY + absRadiusY));
  if (left >= right || top >= bottom) return;
  const regionWidth = right - left,
    regionHeight = bottom - top,
    regionImage = ctx.getImageData(left, top, regionWidth, regionHeight),
    regionData = regionImage.data,
    fillR = color[0],
    fillG = color[1],
    fillB = color[2],
    fillA = color.length > 3 ? color[3] : 255,
    radiusXSq = absRadiusX * absRadiusX,
    radiusYSq = absRadiusY * absRadiusY,
    writeAllChannels = effectiveMask.rgb && effectiveMask.alpha;
  for (let row = top; row < bottom; row++) {
    const dy = row - centerY,
      dyNormSq = (dy * dy) / radiusYSq;
    for (let col = left; col < right; col++) {
      const dx = col - centerX;
      if ((dx * dx) / radiusXSq + dyNormSq <= 1) {
        if (null != mask && 255 !== mask[row * canvasWidth + col]) continue;
        const pixelOffset = 4 * ((row - top) * regionWidth + (col - left));
        writeAllChannels
          ? ((regionData[pixelOffset] = fillR),
            (regionData[pixelOffset + 1] = fillG),
            (regionData[pixelOffset + 2] = fillB),
            (regionData[pixelOffset + 3] = fillA))
          : writePixelByChannelMask(regionData, pixelOffset, fillR, fillG, fillB, fillA, effectiveMask);
      }
    }
  }
  ctx.putImageData(regionImage, left, top);
}
function writePixelByChannelMask(data, offset, red, green, blue, alpha, channelMask) {
  if ((channelMask.rgb && channelMask.alpha) || 0 !== data[offset + 3]) {
    if (channelMask.rgb && channelMask.alpha)
      return (
        (data[offset] = red),
        (data[offset + 1] = green),
        (data[offset + 2] = blue),
        void (data[offset + 3] = alpha)
      );
    (channelMask.rgb && ((data[offset] = red), (data[offset + 1] = green), (data[offset + 2] = blue)),
      channelMask.alpha && (data[offset + 3] = alpha));
  }
}

// Stroke masks accumulate coverage before blending a complete stroke into the destination.

const willReadFrequentlyContextOptions = Object.freeze({ willReadFrequently: true });
function createOffscreenCanvas(width, height) {
  if ("undefined" == typeof document || "function" != typeof document.createElement) return null;
  const canvas = document.createElement("canvas"),
    numericWidth = Number(width),
    numericHeight = Number(height);
  ((canvas.width = Math.max(1, Number.isFinite(numericWidth) ? numericWidth : 1)),
    (canvas.height = Math.max(1, Number.isFinite(numericHeight) ? numericHeight : 1)));
  const ctx = canvas.getContext("2d", willReadFrequentlyContextOptions);
  return null == ctx ? null : { canvas, ctx };
}
function smoothstepClamped(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}
function createStrokeAccumState(width, height, brushRadius) {
  return {
    lastStampIdx: new Int32Array(width * height).fill(-1),
    currentPassMax: new Float32Array(width * height),
    accumBuffer: new Float32Array(width * height),
    stampCounter: 0,
    STAMP_GAP_THRESHOLD: 2,
    blurRadius: Math.max(1, Math.round(brushRadius / 3)),
    _strengthScratch: null,
  };
}
function accumulateStampStrength(accumState, index, strength) {
  const lastStampIdx = accumState.lastStampIdx[index];
  (lastStampIdx < 0 || accumState.stampCounter - lastStampIdx > accumState.STAMP_GAP_THRESHOLD
    ? ((accumState.accumBuffer[index] += accumState.currentPassMax[index]),
      (accumState.currentPassMax[index] = strength))
    : accumState.currentPassMax[index] < strength && (accumState.currentPassMax[index] = strength),
    (accumState.lastStampIdx[index] = accumState.stampCounter));
  const accumulated = accumState.accumBuffer[index] + accumState.currentPassMax[index];
  return Math.min(255, Math.round(255 * accumulated));
}
function sampleStrengthField(accumState, x, y, w, h, canvasWidth, canvasHeight) {
  if (null == accumState) return null;
  if (!(w > 0 && h > 0 && canvasWidth > 0 && canvasHeight > 0)) return null;
  const blurRadius = Math.max(0, Math.round(accumState.blurRadius || 0)),
    accumBuffer = accumState.accumBuffer,
    currentPassMax = accumState.currentPassMax,
    startX = Math.max(0, x - blurRadius),
    startY = Math.max(0, y - blurRadius),
    regionWidth = Math.min(canvasWidth, x + w + blurRadius) - startX,
    regionHeight = Math.min(canvasHeight, y + h + blurRadius) - startY;
  if (regionWidth <= 0 || regionHeight <= 0) return null;
  const strengthScratch = (function (state, fieldWidth, fieldHeight, outLength) {
      let scratch = state._strengthScratch;
      null == scratch &&
        ((scratch = {
          field: null,
          tmp: null,
          preNum: null,
          preDen: null,
          out: null,
          fieldCap: 0,
          outCap: 0,
        }),
        (state._strengthScratch = scratch));
      const fieldSize = fieldWidth * fieldHeight;
      scratch.fieldCap < fieldSize &&
        ((scratch.field = new Float32Array(2 * fieldSize)),
        (scratch.tmp = new Float32Array(2 * fieldSize)),
        (scratch.fieldCap = fieldSize));
      const prefixSize = Math.max(fieldWidth, fieldHeight) + 1;
      return (
        (null == scratch.preNum || scratch.preNum.length < prefixSize) &&
          ((scratch.preNum = new Float32Array(prefixSize)), (scratch.preDen = new Float32Array(prefixSize))),
        scratch.outCap < outLength &&
          ((scratch.out = new Float32Array(outLength)), (scratch.outCap = outLength)),
        scratch
      );
    })(accumState, regionWidth, regionHeight, w * h),
    { field, tmp, preNum, preDen } = strengthScratch;
  (!(function (
    accumBuf,
    passMax,
    srcWidth,
    srcX,
    srcY,
    fieldWidth,
    fieldHeight,
    radius,
    outField,
    prefixNum,
    prefixDen,
  ) {
    const normFactor = 1 / (2 * radius + 1);
    for (let row = 0; row < fieldHeight; row++) {
      const srcRowBase = (srcY + row) * srcWidth + srcX,
        outRowBase = row * fieldWidth * 2;
      ((prefixNum[0] = 0), (prefixDen[0] = 0));
      for (let col = 0; col < fieldWidth; col++) {
        const value = accumBuf[srcRowBase + col] + passMax[srcRowBase + col];
        value > 0
          ? ((prefixNum[col + 1] = prefixNum[col] + value), (prefixDen[col + 1] = prefixDen[col] + 1))
          : ((prefixNum[col + 1] = prefixNum[col]), (prefixDen[col + 1] = prefixDen[col]));
      }
      for (let col = 0; col < fieldWidth; col++) {
        const outOffset = outRowBase + 2 * col;
        if (col >= radius && col < fieldWidth - radius)
          ((outField[outOffset] = (prefixNum[col + radius + 1] - prefixNum[col - radius]) * normFactor),
            (outField[outOffset + 1] = (prefixDen[col + radius + 1] - prefixDen[col - radius]) * normFactor));
        else {
          const winStart = Math.max(0, col - radius),
            winEnd = Math.min(fieldWidth - 1, col + radius),
            normFactor = 1 / (winEnd - winStart + 1);
          ((outField[outOffset] = (prefixNum[winEnd + 1] - prefixNum[winStart]) * normFactor),
            (outField[outOffset + 1] = (prefixDen[winEnd + 1] - prefixDen[winStart]) * normFactor));
        }
      }
    }
  })(
    accumBuffer,
    currentPassMax,
    canvasWidth,
    startX,
    startY,
    regionWidth,
    regionHeight,
    blurRadius,
    tmp,
    preNum,
    preDen,
  ),
    (function (srcField, dstField, fieldWidth, fieldHeight, radius, prefixNum, prefixDen) {
      const normFactor = 1 / (2 * radius + 1);
      for (let col = 0; col < fieldWidth; col++) {
        const colOffset = 2 * col;
        ((prefixNum[0] = 0), (prefixDen[0] = 0));
        for (let row = 0; row < fieldHeight; row++) {
          const srcOffset = row * fieldWidth * 2 + colOffset;
          ((prefixNum[row + 1] = prefixNum[row] + srcField[srcOffset]),
            (prefixDen[row + 1] = prefixDen[row] + srcField[srcOffset + 1]));
        }
        for (let row = 0; row < fieldHeight; row++) {
          const srcOffset = row * fieldWidth * 2 + colOffset;
          if (row >= radius && row < fieldHeight - radius)
            ((dstField[srcOffset] = (prefixNum[row + radius + 1] - prefixNum[row - radius]) * normFactor),
              (dstField[srcOffset + 1] =
                (prefixDen[row + radius + 1] - prefixDen[row - radius]) * normFactor));
          else {
            const winStart = Math.max(0, row - radius),
              winEnd = Math.min(fieldHeight - 1, row + radius),
              normFactor = 1 / (winEnd - winStart + 1);
            ((dstField[srcOffset] = (prefixNum[winEnd + 1] - prefixNum[winStart]) * normFactor),
              (dstField[srcOffset + 1] = (prefixDen[winEnd + 1] - prefixDen[winStart]) * normFactor));
          }
        }
      }
    })(tmp, field, regionWidth, regionHeight, blurRadius, preNum, preDen));
  const offsetX = x - startX,
    offsetY = y - startY,
    out = strengthScratch.out;
  for (let row = 0; row < h; row++) {
    const regionIndex = (row + offsetY) * regionWidth + offsetX,
      outRowOffset = row * w,
      canvasRowBase = (y + row) * canvasWidth + x;
    for (let col = 0; col < w; col++) {
      const fieldOffset = 2 * (regionIndex + col),
        den = field[fieldOffset + 1];
      if (den >= 0.999999) {
        out[outRowOffset + col] = field[fieldOffset];
        continue;
      }
      const canvasIndex = canvasRowBase + col;
      accumBuffer[canvasIndex] + currentPassMax[canvasIndex] <= 0
        ? (out[outRowOffset + col] = 0)
        : (out[outRowOffset + col] = den > 0.000001 ? field[fieldOffset] / den : 0);
    }
  }
  return out;
}
function stampBrushIntoBuffer(ctx, x, y, brushRadius, color, canvasWidth, canvasHeight, mask, options) {
  const radius = Math.round(brushRadius);
  if (radius < 1) return;
  const accumState = null != options && null != options.accumState ? options.accumState : null;
  null != accumState && accumState.stampCounter++;
  const left = Math.max(0, Math.floor(x - radius)),
    top = Math.max(0, Math.floor(y - radius)),
    right = Math.min(canvasWidth, Math.ceil(x + radius)),
    bottom = Math.min(canvasHeight, Math.ceil(y + radius));
  if (left >= right || top >= bottom) return;
  const regionWidth = right - left,
    regionHeight = bottom - top,
    regionImage = ctx.getImageData(left, top, regionWidth, regionHeight),
    regionData = regionImage.data,
    fillR = color[0],
    fillG = color[1],
    fillB = color[2],
    fillA = color.length > 3 ? color[3] : 255,
    hardness = null != options && null != options.hardness ? options.hardness : 1,
    blendMode = null != options && null != options.blendMode ? options.blendMode : "replace",
    channelMask = null != options && null != options.channelMask ? options.channelMask : null,
    radiusSq = radius * radius;
  if (hardness >= 1) {
    const isAdditive = "add" === blendMode || "subtract" === blendMode,
      useAccum = null != accumState && isAdditive,
      stampAlpha = isAdditive ? 255 : fillA;
    if (null == channelMask || (channelMask.rgb && channelMask.alpha))
      for (let row = top; row < bottom; row++) {
        const dy = row - y,
          dySq = dy * dy;
        for (let col = left; col < right; col++)
          if ((col - x) * (col - x) + dySq <= radiusSq) {
            if (null != mask && 255 !== mask[row * canvasWidth + col]) continue;
            const pixelOffset = 4 * ((row - top) * regionWidth + (col - left)),
              accumAlpha = useAccum
                ? accumulateStampStrength(accumState, row * canvasWidth + col, 1)
                : stampAlpha;
            ((regionData[pixelOffset] = fillR),
              (regionData[pixelOffset + 1] = fillG),
              (regionData[pixelOffset + 2] = fillB),
              (regionData[pixelOffset + 3] = accumAlpha));
          }
      }
    else
      for (let row = top; row < bottom; row++) {
        const dy = row - y,
          dySq = dy * dy;
        for (let col = left; col < right; col++)
          if ((col - x) * (col - x) + dySq <= radiusSq) {
            if (null != mask && 255 !== mask[row * canvasWidth + col]) continue;
            writePixelByChannelMask(
              regionData,
              4 * ((row - top) * regionWidth + (col - left)),
              fillR,
              fillG,
              fillB,
              useAccum ? accumulateStampStrength(accumState, row * canvasWidth + col, 1) : stampAlpha,
              channelMask,
            );
          }
      }
  } else {
    const softness = 1 - hardness,
      isOverlay = "overlay" === blendMode,
      isAdditive = "add" === blendMode || "subtract" === blendMode,
      useAccum = null != accumState && isAdditive;
    for (let row = top; row < bottom; row++) {
      const dy = row - y,
        dySq = dy * dy;
      for (let col = left; col < right; col++) {
        const dx = col - x,
          distSq = dx * dx + dySq;
        if (distSq > radiusSq) continue;
        if (null != mask && 255 !== mask[row * canvasWidth + col]) continue;
        const pixelOffset = 4 * ((row - top) * regionWidth + (col - left)),
          distRatio = Math.sqrt(distSq) / radius;
        let falloff;
        if (distRatio <= hardness) falloff = 1;
        else falloff = 1 - smoothstepClamped(0, 1, (distRatio - hardness) / softness);
        if (useAccum) {
          const accumAlpha = accumulateStampStrength(accumState, row * canvasWidth + col, falloff);
          accumAlpha > 0 &&
            ((regionData[pixelOffset] = fillR),
            (regionData[pixelOffset + 1] = fillG),
            (regionData[pixelOffset + 2] = fillB),
            (regionData[pixelOffset + 3] = accumAlpha));
        } else {
          const softAlpha = isOverlay ? Math.round(fillA * falloff) : Math.round(255 * falloff);
          if (softAlpha <= 0) continue;
          softAlpha > regionData[pixelOffset + 3] &&
            ((regionData[pixelOffset] = fillR),
            (regionData[pixelOffset + 1] = fillG),
            (regionData[pixelOffset + 2] = fillB),
            (regionData[pixelOffset + 3] = softAlpha));
        }
      }
    }
  }
  ctx.putImageData(regionImage, left, top);
}
function stampEraserIntoBuffer(ctx, x, y, brushRadius, snapshot, canvasWidth, canvasHeight, mask, options) {
  const radius = Math.round(brushRadius);
  if (radius < 1 || null == snapshot) return;
  const left = Math.max(0, Math.floor(x - radius)),
    top = Math.max(0, Math.floor(y - radius)),
    right = Math.min(canvasWidth, Math.ceil(x + radius)),
    bottom = Math.min(canvasHeight, Math.ceil(y + radius));
  if (left >= right || top >= bottom) return;
  const regionWidth = right - left,
    regionHeight = bottom - top,
    regionImage = ctx.getImageData(left, top, regionWidth, regionHeight),
    regionData = regionImage.data,
    snapshotData = snapshot.data,
    snapshotWidth = snapshot.width,
    hardness = null != options && null != options.hardness ? options.hardness : 1,
    radiusSq = radius * radius;
  if (hardness >= 1)
    for (let row = top; row < bottom; row++) {
      const dy = row - y,
        dySq = dy * dy;
      for (let col = left; col < right; col++) {
        const dx = col - x;
        if (dx * dx + dySq <= radiusSq) {
          if (null != mask && 255 !== mask[row * canvasWidth + col]) continue;
          const pixelOffset = 4 * ((row - top) * regionWidth + (col - left)),
            snapshotOffset = 4 * (row * snapshotWidth + col);
          ((regionData[pixelOffset] = snapshotData[snapshotOffset]),
            (regionData[pixelOffset + 1] = snapshotData[snapshotOffset + 1]),
            (regionData[pixelOffset + 2] = snapshotData[snapshotOffset + 2]),
            (regionData[pixelOffset + 3] = snapshotData[snapshotOffset + 3]));
        }
      }
    }
  else {
    const softness = 1 - hardness;
    for (let row = top; row < bottom; row++) {
      const dy = row - y,
        dySq = dy * dy;
      for (let col = left; col < right; col++) {
        const dx = col - x,
          distSq = dx * dx + dySq;
        if (distSq > radiusSq) continue;
        if (null != mask && 255 !== mask[row * canvasWidth + col]) continue;
        const pixelOffset = 4 * ((row - top) * regionWidth + (col - left)),
          distRatio = Math.sqrt(distSq) / radius;
        let falloff;
        if (distRatio <= hardness) falloff = 1;
        else falloff = 1 - smoothstepClamped(0, 1, (distRatio - hardness) / softness);
        const stampAlpha = Math.round(255 * falloff);
        if (!(stampAlpha <= 0) && stampAlpha > regionData[pixelOffset + 3]) {
          const snapshotOffset = 4 * (row * snapshotWidth + col);
          ((regionData[pixelOffset] = snapshotData[snapshotOffset]),
            (regionData[pixelOffset + 1] = snapshotData[snapshotOffset + 1]),
            (regionData[pixelOffset + 2] = snapshotData[snapshotOffset + 2]),
            (regionData[pixelOffset + 3] = stampAlpha));
        }
      }
    }
  }
  ctx.putImageData(regionImage, left, top);
}
function applySignedColorDelta(
  targetCtx,
  sourceCtx,
  x,
  y,
  regionWidth,
  regionHeight,
  color,
  channelMask,
  accumState,
  canvasWidth,
  canvasHeight,
  mask,
  sign,
) {
  if (regionWidth <= 0 || regionHeight <= 0) return;
  const effectiveMask = channelMask || { rgb: true, alpha: true };
  if (!effectiveMask.rgb && !effectiveMask.alpha) return;
  const writeAllChannels = effectiveMask.rgb && effectiveMask.alpha,
    regionImage = targetCtx.getImageData(x, y, regionWidth, regionHeight),
    regionData = regionImage.data,
    colorA = color.length > 3 ? color[3] : 255,
    colorR = color[0],
    colorG = color[1],
    colorB = color[2],
    clampLimit = sign > 0 ? 255 : 0,
    clampFn = sign > 0 ? Math.min : Math.max,
    strengthField =
      null != accumState && null != canvasWidth && null != canvasHeight
        ? sampleStrengthField(accumState, x, y, regionWidth, regionHeight, canvasWidth, canvasHeight)
        : null;
  if (null != strengthField) {
    const hasMask = null != mask;
    if (writeAllChannels)
      for (let row = 0; row < regionHeight; row++) {
        const rowOffset = row * regionWidth,
          maskRowBase = (y + row) * canvasWidth + x;
        for (let col = 0; col < regionWidth; col++) {
          if (hasMask && 255 !== mask[maskRowBase + col]) continue;
          const strength = strengthField[rowOffset + col];
          if (strength > 0) {
            const pixelOffset = 4 * (rowOffset + col);
            ((regionData[pixelOffset] = clampFn(
              clampLimit,
              Math.round(regionData[pixelOffset] + sign * colorR * strength),
            )),
              (regionData[pixelOffset + 1] = clampFn(
                clampLimit,
                Math.round(regionData[pixelOffset + 1] + sign * colorG * strength),
              )),
              (regionData[pixelOffset + 2] = clampFn(
                clampLimit,
                Math.round(regionData[pixelOffset + 2] + sign * colorB * strength),
              )),
              (regionData[pixelOffset + 3] = clampFn(
                clampLimit,
                Math.round(regionData[pixelOffset + 3] + sign * colorA * strength),
              )));
          }
        }
      }
    else {
      if (effectiveMask.rgb && !effectiveMask.alpha)
        for (let row = 0; row < regionHeight; row++) {
          const rowOffset = row * regionWidth,
            maskRowBase = (y + row) * canvasWidth + x;
          for (let col = 0; col < regionWidth; col++) {
            if (hasMask && 255 !== mask[maskRowBase + col]) continue;
            const strength = strengthField[rowOffset + col];
            if (strength > 0) {
              const pixelOffset = 4 * (rowOffset + col);
              if (0 === regionData[pixelOffset + 3]) continue;
              ((regionData[pixelOffset] = clampFn(
                clampLimit,
                Math.round(regionData[pixelOffset] + sign * colorR * strength),
              )),
                (regionData[pixelOffset + 1] = clampFn(
                  clampLimit,
                  Math.round(regionData[pixelOffset + 1] + sign * colorG * strength),
                )),
                (regionData[pixelOffset + 2] = clampFn(
                  clampLimit,
                  Math.round(regionData[pixelOffset + 2] + sign * colorB * strength),
                )));
            }
          }
        }
      else
        for (let row = 0; row < regionHeight; row++) {
          const rowOffset = row * regionWidth,
            maskRowBase = (y + row) * canvasWidth + x;
          for (let col = 0; col < regionWidth; col++) {
            if (hasMask && 255 !== mask[maskRowBase + col]) continue;
            const strength = strengthField[rowOffset + col];
            if (strength > 0) {
              const pixelOffset = 4 * (rowOffset + col);
              if (0 === regionData[pixelOffset + 3]) continue;
              regionData[pixelOffset + 3] = clampFn(
                clampLimit,
                Math.round(regionData[pixelOffset + 3] + sign * colorA * strength),
              );
            }
          }
        }
    }
  } else {
    const sourceData = sourceCtx.getImageData(x, y, regionWidth, regionHeight).data,
      unitScale = 1 / 255;
    if (writeAllChannels)
      for (let alphaOffset = 3; alphaOffset < regionData.length; alphaOffset += 4) {
        const sourceAlpha = sourceData[alphaOffset];
        if (sourceAlpha <= 0) continue;
        const alphaRatio = sourceAlpha * unitScale;
        ((regionData[alphaOffset - 3] = clampFn(
          clampLimit,
          Math.round(regionData[alphaOffset - 3] + sign * colorR * alphaRatio),
        )),
          (regionData[alphaOffset - 2] = clampFn(
            clampLimit,
            Math.round(regionData[alphaOffset - 2] + sign * colorG * alphaRatio),
          )),
          (regionData[alphaOffset - 1] = clampFn(
            clampLimit,
            Math.round(regionData[alphaOffset - 1] + sign * colorB * alphaRatio),
          )),
          (regionData[alphaOffset] = clampFn(
            clampLimit,
            Math.round(regionData[alphaOffset] + sign * colorA * alphaRatio),
          )));
      }
    else {
      if (effectiveMask.rgb && !effectiveMask.alpha)
        for (let alphaOffset = 3; alphaOffset < regionData.length; alphaOffset += 4) {
          const sourceAlpha = sourceData[alphaOffset];
          if (sourceAlpha <= 0) continue;
          if (0 === regionData[alphaOffset]) continue;
          const alphaRatio = sourceAlpha * unitScale;
          ((regionData[alphaOffset - 3] = clampFn(
            clampLimit,
            Math.round(regionData[alphaOffset - 3] + sign * colorR * alphaRatio),
          )),
            (regionData[alphaOffset - 2] = clampFn(
              clampLimit,
              Math.round(regionData[alphaOffset - 2] + sign * colorG * alphaRatio),
            )),
            (regionData[alphaOffset - 1] = clampFn(
              clampLimit,
              Math.round(regionData[alphaOffset - 1] + sign * colorB * alphaRatio),
            )));
        }
      else
        for (let alphaOffset = 3; alphaOffset < regionData.length; alphaOffset += 4) {
          const sourceAlpha = sourceData[alphaOffset];
          if (sourceAlpha <= 0) continue;
          if (0 === regionData[alphaOffset]) continue;
          const alphaRatio = sourceAlpha * unitScale;
          regionData[alphaOffset] = clampFn(
            clampLimit,
            Math.round(regionData[alphaOffset] + sign * colorA * alphaRatio),
          );
        }
    }
  }
  targetCtx.putImageData(regionImage, x, y);
}
function addShapeColor(
  targetCtx,
  sourceCtx,
  x,
  y,
  regionWidth,
  regionHeight,
  color,
  channelMask,
  accumState,
  canvasWidth,
  canvasHeight,
  mask,
) {
  applySignedColorDelta(
    targetCtx,
    sourceCtx,
    x,
    y,
    regionWidth,
    regionHeight,
    color,
    channelMask,
    accumState,
    canvasWidth,
    canvasHeight,
    mask,
    1,
  );
}
function subtractShapeColor(
  targetCtx,
  sourceCtx,
  x,
  y,
  regionWidth,
  regionHeight,
  color,
  channelMask,
  accumState,
  canvasWidth,
  canvasHeight,
  mask,
) {
  applySignedColorDelta(
    targetCtx,
    sourceCtx,
    x,
    y,
    regionWidth,
    regionHeight,
    color,
    channelMask,
    accumState,
    canvasWidth,
    canvasHeight,
    mask,
    -1,
  );
}
function drawShapeFill(
  targetCtx,
  shapeType,
  shape,
  blendMode,
  color,
  mask,
  channelMask,
  canvasWidth,
  canvasHeight,
  reuseOverlayCanvas,
  onOverlayReady,
) {
  if ("replace" === blendMode)
    return (
      "rect" === shapeType
        ? fillRectPixels(targetCtx, shape.x, shape.y, shape.w, shape.h, color, mask, channelMask)
        : fillEllipsePixels(targetCtx, shape.cx, shape.cy, shape.rx, shape.ry, color, mask, channelMask),
      null
    );
  let overlayCanvas = reuseOverlayCanvas,
    overlayCtx = null;
  if (null == overlayCanvas) {
    const offscreen = createOffscreenCanvas(canvasWidth, canvasHeight);
    if (null == offscreen)
      throw new Error(
        "[paint-composite] compositeShapeFill: cannot create stroke buffer (no DOM / no 2d context)",
      );
    ((overlayCanvas = offscreen.canvas), (overlayCtx = offscreen.ctx));
  } else {
    if (((overlayCtx = overlayCanvas.getContext("2d")), null == overlayCtx))
      throw new Error("[paint-composite] compositeShapeFill: reuseOverlayCanvas has no 2d context");
  }
  ("function" == typeof onOverlayReady && onOverlayReady(overlayCanvas, overlayCtx),
    overlayCtx.clearRect(0, 0, canvasWidth, canvasHeight));
  const fullChannelMask = { rgb: true, alpha: true };
  if ("overlay" === blendMode)
    ("rect" === shapeType
      ? fillRectPixels(overlayCtx, shape.x, shape.y, shape.w, shape.h, color, mask, fullChannelMask)
      : fillEllipsePixels(overlayCtx, shape.cx, shape.cy, shape.rx, shape.ry, color, mask, fullChannelMask),
      targetCtx.drawImage(overlayCanvas, 0, 0));
  else {
    const opaqueColor = [color[0], color[1], color[2], 255];
    "rect" === shapeType
      ? fillRectPixels(overlayCtx, shape.x, shape.y, shape.w, shape.h, opaqueColor, mask, fullChannelMask)
      : fillEllipsePixels(
          overlayCtx,
          shape.cx,
          shape.cy,
          shape.rx,
          shape.ry,
          opaqueColor,
          mask,
          fullChannelMask,
        );
    const shapeBox =
        "rect" === shapeType
          ? { x: shape.x, y: shape.y, w: shape.w, h: shape.h }
          : {
              x: shape.cx - Math.abs(shape.rx),
              y: shape.cy - Math.abs(shape.ry),
              w: 2 * Math.abs(shape.rx),
              h: 2 * Math.abs(shape.ry),
            },
      left = Math.max(0, Math.floor(shapeBox.x)),
      top = Math.max(0, Math.floor(shapeBox.y)),
      regionWidth = Math.min(canvasWidth, Math.ceil(shapeBox.x + shapeBox.w)) - left,
      regionHeight = Math.min(canvasHeight, Math.ceil(shapeBox.y + shapeBox.h)) - top;
    "add" === blendMode
      ? addShapeColor(
          targetCtx,
          overlayCtx,
          left,
          top,
          regionWidth,
          regionHeight,
          color,
          channelMask,
          null,
          canvasWidth,
          canvasHeight,
          mask,
        )
      : subtractShapeColor(
          targetCtx,
          overlayCtx,
          left,
          top,
          regionWidth,
          regionHeight,
          color,
          channelMask,
          null,
          canvasWidth,
          canvasHeight,
          mask,
        );
  }
  return overlayCanvas;
}
function pointsBoundingBox(points, padding, canvasWidth, canvasHeight) {
  if (!Array.isArray(points) || 0 === points.length) return { x: 0, y: 0, w: 0, h: 0 };
  if (!(padding >= 0)) return { x: 0, y: 0, w: 0, h: 0 };
  let minX = 1 / 0,
    minY = 1 / 0,
    maxX = -1 / 0,
    maxY = -1 / 0;
  for (let index = 0; index < points.length; index++) {
    const point = points[index];
    null != point &&
      (point.x - padding < minX && (minX = point.x - padding),
      point.y - padding < minY && (minY = point.y - padding),
      point.x + padding > maxX && (maxX = point.x + padding),
      point.y + padding > maxY && (maxY = point.y + padding));
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return { x: 0, y: 0, w: 0, h: 0 };
  const boxX = Math.max(0, Math.floor(minX)),
    boxY = Math.max(0, Math.floor(minY)),
    boxRight = Math.min(canvasWidth, Math.ceil(maxX)),
    boxBottom = Math.min(canvasHeight, Math.ceil(maxY));
  return { x: boxX, y: boxY, w: Math.max(0, boxRight - boxX), h: Math.max(0, boxBottom - boxY) };
}
function mapPointsToXY(points, getX, getY) {
  const mappedPoints = new Array(points.length);
  for (let index = 0; index < points.length; index++)
    mappedPoints[index] = { x: getX(points[index]), y: getY(points[index]) };
  return mappedPoints;
}
function compositeBrushStroke(options) {
  if (null == options) return false;
  const { targetCtx, strokeCanvas, strokeCtx, points, radius, fillColor, blendMode } = options;
  if (null == targetCtx || null == strokeCtx) return false;
  const resolvedBlendMode = null != blendMode ? blendMode : "replace";
  if ("overlay" === resolvedBlendMode)
    return null != strokeCanvas && (targetCtx.drawImage(strokeCanvas, 0, 0), true);
  const channelMask = null != options.channelMask ? options.channelMask : { rgb: true, alpha: true };
  if (!channelMask.rgb && !channelMask.alpha) return false;
  const strokeBox = pointsBoundingBox(points, radius, options.canvasWidth, options.canvasHeight);
  if (strokeBox.w <= 0 || strokeBox.h <= 0) return false;
  const accumState = null != options.accumState ? options.accumState : null,
    mask = null != options.mask ? options.mask : null;
  return (
    "add" === resolvedBlendMode
      ? addShapeColor(
          targetCtx,
          strokeCtx,
          strokeBox.x,
          strokeBox.y,
          strokeBox.w,
          strokeBox.h,
          fillColor,
          channelMask,
          accumState,
          options.canvasWidth,
          options.canvasHeight,
          mask,
        )
      : "subtract" === resolvedBlendMode
        ? subtractShapeColor(
            targetCtx,
            strokeCtx,
            strokeBox.x,
            strokeBox.y,
            strokeBox.w,
            strokeBox.h,
            fillColor,
            channelMask,
            accumState,
            options.canvasWidth,
            options.canvasHeight,
            mask,
          )
        : (function (dstCtx, srcCtx, x, y, regionWidth, regionHeight, color, channelMask) {
            if (regionWidth <= 0 || regionHeight <= 0) return;
            const effectiveMask = channelMask || { rgb: true, alpha: true };
            if (!effectiveMask.rgb && !effectiveMask.alpha) return;
            const writeAllChannels = effectiveMask.rgb && effectiveMask.alpha,
              targetImage = dstCtx.getImageData(x, y, regionWidth, regionHeight),
              strokeImage = srcCtx.getImageData(x, y, regionWidth, regionHeight),
              targetData = targetImage.data,
              strokeData = strokeImage.data,
              colorA = color.length > 3 ? color[3] : 255,
              unitScale = 1 / 255,
              srcR = color[0] * colorA * unitScale,
              srcG = color[1] * colorA * unitScale,
              srcB = color[2] * colorA * unitScale;
            if (writeAllChannels)
              for (let alphaOffset = 3; alphaOffset < targetData.length; alphaOffset += 4) {
                const strokeAlpha = strokeData[alphaOffset];
                if (strokeAlpha <= 0) continue;
                const strokeAlphaRatio = strokeAlpha * unitScale,
                  invStrokeAlpha = 1 - strokeAlphaRatio,
                  targetAlpha = targetData[alphaOffset],
                  outAlpha = Math.round(targetAlpha * invStrokeAlpha + colorA * strokeAlphaRatio);
                if (outAlpha > 0) {
                  const targetPremulR = targetData[alphaOffset - 3] * targetAlpha * unitScale,
                    targetPremulG = targetData[alphaOffset - 2] * targetAlpha * unitScale,
                    targetPremulB = targetData[alphaOffset - 1] * targetAlpha * unitScale;
                  ((targetData[alphaOffset - 3] = Math.round(
                    (255 * (targetPremulR * invStrokeAlpha + srcR * strokeAlphaRatio)) / outAlpha,
                  )),
                    (targetData[alphaOffset - 2] = Math.round(
                      (255 * (targetPremulG * invStrokeAlpha + srcG * strokeAlphaRatio)) / outAlpha,
                    )),
                    (targetData[alphaOffset - 1] = Math.round(
                      (255 * (targetPremulB * invStrokeAlpha + srcB * strokeAlphaRatio)) / outAlpha,
                    )));
                }
                targetData[alphaOffset] = outAlpha;
              }
            else {
              if (effectiveMask.rgb && !effectiveMask.alpha)
                for (let alphaOffset = 3; alphaOffset < targetData.length; alphaOffset += 4) {
                  const strokeAlpha = strokeData[alphaOffset];
                  if (strokeAlpha <= 0) continue;
                  const strokeAlphaRatio = strokeAlpha * unitScale,
                    invStrokeAlpha = 1 - strokeAlphaRatio,
                    targetAlpha = targetData[alphaOffset];
                  if (targetAlpha <= 0) continue;
                  const targetPremulR = targetData[alphaOffset - 3] * targetAlpha * unitScale,
                    targetPremulG = targetData[alphaOffset - 2] * targetAlpha * unitScale,
                    targetPremulB = targetData[alphaOffset - 1] * targetAlpha * unitScale;
                  ((targetData[alphaOffset - 3] = Math.round(
                    (255 * (targetPremulR * invStrokeAlpha + srcR * strokeAlphaRatio)) / targetAlpha,
                  )),
                    (targetData[alphaOffset - 2] = Math.round(
                      (255 * (targetPremulG * invStrokeAlpha + srcG * strokeAlphaRatio)) / targetAlpha,
                    )),
                    (targetData[alphaOffset - 1] = Math.round(
                      (255 * (targetPremulB * invStrokeAlpha + srcB * strokeAlphaRatio)) / targetAlpha,
                    )));
                }
              else
                for (let alphaOffset = 3; alphaOffset < targetData.length; alphaOffset += 4) {
                  const strokeAlpha = strokeData[alphaOffset];
                  if (strokeAlpha <= 0) continue;
                  const strokeAlphaRatio = strokeAlpha * unitScale,
                    invStrokeAlpha = 1 - strokeAlphaRatio,
                    targetAlpha = targetData[alphaOffset];
                  0 !== targetAlpha &&
                    (targetData[alphaOffset] = Math.round(
                      targetAlpha * invStrokeAlpha + colorA * strokeAlphaRatio,
                    ));
                }
            }
            dstCtx.putImageData(targetImage, x, y);
          })(
            targetCtx,
            strokeCtx,
            strokeBox.x,
            strokeBox.y,
            strokeBox.w,
            strokeBox.h,
            fillColor,
            channelMask,
          ),
    true
  );
}
function compositeEraserStroke(options) {
  if (null == options) return false;
  const { targetCtx, strokeCtx, points, radius, snapshot } = options;
  if (null == targetCtx || null == strokeCtx || null == snapshot) return false;
  const strokeBox = pointsBoundingBox(points, radius, options.canvasWidth, options.canvasHeight);
  return (
    !(strokeBox.w <= 0 || strokeBox.h <= 0) &&
    ((function (dstCtx, srcCtx, x, y, regionWidth, regionHeight, snapshot, channelMask) {
      if (regionWidth <= 0 || regionHeight <= 0 || null == snapshot) return;
      const effectiveMask = channelMask || { rgb: true, alpha: true };
      if (!effectiveMask.rgb && !effectiveMask.alpha) return;
      const writeAllChannels = effectiveMask.rgb && effectiveMask.alpha,
        targetImage = dstCtx.getImageData(x, y, regionWidth, regionHeight),
        strokeImage = srcCtx.getImageData(x, y, regionWidth, regionHeight),
        targetData = targetImage.data,
        strokeData = strokeImage.data,
        snapshotData = snapshot.data,
        snapshotWidth = snapshot.width,
        unitScale = 1 / 255;
      if (writeAllChannels)
        for (let row = 0; row < regionHeight; row++) {
          const snapshotRowBase = (y + row) * snapshotWidth;
          for (let col = 0; col < regionWidth; col++) {
            const pixelOffset = 4 * (row * regionWidth + col),
              strokeAlpha = strokeData[pixelOffset + 3];
            if (strokeAlpha <= 0) continue;
            const strokeAlphaRatio = strokeAlpha * unitScale,
              invStrokeAlpha = 1 - strokeAlphaRatio,
              strokeR = strokeData[pixelOffset],
              strokeG = strokeData[pixelOffset + 1],
              strokeB = strokeData[pixelOffset + 2],
              snapshotAlpha = snapshotData[4 * (snapshotRowBase + (x + col)) + 3],
              targetAlpha = targetData[pixelOffset + 3],
              outAlpha = Math.round(targetAlpha * invStrokeAlpha + snapshotAlpha * strokeAlphaRatio);
            if (outAlpha > 0) {
              const strokePremulR = strokeR * snapshotAlpha * unitScale,
                strokePremulG = strokeG * snapshotAlpha * unitScale,
                strokePremulB = strokeB * snapshotAlpha * unitScale,
                targetPremulR = targetData[pixelOffset] * targetAlpha * unitScale,
                targetPremulG = targetData[pixelOffset + 1] * targetAlpha * unitScale,
                targetPremulB = targetData[pixelOffset + 2] * targetAlpha * unitScale;
              ((targetData[pixelOffset] = Math.round(
                (255 * (targetPremulR * invStrokeAlpha + strokePremulR * strokeAlphaRatio)) / outAlpha,
              )),
                (targetData[pixelOffset + 1] = Math.round(
                  (255 * (targetPremulG * invStrokeAlpha + strokePremulG * strokeAlphaRatio)) / outAlpha,
                )),
                (targetData[pixelOffset + 2] = Math.round(
                  (255 * (targetPremulB * invStrokeAlpha + strokePremulB * strokeAlphaRatio)) / outAlpha,
                )));
            } else
              ((targetData[pixelOffset] = 0),
                (targetData[pixelOffset + 1] = 0),
                (targetData[pixelOffset + 2] = 0));
            targetData[pixelOffset + 3] = outAlpha;
          }
        }
      else {
        if (effectiveMask.rgb && !effectiveMask.alpha)
          for (let row = 0; row < regionHeight; row++) {
            const snapshotRowBase = (y + row) * snapshotWidth;
            for (let col = 0; col < regionWidth; col++) {
              const pixelOffset = 4 * (row * regionWidth + col),
                strokeAlpha = strokeData[pixelOffset + 3];
              if (strokeAlpha <= 0) continue;
              const strokeAlphaRatio = strokeAlpha * unitScale,
                invStrokeAlpha = 1 - strokeAlphaRatio,
                strokeR = strokeData[pixelOffset],
                strokeG = strokeData[pixelOffset + 1],
                strokeB = strokeData[pixelOffset + 2],
                snapshotAlpha = snapshotData[4 * (snapshotRowBase + (x + col)) + 3],
                targetAlpha = targetData[pixelOffset + 3];
              if (targetAlpha <= 0) continue;
              const strokePremulR = strokeR * snapshotAlpha * unitScale,
                strokePremulG = strokeG * snapshotAlpha * unitScale,
                strokePremulB = strokeB * snapshotAlpha * unitScale,
                targetPremulR = targetData[pixelOffset] * targetAlpha * unitScale,
                targetPremulG = targetData[pixelOffset + 1] * targetAlpha * unitScale,
                targetPremulB = targetData[pixelOffset + 2] * targetAlpha * unitScale;
              ((targetData[pixelOffset] = Math.round(
                (255 * (targetPremulR * invStrokeAlpha + strokePremulR * strokeAlphaRatio)) / targetAlpha,
              )),
                (targetData[pixelOffset + 1] = Math.round(
                  (255 * (targetPremulG * invStrokeAlpha + strokePremulG * strokeAlphaRatio)) / targetAlpha,
                )),
                (targetData[pixelOffset + 2] = Math.round(
                  (255 * (targetPremulB * invStrokeAlpha + strokePremulB * strokeAlphaRatio)) / targetAlpha,
                )));
            }
          }
        else
          for (let row = 0; row < regionHeight; row++) {
            const snapshotRowBase = (y + row) * snapshotWidth;
            for (let col = 0; col < regionWidth; col++) {
              const pixelOffset = 4 * (row * regionWidth + col),
                strokeAlpha = strokeData[pixelOffset + 3];
              if (strokeAlpha <= 0) continue;
              const strokeAlphaRatio = strokeAlpha * unitScale,
                invStrokeAlpha = 1 - strokeAlphaRatio,
                snapshotAlpha = snapshotData[4 * (snapshotRowBase + (x + col)) + 3],
                targetAlpha = targetData[pixelOffset + 3];
              0 !== targetAlpha &&
                (targetData[pixelOffset + 3] = Math.round(
                  targetAlpha * invStrokeAlpha + snapshotAlpha * strokeAlphaRatio,
                ));
            }
          }
      }
      dstCtx.putImageData(targetImage, x, y);
    })(targetCtx, strokeCtx, strokeBox.x, strokeBox.y, strokeBox.w, strokeBox.h, snapshot),
    true)
  );
}

export {
  fillRectPixels,
  fillEllipsePixels,
  createOffscreenCanvas,
  createStrokeAccumState,
  stampBrushIntoBuffer,
  stampEraserIntoBuffer,
  drawShapeFill,
  pointsBoundingBox,
  mapPointsToXY,
  compositeBrushStroke,
  compositeEraserStroke,
};
