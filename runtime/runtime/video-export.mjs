import { exportTimeline, finishVariableMp4Track } from "./local-export-options.js";
import {
  H264_CODEC_CANDIDATES,
  probeMp4EncoderPath,
  probeWebmEncoderPath,
} from "./video-encoder-support.mjs";
import { Muxer, ArrayBufferTarget } from "./vendor/mp4-muxer.mjs";
import { patchWebmDuration } from "./webm-timeline.mjs";

class EmptyVideoRecordingError extends Error {
  constructor() {
    super("MediaRecorder produced no video data");
  }
}

async function retryEmptyRecording(record, frames, params) {
  try {
    return await record(frames, params);
  } catch (error) {
    if (!(error instanceof EmptyVideoRecordingError) || params.abortSignal.aborted) throw error;
    // A fresh canvas stream can recover when the recorder stops before it emits video data.
    return record(frames, params);
  }
}

/** MediaRecorder records in real time; cancelling also interrupts the current frame delay. */
function waitForVideoFrame(milliseconds, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, milliseconds);
    signal.addEventListener("abort", abort, { once: true });
  });
}

/** Configure the workspace's MP4 and WebM export routes. */
export function createVideoExporters({
  resolveExportFrame,
  decodeImage,
  resizeFrameCanvas,
  loadMediabunny,
  warn,
  triggerDownload,
  formatFileSize,
}) {
  let mediabunnyModuleCache = null;
  let webmAbortController = null;
  const WEBM_BITRATE_COEFFS = { "very-low": 0.3, low: 0.5, medium: 1, high: 1.8, "very-high": 3 },
    WEBM_KEYFRAME_INTERVALS = { "very-low": 10, low: 5, medium: 5, high: 2, "very-high": 2 };
  function assertWebmExportNotAborted(signal) {
    if (signal.aborted) throw new DOMException("aborted", "AbortError");
  }
  function computeWebmBitrate(width, height, fps, quality) {
    const qualityCoeff =
      null != WEBM_BITRATE_COEFFS[quality] ? WEBM_BITRATE_COEFFS[quality] : WEBM_BITRATE_COEFFS.medium;
    return Math.round(width * height * fps * 0.1 * qualityCoeff);
  }
  async function encodeWebm(frames, options, callbacks) {
    const fps = Math.max(1, Math.min(60, options.fps || 30)),
      quality = null != WEBM_BITRATE_COEFFS[options.quality] ? options.quality : "medium",
      codec = "vp8" === options.codec ? "vp8" : "vp9",
      resolutionOptions = options.resolutionOptions || null,
      forceOriginal = options.exportOptions && true === options.exportOptions.forceOriginalFrames,
      abortSignal = options.abortSignal || null,
      abortController = new AbortController();
    webmAbortController = abortController;
    const mergedAbortSignal = (function (...signals) {
        const controller = new AbortController();
        for (const signal of signals)
          if (null != signal) {
            if (signal.aborted) {
              controller.abort();
              break;
            }
            signal.addEventListener("abort", () => controller.abort(), { once: true });
          }
        return controller.signal;
      })(abortController.signal, abortSignal),
      onProgress = (callbacks && callbacks.onProgress) || (() => {});
    try {
      const firstFrame = frames[0];
      if (!firstFrame) return null;
      const frameSource = resolveExportFrame(firstFrame, { preferEdited: !forceOriginal });
      if (null == frameSource) return null;
      let targetW, targetH;
      if (resolutionOptions && resolutionOptions.width && resolutionOptions.height)
        ((targetW = resolutionOptions.width), (targetH = resolutionOptions.height));
      else {
        const imageEl = await decodeImage(frameSource);
        ((targetW = imageEl.naturalWidth), (targetH = imageEl.naturalHeight));
      }
      "vp8" === codec
        ? ((targetW = Math.max(2, targetW - (targetW % 2))), (targetH = Math.max(2, targetH - (targetH % 2))))
        : (targetW < 2 && (targetW = 2), targetH < 2 && (targetH = 2));
      const encoderPath = await probeWebmEncoderPath(codec);
      if ("unsupported" === encoderPath.path) return { fileName: "", fileSize: "", unsupported: true };
      const fileNameBase = options.fileName || "animation";
      return "mediabunny" === encoderPath.path
        ? await (async function encodeWithMediabunny(frames, params) {
            const {
                fps,
                quality,
                codec,
                resolutionOptions,
                forceOriginal,
                abortSignal,
                targetW,
                targetH,
                fileNameBase,
                onProgress,
              } = params,
              frameCount = frames.length,
              mediabunny = await (async function () {
                if (mediabunnyModuleCache) return mediabunnyModuleCache;
                try {
                  return ((mediabunnyModuleCache = await loadMediabunny()), mediabunnyModuleCache);
                } catch (err) {
                  return null;
                }
              })();
            if (null == mediabunny) {
              const probe = await probeWebmEncoderPath(codec);
              return "mediarecorder" === probe.path
                ? await retryEmptyRecording(encodeWebmViaMediaRecorder, frames, {
                    durations: options.durations,
                    fps,
                    quality,
                    codec,
                    resolutionOptions,
                    forceOriginal,
                    abortSignal,
                    targetW,
                    targetH,
                    mime: probe.mediaRecorderMime,
                    fileNameBase,
                    onProgress,
                  })
                : null;
            }
            const { CanvasSource, WebMOutputFormat, BufferTarget, Output, Quality } = mediabunny,
              canvas = document.createElement("canvas");
            ((canvas.width = targetW), (canvas.height = targetH));
            const ctx = canvas.getContext("2d");
            if (!ctx) return null;
            const bitrate = computeWebmBitrate(targetW, targetH, fps, quality),
              keyFrameInterval =
                null != WEBM_KEYFRAME_INTERVALS[quality]
                  ? WEBM_KEYFRAME_INTERVALS[quality]
                  : WEBM_KEYFRAME_INTERVALS.medium;
            let videoSource = null,
              webmOutput = null,
              started = false;
            try {
              videoSource = new CanvasSource(canvas, {
                codec,
                quality: new Quality({ bitrate, bitrateMode: "variable" }),
                keyFrameInterval,
                alpha: "keep",
              });
              const target = new BufferTarget();
              ((webmOutput = new Output({ format: new WebMOutputFormat(), target })),
                webmOutput.addVideoTrack(videoSource, { frameRate: options.durations ? undefined : fps }),
                assertWebmExportNotAborted(abortSignal),
                await webmOutput.start(),
                (started = true));
              const frameDuration = 1 / fps;
              const variableTimeline = exportTimeline(options.durations, frameDuration, 1 / 1000);
              for (let frameIndex = 0; frameIndex < frameCount; frameIndex++) {
                frameIndex % 16 == 0 && assertWebmExportNotAborted(abortSignal);
                let frameSource = resolveExportFrame(frames[frameIndex], { preferEdited: !forceOriginal });
                if (null != frameSource) {
                  if (
                    (ctx.clearRect(0, 0, targetW, targetH),
                    resolutionOptions && resolutionOptions.width && resolutionOptions.height)
                  )
                    try {
                      const resizedCanvas = await resizeFrameCanvas(
                        frameSource,
                        targetW,
                        targetH,
                        resolutionOptions.algorithm || "pixel",
                        {
                          mode: resolutionOptions.mode,
                          scaleX: resolutionOptions.scaleX,
                          scaleY: resolutionOptions.scaleY,
                          fill: resolutionOptions.fill,
                          offset: resolutionOptions.offset,
                          flipX: resolutionOptions.flipX,
                          flipY: resolutionOptions.flipY,
                        },
                      );
                      ctx.drawImage(resizedCanvas, 0, 0);
                    } catch (err) {
                      warn("[exportViaMediabunny] resize failed for frame " + frameIndex, err);
                      const imageEl = await decodeImage(frameSource);
                      ctx.drawImage(imageEl, 0, 0, targetW, targetH);
                    }
                  else {
                    const imageEl = await decodeImage(frameSource);
                    ctx.drawImage(imageEl, 0, 0, targetW, targetH);
                  }
                  (await videoSource.add(
                    variableTimeline?.[frameIndex].position ?? frameIndex * frameDuration,
                    variableTimeline?.[frameIndex].duration ?? frameDuration,
                  ),
                    onProgress(frameIndex + 1, frameCount, "encoding"),
                    frameIndex % 16 == 15 && (await new Promise((resolve) => setTimeout(resolve, 0))));
                } else onProgress(frameIndex, frameCount, "encoding");
              }
              (assertWebmExportNotAborted(abortSignal),
                onProgress(frameCount, frameCount, "muxing"),
                videoSource.close(),
                await webmOutput.finalize());
              assertWebmExportNotAborted(abortSignal);
              const blob = new Blob([target.buffer], { type: "video/webm" }),
                fileName = fileNameBase + ".webm";
              return (triggerDownload(blob, fileName), { fileName, fileSize: formatFileSize(blob.size) });
            } finally {
              if (videoSource)
                try {
                  videoSource.close();
                } catch (err) {}
              if (started && webmOutput)
                try {
                  "finalized" !== webmOutput.state &&
                    "canceled" !== webmOutput.state &&
                    "finalizing" !== webmOutput.state &&
                    (await webmOutput.cancel());
                } catch (err) {}
            }
          })(frames, {
            fps,
            quality,
            codec,
            resolutionOptions,
            forceOriginal,
            abortSignal: mergedAbortSignal,
            targetW,
            targetH,
            fileNameBase,
            onProgress,
          })
        : await retryEmptyRecording(encodeWebmViaMediaRecorder, frames, {
            durations: options.durations,
            fps,
            quality,
            codec,
            resolutionOptions,
            forceOriginal,
            abortSignal: mergedAbortSignal,
            targetW,
            targetH,
            mime: encoderPath.mediaRecorderMime,
            fileNameBase,
            onProgress,
          });
    } catch (err) {
      if (!mergedAbortSignal.aborted) warn("Video export failed", err);
      return null;
    } finally {
      webmAbortController === abortController && (webmAbortController = null);
    }
  }
  async function encodeWebmViaMediaRecorder(frames, params) {
    const {
        fps,
        quality,
        resolutionOptions,
        forceOriginal,
        abortSignal,
        targetW,
        targetH,
        mime,
        fileNameBase,
        onProgress,
      } = params,
      frameCount = frames.length,
      frameDelayMs = 1000 / fps,
      canvas = document.createElement("canvas");
    ((canvas.width = targetW), (canvas.height = targetH));
    const ctx = canvas.getContext("2d"),
      stream = canvas.captureStream(0),
      videoTrack = stream.getVideoTracks()[0],
      recorderOptions = {
        mimeType: mime,
        videoBitsPerSecond: computeWebmBitrate(targetW, targetH, fps, quality),
      };
    let recorder;
    try {
      recorder = new MediaRecorder(stream, recorderOptions);
    } catch (err) {
      try {
        recorder = new MediaRecorder(stream);
      } catch (err) {
        return null;
      }
    }
    const chunks = [];
    let resolveStop, rejectStop;
    recorder.ondataavailable = (event) => {
      event.data && event.data.size > 0 && chunks.push(event.data);
    };
    const stoppedPromise = new Promise((resolve, reject) => {
      ((resolveStop = resolve), (rejectStop = reject));
    });
    ((recorder.onstop = () => resolveStop()),
      (recorder.onerror = (event) => rejectStop(event.error || new Error("MediaRecorder error"))));
    try {
      recorder.start();
      for (let frameIndex = 0; frameIndex < frameCount; frameIndex++) {
        assertWebmExportNotAborted(abortSignal);
        let frameSource = resolveExportFrame(frames[frameIndex], { preferEdited: !forceOriginal });
        if (null != frameSource) {
          if (
            (ctx.clearRect(0, 0, targetW, targetH),
            resolutionOptions && resolutionOptions.width && resolutionOptions.height)
          )
            try {
              const resizedCanvas = await resizeFrameCanvas(
                frameSource,
                targetW,
                targetH,
                resolutionOptions.algorithm || "pixel",
                {
                  mode: resolutionOptions.mode,
                  scaleX: resolutionOptions.scaleX,
                  scaleY: resolutionOptions.scaleY,
                  fill: resolutionOptions.fill,
                  offset: resolutionOptions.offset,
                  flipX: resolutionOptions.flipX,
                  flipY: resolutionOptions.flipY,
                },
              );
              ctx.drawImage(resizedCanvas, 0, 0);
            } catch (err) {
              warn("[exportWebM] resize failed for frame " + frameIndex, err);
              const imageEl = await decodeImage(frameSource);
              ctx.drawImage(imageEl, 0, 0, targetW, targetH);
            }
          else {
            const imageEl = await decodeImage(frameSource);
            ctx.drawImage(imageEl, 0, 0, targetW, targetH);
          }
          ("function" == typeof videoTrack.requestFrame && videoTrack.requestFrame(),
            onProgress(frameIndex + 1, frameCount, "encoding"),
            await waitForVideoFrame(params.durations?.[frameIndex] ?? frameDelayMs, abortSignal),
            frameIndex % 16 == 15 && (await new Promise((resolve) => setTimeout(resolve, 0))));
        } else onProgress(frameIndex, frameCount, "encoding");
      }
      (assertWebmExportNotAborted(abortSignal),
        onProgress(frameCount, frameCount, "muxing"),
        recorder.stop(),
        await stoppedPromise);
      if (!chunks.length) throw new EmptyVideoRecordingError();
      const blob = new Blob(chunks, { type: "video/webm" }),
        patchedBlob = await patchWebmDuration(blob, frameCount, fps, params.durations),
        fileName = fileNameBase + ".webm";
      assertWebmExportNotAborted(abortSignal);
      return (
        triggerDownload(patchedBlob, fileName),
        { fileName, fileSize: formatFileSize(patchedBlob.size) }
      );
    } finally {
      try {
        "ended" !== videoTrack.readyState && videoTrack.stop();
      } catch (err) {}
      if (recorder && "inactive" !== recorder.state)
        try {
          recorder.stop();
        } catch (err) {}
    }
  }
  let mp4AbortController = null;
  const MP4_BITRATE_COEFFS = { low: 0.5, medium: 1, high: 1.8 };
  function assertMp4ExportNotAborted(signal) {
    if (signal.aborted) throw new DOMException("aborted", "AbortError");
  }
  function fillCanvasBackground(canvas, fillColor) {
    const ctx = canvas.getContext("2d");
    ctx &&
      ((ctx.globalCompositeOperation = "destination-over"),
      (ctx.fillStyle = fillColor),
      ctx.fillRect(0, 0, canvas.width, canvas.height),
      (ctx.globalCompositeOperation = "source-over"));
  }
  function computeMp4Bitrate(width, height, fps, quality) {
    const qualityCoeff = MP4_BITRATE_COEFFS[quality] || MP4_BITRATE_COEFFS.medium;
    return Math.round(width * height * fps * 0.1 * qualityCoeff);
  }
  async function encodeMp4(frames, options, callbacks) {
    const fps = Math.max(1, Math.min(60, options.fps || 30)),
      quality = MP4_BITRATE_COEFFS[options.quality] ? options.quality : "medium",
      resolutionOptions = options.resolutionOptions || null,
      fillColor = options.fillColor || "#808080",
      forceOriginal = options.exportOptions && true === options.exportOptions.forceOriginalFrames,
      abortSignal = options.abortSignal || null,
      abortController = new AbortController();
    mp4AbortController = abortController;
    const mergedAbortSignal = (function (...signals) {
        const controller = new AbortController();
        for (const signal of signals)
          if (null != signal) {
            if (signal.aborted) {
              controller.abort();
              break;
            }
            signal.addEventListener("abort", () => controller.abort(), { once: true });
          }
        return controller.signal;
      })(abortController.signal, abortSignal),
      onProgress = (callbacks && callbacks.onProgress) || (() => {}),
      firstFrame = frames[0];
    if (!firstFrame) return ((mp4AbortController = null), null);
    const frameSource = resolveExportFrame(firstFrame, { preferEdited: !forceOriginal });
    if (null == frameSource) return ((mp4AbortController = null), null);
    let targetW, targetH;
    if (resolutionOptions && resolutionOptions.width && resolutionOptions.height)
      ((targetW = resolutionOptions.width), (targetH = resolutionOptions.height));
    else {
      const imageEl = await decodeImage(frameSource);
      ((targetW = imageEl.naturalWidth), (targetH = imageEl.naturalHeight));
    }
    (1 & targetW && (targetW -= 1),
      1 & targetH && (targetH -= 1),
      targetW < 2 && (targetW = 2),
      targetH < 2 && (targetH = 2));
    const encoderPath = await probeMp4EncoderPath();
    if ("unsupported" === encoderPath.path)
      return (
        (mp4AbortController = null),
        { fileName: "", fileSize: "", downgraded: false, unsupported: true }
      );
    const exportFileNameBase = options.fileName || "animation";
    try {
      return "webcodecs" === encoderPath.path
        ? await (async function encodeH264(frames, params) {
            const {
                fps,
                quality,
                resolutionOptions,
                forceOriginal,
                abortSignal,
                targetW,
                targetH,
                codec,
                fillColor,
                onProgress,
              } = params,
              frameCount = frames.length,
              bitrate = computeMp4Bitrate(targetW, targetH, fps, quality),
              resolvedCodec = await (async function (preferredCodec, width, height, bitrate, framerate) {
                if ("undefined" == typeof VideoEncoder || "function" != typeof VideoEncoder.isConfigSupported)
                  return null;
                const candidates = [preferredCodec];
                for (const candidate of H264_CODEC_CANDIDATES)
                  -1 === candidates.indexOf(candidate) && candidates.push(candidate);
                for (const candidateCodec of candidates)
                  try {
                    const support = await VideoEncoder.isConfigSupported({
                      codec: candidateCodec,
                      width,
                      height,
                      bitrate,
                      framerate,
                      avc: { format: "avc" },
                    });
                    if (support && true === support.supported) return candidateCodec;
                  } catch (err) {}
                return null;
              })(codec, targetW, targetH, bitrate, fps);
            if (null == resolvedCodec) {
              const probe = await probeMp4EncoderPath();
              return "mediarecorder" === probe.path
                ? await retryEmptyRecording(encodeMp4ViaMediaRecorder, frames, {
                    durations: options.durations,
                    fps,
                    quality,
                    resolutionOptions,
                    forceOriginal,
                    abortSignal,
                    targetW,
                    targetH,
                    mime: probe.mediaRecorderMime,
                    fileNameBase: params.fileNameBase,
                    fillColor,
                    onProgress,
                  })
                : null;
            }
            const muxer = new Muxer({
              target: new ArrayBufferTarget(),
              video: {
                codec: "avc",
                width: targetW,
                height: targetH,
                frameRate: options.durations ? undefined : fps,
              },
              fastStart: "in-memory",
              firstTimestampBehavior: "offset",
              onBeforeMoov: (tracks) => {
                if (options.durations && tracks.length) finishVariableMp4Track(tracks[0]);
              },
            });
            let encoderError = null,
              encoder = null;
            const drainResolvers = [];
            let inFlightFrames = 0;
            ((encoder = new VideoEncoder({
              output: (chunk, meta) => {
                for (
                  muxer.addVideoChunk(chunk, meta), inFlightFrames--;
                  drainResolvers.length > 0 && inFlightFrames < 8;
                )
                  drainResolvers.shift()();
              },
              error: (err) => {
                for (encoderError = err; drainResolvers.length > 0;) drainResolvers.shift()();
              },
            })),
              encoder.configure({
                codec: resolvedCodec,
                width: targetW,
                height: targetH,
                bitrate,
                framerate: fps,
                avc: { format: "avc" },
              }));
            const frameDurationUs = Math.round(1000000 / fps);
            const variableTimeline = exportTimeline(options.durations, frameDurationUs, 1000, true);
            try {
              for (let frameIndex = 0; frameIndex < frameCount; frameIndex++) {
                if ((frameIndex % 16 == 0 && assertMp4ExportNotAborted(abortSignal), encoderError))
                  throw encoderError;
                let frameCanvas,
                  frameSource = resolveExportFrame(frames[frameIndex], { preferEdited: !forceOriginal });
                if (null == frameSource) {
                  onProgress(frameIndex, frameCount, "encoding");
                  continue;
                }
                if (resolutionOptions && resolutionOptions.width && resolutionOptions.height) {
                  try {
                    frameCanvas = await resizeFrameCanvas(
                      frameSource,
                      targetW,
                      targetH,
                      resolutionOptions.algorithm || "pixel",
                      {
                        mode: resolutionOptions.mode,
                        scaleX: resolutionOptions.scaleX,
                        scaleY: resolutionOptions.scaleY,
                        fill: resolutionOptions.fill,
                        offset: resolutionOptions.offset,
                        flipX: resolutionOptions.flipX,
                        flipY: resolutionOptions.flipY,
                      },
                    );
                  } catch (err) {
                    warn("[exportMp4] resize failed for frame " + frameIndex, err);
                  }
                  if (null == frameCanvas) {
                    const imageEl = await decodeImage(frameSource);
                    ((frameCanvas = document.createElement("canvas")),
                      (frameCanvas.width = targetW),
                      (frameCanvas.height = targetH),
                      frameCanvas.getContext("2d").drawImage(imageEl, 0, 0, targetW, targetH));
                  }
                } else {
                  const imageEl = await decodeImage(frameSource);
                  ((frameCanvas = document.createElement("canvas")),
                    (frameCanvas.width = targetW),
                    (frameCanvas.height = targetH),
                    frameCanvas.getContext("2d").drawImage(imageEl, 0, 0, targetW, targetH));
                }
                fillCanvasBackground(frameCanvas, fillColor);
                const videoFrame = new VideoFrame(frameCanvas, {
                  timestamp: variableTimeline?.[frameIndex].position ?? frameIndex * frameDurationUs,
                  duration: variableTimeline?.[frameIndex].duration ?? frameDurationUs,
                });
                try {
                  if (
                    inFlightFrames >= 8 &&
                    (await new Promise((resolve) => {
                      drainResolvers.push(resolve);
                    }),
                    encoderError)
                  )
                    throw encoderError;
                  const isKeyFrame = frameIndex % 60 == 0;
                  (encoder.encode(videoFrame, { keyFrame: isKeyFrame }), inFlightFrames++);
                } finally {
                  videoFrame.close();
                }
                (onProgress(frameIndex + 1, frameCount, "encoding"),
                  frameIndex % 16 == 15 && (await new Promise((resolve) => setTimeout(resolve, 0))));
              }
              if ((assertMp4ExportNotAborted(abortSignal), encoderError)) throw encoderError;
              if ((onProgress(frameCount, frameCount, "muxing"), await encoder.flush(), encoderError))
                throw encoderError;
              assertMp4ExportNotAborted(abortSignal);
              muxer.finalize();
              const { buffer } = muxer.target,
                blob = new Blob([buffer], { type: "video/mp4" }),
                fileName = params.fileNameBase + ".mp4";
              return (
                triggerDownload(blob, fileName),
                { fileName, fileSize: formatFileSize(blob.size), downgraded: false }
              );
            } finally {
              if (encoder && "closed" !== encoder.state)
                try {
                  encoder.close();
                } catch (err) {}
            }
          })(frames, {
            fps,
            quality,
            resolutionOptions,
            forceOriginal,
            abortSignal: mergedAbortSignal,
            targetW,
            targetH,
            codec: encoderPath.codec,
            fileNameBase: exportFileNameBase,
            fillColor,
            onProgress,
          })
        : await retryEmptyRecording(encodeMp4ViaMediaRecorder, frames, {
            durations: options.durations,
            fps,
            quality,
            resolutionOptions,
            forceOriginal,
            abortSignal: mergedAbortSignal,
            targetW,
            targetH,
            mime: encoderPath.mediaRecorderMime,
            fileNameBase: exportFileNameBase,
            fillColor,
            onProgress,
          });
    } catch (err) {
      if (!mergedAbortSignal.aborted) warn("Video export failed", err);
      return null;
    } finally {
      mp4AbortController === abortController && (mp4AbortController = null);
    }
  }
  async function encodeMp4ViaMediaRecorder(frames, params) {
    const {
        fps,
        quality,
        resolutionOptions,
        forceOriginal,
        abortSignal,
        targetW,
        targetH,
        mime,
        fillColor,
        onProgress,
      } = params,
      frameCount = frames.length,
      frameDelayMs = 1000 / fps,
      canvas = document.createElement("canvas");
    ((canvas.width = targetW), (canvas.height = targetH));
    const ctx = canvas.getContext("2d"),
      stream = canvas.captureStream(0),
      videoTrack = stream.getVideoTracks()[0],
      recorderOptions = {
        mimeType: mime,
        videoBitsPerSecond: computeMp4Bitrate(targetW, targetH, fps, quality),
      };
    let recorder;
    try {
      recorder = new MediaRecorder(stream, recorderOptions);
    } catch (err) {
      try {
        recorder = new MediaRecorder(stream);
      } catch (err) {
        return null;
      }
    }
    const chunks = [];
    let resolveStop, rejectStop;
    recorder.ondataavailable = (event) => {
      event.data && event.data.size > 0 && chunks.push(event.data);
    };
    const stoppedPromise = new Promise((resolve, reject) => {
      ((resolveStop = resolve), (rejectStop = reject));
    });
    ((recorder.onstop = () => resolveStop()),
      (recorder.onerror = (event) => rejectStop(event.error || new Error("MediaRecorder error"))));
    try {
      recorder.start();
      for (let frameIndex = 0; frameIndex < frameCount; frameIndex++) {
        assertMp4ExportNotAborted(abortSignal);
        let frameSource = resolveExportFrame(frames[frameIndex], { preferEdited: !forceOriginal });
        if (null != frameSource) {
          if (
            (ctx.clearRect(0, 0, targetW, targetH),
            resolutionOptions && resolutionOptions.width && resolutionOptions.height)
          ) {
            let resizedCanvas = null;
            try {
              resizedCanvas = await resizeFrameCanvas(
                frameSource,
                targetW,
                targetH,
                resolutionOptions.algorithm || "pixel",
                {
                  mode: resolutionOptions.mode,
                  scaleX: resolutionOptions.scaleX,
                  scaleY: resolutionOptions.scaleY,
                  fill: resolutionOptions.fill,
                  offset: resolutionOptions.offset,
                  flipX: resolutionOptions.flipX,
                  flipY: resolutionOptions.flipY,
                },
              );
            } catch (err) {
              warn("[exportMp4] resize failed for frame " + frameIndex, err);
            }
            if (null != resizedCanvas) ctx.drawImage(resizedCanvas, 0, 0);
            else {
              const imageEl = await decodeImage(frameSource);
              ctx.drawImage(imageEl, 0, 0, targetW, targetH);
            }
          } else {
            const imageEl = await decodeImage(frameSource);
            ctx.drawImage(imageEl, 0, 0, targetW, targetH);
          }
          ((ctx.globalCompositeOperation = "destination-over"),
            (ctx.fillStyle = fillColor),
            ctx.fillRect(0, 0, targetW, targetH),
            (ctx.globalCompositeOperation = "source-over"),
            "function" == typeof videoTrack.requestFrame && videoTrack.requestFrame(),
            onProgress(frameIndex + 1, frameCount, "encoding"),
            await waitForVideoFrame(params.durations?.[frameIndex] ?? frameDelayMs, abortSignal),
            frameIndex % 16 == 15 && (await new Promise((resolve) => setTimeout(resolve, 0))));
        } else onProgress(frameIndex, frameCount, "encoding");
      }
      (assertMp4ExportNotAborted(abortSignal),
        onProgress(frameCount, frameCount, "muxing"),
        recorder.stop(),
        await stoppedPromise);
      if (!chunks.length) throw new EmptyVideoRecordingError();
      const blob = new Blob(chunks, { type: "video/webm" }),
        patchedBlob = await patchWebmDuration(blob, frameCount, fps, params.durations),
        fileName = params.fileNameBase + ".webm";
      assertMp4ExportNotAborted(abortSignal);
      return (
        triggerDownload(patchedBlob, fileName),
        { fileName, fileSize: formatFileSize(patchedBlob.size), downgraded: true }
      );
    } finally {
      try {
        "ended" !== videoTrack.readyState && videoTrack.stop();
      } catch (err) {}
      if (recorder && "inactive" !== recorder.state)
        try {
          recorder.stop();
        } catch (err) {}
    }
  }

  return {
    encodeMp4,
    encodeWebm,
    abortMp4: () => mp4AbortController?.abort(),
    abortWebm: () => webmAbortController?.abort(),
  };
}
