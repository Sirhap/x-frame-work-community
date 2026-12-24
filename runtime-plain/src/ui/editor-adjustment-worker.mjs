import { applyAdjustmentPixels } from "../editor/adjustments.mjs";

// One immutable layer snapshot per dialog. Each result owns its own transferable buffer.
let source;
let mask;
self.onmessage = ({ data: message }) => {
  if (message.type === "source") {
    source = message.source;
    mask = message.mask;
    return;
  }
  if (message.type !== "preview") return;
  try {
    const pixels = new ImageData(source.data.slice(), source.width, source.height);
    applyAdjustmentPixels(pixels, message.operation, mask);
    self.postMessage({ data: pixels.data }, [pixels.data.buffer]);
  } catch (cause) {
    self.postMessage({ error: cause.message });
  }
};
