const DENOISE_DEFAULTS = Object.freeze({ DENOISE_THRESHOLD: 8 });
function denoiseFrameAgainstPrevious(frame, prevFrame, denoiseThreshold) {
  const { width, height } = frame,
    curData = frame.data,
    outData = new Uint8ClampedArray(curData.length);
  if (null == prevFrame) return (outData.set(curData), new ImageData(outData, width, height));
  const prevData = prevFrame.data,
    threshold = denoiseThreshold;
  for (let pixelOffset = 0; pixelOffset < curData.length; pixelOffset += 4) {
    const curR = curData[pixelOffset],
      curG = curData[pixelOffset + 1],
      curB = curData[pixelOffset + 2],
      prevR = prevData[pixelOffset],
      prevG = prevData[pixelOffset + 1],
      prevB = prevData[pixelOffset + 2];
    ((curR > prevR ? curR - prevR : prevR - curR) +
      (curG > prevG ? curG - prevG : prevG - curG) +
      (curB > prevB ? curB - prevB : prevB - curB) <
    threshold
      ? ((outData[pixelOffset] = prevR),
        (outData[pixelOffset + 1] = prevG),
        (outData[pixelOffset + 2] = prevB))
      : ((outData[pixelOffset] = curR), (outData[pixelOffset + 1] = curG), (outData[pixelOffset + 2] = curB)),
      (outData[pixelOffset + 3] = curData[pixelOffset + 3]));
  }
  return new ImageData(outData, width, height);
}
async function denoiseFramesTemporal(frames, options) {
  const onProgress = (options && options.onProgress) || null,
    abortSignal = (options && options.abortSignal) || null,
    threshold =
      options && "number" == typeof options.threshold
        ? options.threshold
        : DENOISE_DEFAULTS.DENOISE_THRESHOLD,
    frameCount = frames.length,
    outFrames = new Array(frameCount);
  let prevFrame = null;
  for (let index = 0; index < frameCount; index++) {
    if (abortSignal && abortSignal.aborted) throw new DOMException("aborted", "AbortError");
    const denoised = denoiseFrameAgainstPrevious(frames[index], prevFrame, threshold);
    if (
      ((outFrames[index] = denoised),
      (prevFrame = denoised),
      onProgress && onProgress(index + 1, frameCount),
      index % 16 == 15 &&
        (await new Promise((resolve) => setTimeout(resolve, 0)), abortSignal && abortSignal.aborted))
    )
      throw new DOMException("aborted", "AbortError");
  }
  return outFrames;
}

export { denoiseFrameAgainstPrevious, denoiseFramesTemporal };
