import { canvasCompareBackend, findOrganizerLoopCandidates } from "./organizer-frame-analysis.mjs";

const frames = [];
const backend = {
  compare: canvasCompareBackend.compare,
  decode: async (frame) => frame.image,
};

self.addEventListener("message", async ({ data }) => {
  if (data.type === "sample") {
    frames.push({ uid: data.uid, selected: true, image: data.image });
    return;
  }
  if (data.type !== "analyze") return;

  try {
    const count = frames.length;
    const result = await findOrganizerLoopCandidates(frames, data.options, {
      onProgress(done) {
        if (done > count) self.postMessage({ type: "progress", done });
      },
    }, backend);
    self.postMessage({ type: "result", result });
  } catch (error) {
    self.postMessage({ type: "error", message: String(error?.message ?? error) });
  } finally {
    frames.length = 0;
  }
});

self.postMessage({ type: "ready" });
