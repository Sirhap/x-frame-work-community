const microsecondsPerSecond = 1_000_000;
const mediaEventTimeout = 10_000;

function makeSchedule(duration, { fps, startTime = 0, endTime = duration, limit = Infinity }) {
  if (!(Number.isFinite(duration) && duration > 0)) throw new Error("读取视频时长失败");
  const start = Math.max(0, startTime);
  const end = Math.min(duration, endTime);
  if (!(start < end && Number.isFinite(fps) && fps > 0)) throw new Error("视频取帧范围或帧率无效");
  const count = Math.min(limit, Math.max(1, Math.ceil((end - start) * fps - 1e-9)));
  return Array.from({ length: count }, (_, index) => start + index / fps);
}

function drawFrame(source, width, height, fps, draw) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  draw(source, canvas.getContext("2d"));
  return { canvas, width, height, duration: Math.round(1000 / fps) };
}

function isMp4Source(file) {
  return /\.(?:mp4|m4v|mov|qt)$/i.test(file.name) || /^(?:video\/mp4|video\/quicktime)$/.test(file.type);
}

async function decodeSampledFrames(file, options) {
  if (typeof VideoDecoder !== "function" || !isMp4Source(file)) return null;
  const { signal, fps, onProgress } = options;
  const { Input, BlobSource, MP4, QTFF, VideoSampleSink } =
    await import("../static/vendor/mediabunny-1.55.2.min.mjs");
  signal?.throwIfAborted();
  const input = new Input({ source: new BlobSource(file), formats: [MP4, QTFF] });
  const dispose = () => input.dispose();
  signal?.addEventListener("abort", dispose, { once: true });
  const frames = [];
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) return null;
    const duration = await input.computeDuration();
    const schedule = makeSchedule(duration, options).map((time) => Math.round(time * microsecondsPerSecond));
    const interval = Math.round(microsecondsPerSecond / fps);
    let firstTimestamp;
    let seekTime;
    if (schedule[0] > 0) {
      // samples(start) seeks to a preceding keyframe and may yield a sample covering start.
      // The schedule is relative to the track's original first frame, not that seek result.
      const origin = await track.getFirstTimestamp();
      signal?.throwIfAborted();
      if (Number.isFinite(origin)) {
        firstTimestamp = Math.round(origin * microsecondsPerSecond);
        seekTime = (firstTimestamp + schedule[0]) / microsecondsPerSecond;
      }
    }
    let slot = 0;

    for await (const sample of new VideoSampleSink(track).samples(seekTime)) {
      try {
        signal?.throwIfAborted();
        const timestamp = Math.round(sample.timestamp * microsecondsPerSecond);
        firstTimestamp ??= timestamp;
        const relative = timestamp - firstTimestamp;
        // Use the next source frame at or after a slot, skipping slots more than one interval late.
        while (slot < schedule.length && schedule[slot] < relative - interval) slot++;
        if (slot >= schedule.length) break;
        if (relative < schedule[slot]) continue;
        frames.push(
          drawFrame(sample, track.displayWidth, track.displayHeight, fps, (frame, context) => {
            frame.draw(context, 0, 0, track.displayWidth, track.displayHeight);
          }),
        );
        slot++;
        onProgress?.(slot / schedule.length);
        if (slot >= schedule.length) break;
      } finally {
        sample.close();
      }
    }
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof RangeError) throw error;
    // A decoder can reject a file that is playable through the browser's media element.
    if (frames.length === 0) return null;
    // Returning a partial sequence here silently replaces the workspace with a truncated video.
    throw error;
  } finally {
    signal?.removeEventListener("abort", dispose);
    if (!input.disposed) input.dispose();
  }
  signal?.throwIfAborted();
  return frames.length > 0 ? frames : null;
}

/** Wait for one media operation, including abort, decode error, and timeout cleanup. */
export function waitForMedia(video, event, signal, start) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    function settle(finish, value) {
      clearTimeout(timer);
      video.removeEventListener(event, ready);
      video.removeEventListener("error", failed);
      signal?.removeEventListener("abort", aborted);
      finish(value);
    }
    const ready = () => settle(resolve);
    const failed = () => settle(reject, new Error("浏览器无法解码该视频"));
    const aborted = () => settle(reject, signal.reason);
    const timer = setTimeout(() => settle(reject, new Error("视频读取超时")), mediaEventTimeout);
    video.addEventListener(event, ready);
    video.addEventListener("error", failed);
    signal?.addEventListener("abort", aborted, { once: true });
    try {
      start();
    } catch (error) {
      settle(reject, error);
    }
  });
}

async function decodeFramesBySeeking(file, options) {
  const { signal, fps, onProgress } = options;
  const video = document.createElement("video");
  const url = URL.createObjectURL(file);
  video.preload = "auto";
  video.muted = true;
  video.playsInline = true;
  try {
    await waitForMedia(video, "loadeddata", signal, () => {
      video.src = url;
    });
    const { videoWidth: width, videoHeight: height } = video;
    if (!(width > 0 && height > 0)) throw new Error("读取视频尺寸失败");
    const schedule = makeSchedule(video.duration, options);
    const frames = [];
    for (const time of schedule) {
      signal?.throwIfAborted();
      if (Math.abs(video.currentTime - time) > 0.000001 || video.readyState < 2) {
        await waitForMedia(video, "seeked", signal, () => {
          video.currentTime = time;
        });
      }
      frames.push(
        drawFrame(video, width, height, fps, (source, context) =>
          context.drawImage(source, 0, 0, width, height),
        ),
      );
      onProgress?.(frames.length / schedule.length);
    }
    return frames;
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

/** Extract a video range with the MP4 presentation-time schedule and a browser seek fallback. */
export async function extractWorkspaceVideoFrames(file, options) {
  options.signal?.throwIfAborted();
  const frames = (await decodeSampledFrames(file, options)) ?? (await decodeFramesBySeeking(file, options));
  return { frames, sourceType: "video", fileName: file.name, fileSize: file.size };
}
