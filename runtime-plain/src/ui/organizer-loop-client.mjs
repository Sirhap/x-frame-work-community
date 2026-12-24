import { canvasCompareBackend, findOrganizerLoopCandidates } from "../../../runtime/runtime/organizer-frame-analysis.mjs";

/** Transfer the exact canvas samples as owned buffers, then run the matrix off the UI thread. */
export async function findOrganizerLoopInWorker(frames, options, { signal, onProgress } = {}) {
  const selected = frames.filter((frame) => frame.selected);
  const count = selected.length;
  const empty = { candidates: [] };
  if (count < 4 || signal?.aborted) return empty;

  let worker;
  let timer;
  let ready = false;
  let stopped = false;
  let cancel;
  const total = count * 3;
  try {
    worker = new Worker("/runtime/organizer-loop-worker.mjs", { type: "module" });
    return await new Promise((resolve, reject) => {
      cancel = () => {
        stopped = true;
        resolve(empty);
      };
      signal?.addEventListener("abort", cancel, { once: true });

      async function sendSamples() {
        let sliceStart = performance.now();
        for (const [index, frame] of selected.entries()) {
          if (stopped) return;
          const { data, width, height } = await canvasCompareBackend.decode(frame);
          if (stopped) return;
          worker.postMessage({ type: "sample", uid: frame.uid, image: { data, width, height } }, [data.buffer]);
          onProgress?.(index + 1, total);
          if (performance.now() - sliceStart >= 8) {
            await new Promise((resume) => setTimeout(resume, 0));
            sliceStart = performance.now();
          }
        }
        if (!stopped) worker.postMessage({ type: "analyze", options });
      }

      timer = setTimeout(() => reject(new Error("Loop analysis worker did not start")), 5_000);
      worker.onerror = (event) => {
        event.preventDefault();
        reject(new Error(event.message || "Loop analysis worker failed"));
      };
      worker.onmessageerror = () => reject(new Error("Loop analysis worker response was unreadable"));
      worker.onmessage = ({ data }) => {
        if (stopped) return;
        if (data.type === "ready" && !ready) {
          clearTimeout(timer);
          ready = true;
          void sendSamples().catch(reject);
        } else if (data.type === "progress") {
          onProgress?.(data.done, total);
        } else if (data.type === "result") {
          resolve(data.result);
        } else if (data.type === "error") {
          reject(new Error(data.message));
        }
      };
    });
  } catch (error) {
    if (signal?.aborted) return empty;
    if (ready) throw error;
    // Startup failures (unsupported module workers/CSP) keep the same candidate algorithm.
    return findOrganizerLoopCandidates(selected, options, {
      isCancelled: () => signal?.aborted,
      onProgress,
    });
  } finally {
    stopped = true;
    clearTimeout(timer);
    worker?.terminate();
    if (cancel) signal?.removeEventListener("abort", cancel);
  }
}
