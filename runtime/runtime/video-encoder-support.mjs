export const H264_CODEC_CANDIDATES = ["avc1.42001f", "avc1.42001e", "avc1.4d0032", "avc1.640033"],
  MP4_MEDIARECORDER_MIMES = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];
export async function probeMp4EncoderPath() {
  const webcodecsCodec = await (async function (width, height) {
    if ("undefined" == typeof VideoEncoder || "function" != typeof VideoEncoder.isConfigSupported)
      return null;
    for (let codecIndex = 0; codecIndex < H264_CODEC_CANDIDATES.length; codecIndex++) {
      const codec = H264_CODEC_CANDIDATES[codecIndex];
      try {
        const support = await VideoEncoder.isConfigSupported({
          codec,
          width,
          height,
          bitrate: 1000000,
          framerate: 30,
        });
        if (support && true === support.supported) return codec;
      } catch (err) {}
    }
    return null;
  })(1280, 720);
  if (null != webcodecsCodec) return { path: "webcodecs", codec: webcodecsCodec, mediaRecorderMime: null };
  const mediaRecorderMime = await (async function () {
    if ("undefined" == typeof MediaRecorder || "function" != typeof MediaRecorder.isTypeSupported)
      return null;
    for (let mimeIndex = 0; mimeIndex < MP4_MEDIARECORDER_MIMES.length; mimeIndex++) {
      const mime = MP4_MEDIARECORDER_MIMES[mimeIndex];
      try {
        if (MediaRecorder.isTypeSupported(mime)) return mime;
      } catch (err) {}
    }
    return null;
  })();
  return null != mediaRecorderMime
    ? { path: "mediarecorder", codec: null, mediaRecorderMime }
    : { path: "unsupported", codec: null, mediaRecorderMime: null };
}
const VP9_CODEC_CANDIDATES = ["vp09.00.10.08", "vp09.00.20.08", "vp09.00.30.08"],
  VP8_CODEC_CANDIDATES = ["vp8"],
  WEBM_MEDIARECORDER_MIMES = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"],
  WEBM_VP8_MEDIARECORDER_MIMES = ["video/webm;codecs=vp8", "video/webm"];
export async function probeWebmEncoderPath(codec = "vp9") {
  const webcodecsCodec = await (async function (codec, width, height) {
    if ("undefined" == typeof VideoEncoder || "function" != typeof VideoEncoder.isConfigSupported)
      return null;
    const codecCandidates = "vp8" === codec ? VP8_CODEC_CANDIDATES : VP9_CODEC_CANDIDATES;
    for (let codecIndex = 0; codecIndex < codecCandidates.length; codecIndex++) {
      const candidate = codecCandidates[codecIndex];
      try {
        const encoderConfig = { codec: candidate, width, height, bitrate: 1000000, framerate: 30 },
          support = await VideoEncoder.isConfigSupported(encoderConfig);
        if (support && true === support.supported) return candidate;
      } catch (err) {}
    }
    return null;
  })(codec, 1280, 720);
  if (null != webcodecsCodec) return { path: "mediabunny", codec: webcodecsCodec, mediaRecorderMime: null };
  const mediaRecorderMime = await (async function (codec) {
    if ("undefined" == typeof MediaRecorder || "function" != typeof MediaRecorder.isTypeSupported)
      return null;
    const mimeCandidates = "vp8" === codec ? WEBM_VP8_MEDIARECORDER_MIMES : WEBM_MEDIARECORDER_MIMES;
    for (let mimeIndex = 0; mimeIndex < mimeCandidates.length; mimeIndex++) {
      const mime = mimeCandidates[mimeIndex];
      try {
        if (MediaRecorder.isTypeSupported(mime)) return mime;
      } catch (err) {}
    }
    return null;
  })(codec);
  return null != mediaRecorderMime
    ? { path: "mediarecorder", codec: null, mediaRecorderMime }
    : { path: "unsupported", codec: null, mediaRecorderMime: null };
}
