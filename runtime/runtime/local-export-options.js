const animationFormats = new Set(["gif", "apng", "mp4", "webm", "scml"]);
const options = { sourceTiming: false, godot: false };
const validDuration = (value) => Number.isFinite(value) && value > 0;

/** Render options in the existing export settings slot. */
export function renderLocalExportOptions(h, format, frames, exporting) {
  function checkbox(key, text) {
    return h("label", { class: "sheet-desc-item", key }, [
      h("input", {
        type: "checkbox",
        checked: options[key],
        disabled: exporting,
        onChange: (event) => {
          options[key] = event.target.checked;
        },
      }),
      h("span", { class: "sheet-desc-label" }, text),
    ]);
  }
  const controls = [];
  if (
    (animationFormats.has(format) || format === "sheet") &&
    frames?.some((frame) => validDuration(frame.delayMs))
  ) {
    controls.push(checkbox("sourceTiming", "保留原始帧时长"));
  }
  if (format === "sheet") controls.push(checkbox("godot", "Godot SpriteFrames"));
  return controls.length ? h("div", { class: "sheet-settings-panel" }, controls) : null;
}

/** Capture selected-frame order and timing when the download starts. */
export function captureLocalExportOptions(format, frames, fps, loop) {
  const durations =
    options.sourceTiming && frames.some((frame) => validDuration(frame.delayMs))
      ? frames.map((frame) => (validDuration(frame.delayMs) ? frame.delayMs : null))
      : null;
  return { durations, godot: format === "sheet" && options.godot, fps, loop };
}

/** Derive absolute positions and durations in the target encoder's time units. */
export function exportTimeline(durations, fallback, unitsPerMillisecond = 1, round = false) {
  if (!durations) return null;
  let position = 0;
  return durations.map((delay) => {
    const value = validDuration(delay) ? delay * unitsPerMillisecond : fallback;
    const duration = round ? Math.max(1, Math.round(value)) : value;
    const frame = { position, duration };
    position += duration;
    return frame;
  });
}

/** Preserve the final MP4 sample duration when the legacy muxer repeats its previous delta. */
export function finishVariableMp4Track(track) {
  const table = track.timeToSampleTable;
  const lastRun = table.at(-1);
  const sampleDelta = track.lastSample?.timescaleUnitsToNextSample;
  if (!lastRun || sampleDelta === undefined || lastRun.sampleDelta === sampleDelta) return;
  if (lastRun.sampleCount === 1) {
    lastRun.sampleDelta = sampleDelta;
  } else {
    lastRun.sampleCount--;
    table.push({ sampleCount: 1, sampleDelta });
  }
}

/** Reuse the local descriptor builder with the existing exporter’s final atlas geometry. */
export async function godotAtlasWriter(options) {
  if (!options?.godot) return null;
  const { buildSpriteSheetDescriptors } = await import("../assets/local-independent-atlas.js");
  return (zip, stem, layoutPage, cellW, cellH, sourceW, sourceH, trimBoxes) => {
    const [resource] = buildSpriteSheetDescriptors({
      layoutPage,
      sheetImageName: `${stem}.png`,
      cellW,
      cellH,
      sourceW,
      sourceH,
      trimBoxes,
      formats: { tres: true },
      animationName: stem,
      fps: options.fps,
      durations: options.durations,
      loop: options.loop,
    });
    zip.file(`${stem}.tres`, resource.text);
  };
}

/** Adjust the archive's SCML plan while preserving its sprite and timeline references. */
export function applyScmlTimings(plan, durations, interval) {
  const timeline = exportTimeline(durations, interval, 1, true);
  if (!timeline?.length || plan.frames.length !== timeline.length) return plan;
  const last = timeline.at(-1);
  const move = (key) => ({
    ...key,
    timeMs: timeline[Math.round(key.timeMs / interval)]?.position ?? key.timeMs,
  });
  return {
    ...plan,
    lengthMs: last.position + last.duration,
    frames: plan.frames.map(move),
    timelines: plan.timelines.map((track) => ({ ...track, keys: track.keys.map(move) })),
  };
}
