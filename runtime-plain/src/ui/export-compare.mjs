import { loadWorkspaceMedia } from "../../../runtime/runtime/workspace-media-intake.mjs";
import { waitForMedia } from "../../../runtime/runtime/video-frame-intake.mjs";
import { isVideoFile } from "../../../runtime/runtime/media-intake.mjs";
import { releaseCanvas } from "../../../runtime/runtime/canvas-resize.mjs";
import { chooseVideoOptions } from "./video-range-dialog.mjs";
import { scrubExportNumber } from "./export-number.mjs";

function node(tag, className, text = "") {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  if (tag === "button") el.type = "button";
  return el;
}

function number(name, min, max, value, change) {
  const input = node("input", "");
  input.type = "number";
  input.min = min;
  input.max = max;
  input.value = value;
  input.setAttribute("aria-label", name);
  input.oninput = () => {
    if (Number.isFinite(input.valueAsNumber))
      change(Math.round(Math.max(min, Math.min(max, input.valueAsNumber))));
  };
  input.onchange = () => {
    input.value = Math.round(Math.max(min, Math.min(max, Number(input.value))));
  };
  input.onkeydown = (event) => {
    if (event.key === "Enter") input.blur();
  };
  return input;
}

function confirmSequence(panel, count) {
  const dialog = node("dialog", "fp-compare-confirm");
  dialog.innerHTML =
    '<form method="dialog"><p></p><button value="cancel">取消</button> <button value="ok">确定</button></form>';
  dialog.querySelector("p").textContent = "将压缩包中的 " + count + " 帧作为参考动画？";
  panel.append(dialog);
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.onclose = () => {
      dialog.remove();
      resolve(dialog.returnValue === "ok");
    };
  });
}

// MP4 comparison is a 30 Hz seekable timeline, not a request to extract all source frames.
const referenceFps = 30;
async function openReferenceVideo(file, signal, redraw) {
  const video = document.createElement("video");
  video.muted = video.playsInline = true;
  video.preload = "auto";
  const url = URL.createObjectURL(file);
  function dispose() {
    video.onseeked = null;
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
  try {
    await waitForMedia(video, "loadeddata", signal, () => {
      video.src = url;
    });
    if (!Number.isFinite(video.duration) || video.duration <= 0 || !video.videoWidth || !video.videoHeight)
      throw new Error("参考视频尺寸或时长无效");
    video.width = video.videoWidth;
    video.height = video.videoHeight;
    video.onseeked = redraw;
    return { video, count: Math.max(1, Math.round(video.duration * referenceFps)), dispose };
  } catch (reason) {
    dispose();
    throw reason;
  }
}

function referenceDelay(slot, index) {
  return slot.clip ? 1000 / referenceFps : slot.frames[index].duration || 350;
}

function sourceAt(slot) {
  if (!slot.clip) return slot.frames[slot.index]?.canvas;
  const video = slot.clip.video;
  const time = slot.index / referenceFps;
  if (Math.abs(video.currentTime - time) > 0.0001) video.currentTime = time;
  return video;
}

// Persist only view preferences. Media, names, selected frames and playback are session-local.
const compareKey = "framepacker.compare.v1";
function loadPreferences() {
  try {
    return JSON.parse(localStorage.getItem(compareKey)) ?? {};
  } catch {
    return {};
  }
}
function referenceStyle(saved, color) {
  return {
    color: typeof saved?.color === "string" && /^#[0-9a-f]{6}$/i.test(saved.color) ? saved.color : color,
    alpha: Number.isInteger(saved?.alpha) && saved.alpha >= 0 && saved.alpha <= 255 ? saved.alpha : 150,
    tinted: saved?.tinted !== false,
    transparent: saved?.transparent !== false,
  };
}

function release(slot) {
  slot.clip?.dispose();
  for (const frame of slot.frames) releaseCanvas(frame.canvas);
}

/**
 * The export card outlives its controls: changing the workset can even remove all controls.
 * Keep the decoded sources for that card only. Never store their pixels or URLs in preferences.
 */
export function createCompareSession(card) {
  const session = {};
  const observer = new MutationObserver(() => {
    if (card.isConnected) return;
    observer.disconnect();
    session.detach?.();
    for (const slot of [session.front, session.back]) if (slot) release(slot);
  });
  observer.observe(card.closest("#plain-page-body"), { childList: true });
  return session;
}

/** Keep comparison layers independent from the workset and from all downloaded pixels. */
export function mountExportCompare(panel, { frames, canvas, redraw, mainIndex, seek, delays, stop, session }) {
  const body = node("div", "fp-compare-body compare-panel-body");
  const error = node("div", "fp-compare-error");
  error.setAttribute("role", "alert");
  const nav = panel.parentElement.querySelector(".export-preview-nav");
  const speedRow = panel.parentElement.querySelector(".export-preview-speed-row");
  const prefs = session.alignment == null ? loadPreferences() : session;
  if (session.expanded) panel.classList.remove("compare-panel-collapsed");
  const toolbar = node("div", "fp-compare-toolbar");
  const overlay = node("button", "", "叠加");
  const sequence = node("button", "", "顺序");
  const align = node("button", "compare-align-trigger");
  align.setAttribute("aria-label", "参考画面对齐");
  const alignGrid = node("div", "compare-align-popover");
  alignGrid.hidden = true;
  let alignment =
    Number.isInteger(prefs.alignment) && prefs.alignment >= 0 && prefs.alignment < 9 ? prefs.alignment : 4;
  let sequential = Boolean(session.sequential);
  let active;
  let seqIndex = 0;
  let copy;
  let checkerboard;
  const main = { title: "主动画", count: frames.length };
  const reference = (title, side, color) => {
    const layer = node("canvas", "compare-overlay-canvas compare-overlay-canvas-" + side);
    canvas.parentElement.append(layer);
    const slot = session[side] ??= {
      title,
      frames: [],
      count: 0,
      index: 0,
      ...referenceStyle(prefs[side], color),
    };
    slot.layer = layer;
    if (slot.clip) slot.clip.video.onseeked = redraw;
    return slot;
  };
  const front = reference("前置", "front", "#ff0000");
  const back = reference("后置", "back", "#0000ff");
  const positions = [front, main, back];
  const references = [front, back];
  const populated = () => front.count || back.count;
  function savePreferences() {
    try {
      localStorage.setItem(
        compareKey,
        JSON.stringify({
          alignment,
          front: referenceStyle(front),
          back: referenceStyle(back),
        }),
      );
    } catch {
      // Private windows can block storage; keep the live controls functional.
    }
  }
  const controls = [];
  function pause() {
    for (const control of controls) control.pause();
  }
  function frameControls(title, count, index, move, delay) {
    const line = node("div", "fp-compare-frames");
    const prev = node("button", "", "◀"),
      next = node("button", "", "▶");
    const input = number(title + "帧号", 1, count, index() + 1, (value) => move(value - 1));
    const range = node("input", "");
    range.type = "range";
    range.min = 1;
    range.max = count;
    range.setAttribute("aria-label", title + "进度");
    range.oninput = () => move(Number(range.value) - 1);
    const play = node("button", "compare-frame-play", "▶");
    play.setAttribute("aria-label", "播放" + title);
    const sync = () => {
      input.value = range.value = String(index() + 1);
    };
    sync();
    prev.onclick = () => move((index() + count - 1) % count);
    next.onclick = () => move((index() + 1) % count);
    let timer;
    function pause() {
      clearTimeout(timer);
      timer = null;
      play.textContent = "▶";
      play.setAttribute("aria-label", "播放" + title);
    }
    function schedule() {
      timer = setTimeout(
        () => {
          if (!play.isConnected || !play.getClientRects().length) return pause();
          move((index() + 1) % count);
          schedule();
        },
        Math.max(10, delay(index()) || 350),
      );
    }
    play.onclick = () => {
      if (timer) return pause();
      play.replaceChildren(node("span", "play-icon-pause", "Ⅱ"));
      play.setAttribute("aria-label", "暂停" + title);
      schedule();
    };
    prev.disabled = next.disabled = play.disabled = range.disabled = count === 1;
    controls.push({ sync, pause });
    line.append(
      prev,
      "第",
      scrubExportNumber(input, "compare-frame-input"),
      node("span", "compare-frame-info", title === "顺序" ? "/ " + count + " 帧" : "帧"),
      next,
      range,
      play,
    );
    return line;
  }
  function seekSequence(index) {
    seqIndex = index;
    for (const slot of positions) {
      slot.tag?.classList.remove("compare-seq-tag-active");
      if (index >= slot.count) {
        index -= slot.count;
        continue;
      }
      active = slot;
      break;
    }
    for (const slot of positions) slot.tag.classList.toggle("compare-seq-tag-active", slot === active);
    if (active === main) seek(index);
    else {
      active.index = index;
      redraw();
    }
  }
  function setMode(mode) {
    stop();
    pause();
    sequential = mode && !!populated();
    seqIndex = 0;
    active = front.count ? front : main;
    render();
    if (sequential) seekSequence(0);
    else redraw();
  }
  overlay.onclick = () => setMode(false);
  sequence.onclick = () => setMode(true);
  align.onclick = () => {
    if (align.getAttribute("aria-disabled") === "true") {
      error.textContent = "画面尺寸一致，无需调整对齐方式";
      return;
    }
    alignGrid.hidden = !alignGrid.hidden;
    align.setAttribute("aria-expanded", String(!alignGrid.hidden));
  };
  function closeAlign(event) {
    if (event?.type === "pointerdown" && toolbar.contains(event.target)) return;
    alignGrid.hidden = true;
    align.setAttribute("aria-expanded", "false");
  }
  document.addEventListener("pointerdown", closeAlign);
  toolbar.onkeydown = (event) => {
    if (event.key === "Escape") closeAlign();
  };
  for (const [index, position] of [
    "左上",
    "上中",
    "右上",
    "左中",
    "居中",
    "右中",
    "左下",
    "下中",
    "右下",
  ].entries()) {
    const cell = node("button", "compare-align-cell");
    cell.setAttribute("aria-label", position);
    cell.onclick = () => {
      alignment = index;
      savePreferences();
      closeAlign();
      redraw();
    };
    align.append(node("span", "compare-align-dot"));
    alignGrid.append(cell);
  }
  toolbar.append(overlay, sequence, align, alignGrid);
  session.detach = () => {
    document.removeEventListener("pointerdown", closeAlign);
    pause();
    releaseCanvas(copy);
    session.expanded = !panel.classList.contains("compare-panel-collapsed");
    session.alignment = alignment;
    session.sequential = sequential;
    session.position = positions.indexOf(active);
    session.mainUid = frames[mainIndex()]?.uid;
    for (const slot of references) {
      slot.controller?.abort();
      if (slot.clip) slot.clip.video.onseeked = null;
      delete slot.controller;
      delete slot.layer;
      delete slot.tag;
    }
    delete session.detach;
  };
  function replace(slot, items, name, clip) {
    release(slot);
    slot.clip = clip;
    slot.count = clip?.count ?? items.length;
    slot.frames = items;
    slot.index = 0;
    slot.name = name;
    setMode(false);
  }
  async function read(slot, files) {
    if (!files.length) return;
    slot.controller?.abort();
    const controller = (slot.controller = new AbortController());
    const { signal } = controller;
    error.textContent = "";
    try {
      const [file] = files;
      if (files.length === 1 && (file.type === "video/mp4" || /\.mp4$/i.test(file.name))) {
        const clip = await openReferenceVideo(file, signal, redraw);
        if (signal.aborted || !panel.isConnected) clip.dispose();
        else replace(slot, [], file.name, clip);
        return;
      }
      const video = isVideoFile(files[0]) ? await chooseVideoOptions(panel, files[0], signal) : undefined;
      if (isVideoFile(files[0]) && !video) return;
      const result = await loadWorkspaceMedia(files, { signal, video });
      if (/\.zip$/i.test(files[0].name) && !(await confirmSequence(panel, result.frames.length))) {
        for (const item of result.frames) releaseCanvas(item.canvas);
        return;
      }
      if (!signal.aborted && panel.isConnected) replace(slot, result.frames, result.fileName);
      else for (const item of result.frames) releaseCanvas(item.canvas);
    } catch (reason) {
      if (!signal.aborted) error.textContent = "参考素材导入失败：" + reason.message;
    }
  }
  function row(slot) {
    const item = node("div", "compare-list-row");
    const content = node("div", "fp-compare-content");
    const info = node("div", "fp-compare-info");
    info.append(
      node("strong", "", slot.title),
      node("span", "compare-row-meta", slot.count ? slot.count + "帧" : "-"),
    );
    content.append(info);
    if (slot === main) {
      item.append(node("strong", "fp-compare-main", "主动画"));
    } else {
      const card = node("button", "compare-import-card");
      card.setAttribute("aria-label", "导入" + slot.title + "参考素材");
      const picker = node("input", "");
      picker.type = "file";
      picker.accept = "image/*,video/*,.zip,.apng";
      picker.multiple = true;
      picker.onchange = () => read(slot, [...picker.files]);
      card.onclick = () => picker.click();
      card.ondragover = (event) => event.preventDefault();
      card.ondrop = (event) => {
        event.preventDefault();
        event.stopPropagation();
        void read(slot, [...event.dataTransfer.files]);
      };
      const box = node("div", "fp-compare-card");
      box.append(card);
      if (slot.count) {
        const thumb = node("canvas", "");
        thumb.width = thumb.height = 52;
        const src = slot.clip?.video ?? slot.frames[0].canvas;
        const scale = Math.min(52 / src.width, 52 / src.height);
        thumb
          .getContext("2d")
          .drawImage(
            src,
            (52 - src.width * scale) / 2,
            (52 - src.height * scale) / 2,
            src.width * scale,
            src.height * scale,
          );
        card.append(thumb);
        const remove = node("button", "compare-import-remove", "×");
        remove.setAttribute("aria-label", "移除" + slot.title);
        remove.onclick = () => {
          slot.controller?.abort();
          replace(slot, [], "");
        };
        box.append(remove);
      } else card.append(node("span", "compare-import-empty", "+"));
      item.append(box);
      info.append(node("span", "compare-row-filename", slot.name || "-"));
      const options = node("div", "fp-compare-tint");
      function toggle(label, key) {
        const wrap = node("label", "");
        const input = node("input", "");
        input.type = "checkbox";
        input.checked = slot[key];
        input.onchange = () => {
          slot[key] = input.checked;
          updateVisibility();
          savePreferences();
          redraw();
        };
        wrap.append(input, node("span", "", label));
        return wrap;
      }
      const swatch = node("input", "");
      swatch.type = "color";
      swatch.setAttribute("aria-label", slot.title + "颜色");
      swatch.value = slot.color;
      const hex = node("input", "fp-compare-hex");
      hex.setAttribute("aria-label", slot.title + "色值");
      hex.value = slot.color.toUpperCase();
      hex.maxLength = 7;
      swatch.oninput = () => {
        slot.color = swatch.value;
        hex.value = slot.color.toUpperCase();
        savePreferences();
        redraw();
      };
      hex.onchange = () => {
        if (/^#[0-9a-f]{6}$/i.test(hex.value)) slot.color = swatch.value = hex.value;
        hex.value = slot.color.toUpperCase();
        savePreferences();
        redraw();
      };
      const alpha = number(slot.title + "透明度", 0, 255, slot.alpha, (value) => {
        slot.alpha = value;
        savePreferences();
        redraw();
      });
      const alphaField = scrubExportNumber(alpha);
      function updateVisibility() {
        swatch.hidden = hex.hidden = !slot.tinted;
        alphaField.hidden = !slot.transparent;
      }
      updateVisibility();
      options.append(toggle("颜色", "tinted"), swatch, hex, toggle("透明度", "transparent"), alphaField);
      content.append(options);
    }
    if (!sequential && slot.count) {
      const control =
        slot === main
          ? frameControls(slot.title, frames.length, mainIndex, seek, (index) => delays()[index])
          : frameControls(
              slot.title,
              slot.count,
              () => slot.index,
              (index) => {
                slot.index = index;
                redraw();
              },
              (index) => referenceDelay(slot, index),
            );
      content.append(control);
    }
    item.append(content);
    return item;
  }
  function render() {
    pause();
    controls.length = 0;
    closeAlign();
    body.replaceChildren();
    nav.style.display = populated() ? "none" : "";
    if (populated()) {
      overlay.setAttribute("aria-pressed", String(!sequential));
      sequence.setAttribute("aria-pressed", String(sequential));
      body.append(toolbar);
      if (sequential) {
        const seq = node("div", "compare-seq-row");
        const count = positions.reduce((sum, slot) => sum + slot.count, 0);
        for (const slot of positions) {
          slot.tag = node("span", "compare-seq-tag", slot.title);
          seq.append(slot.tag);
        }
        seq.append(
          frameControls(
            "顺序",
            count,
            () => seqIndex,
            seekSequence,
            () => (active === main ? delays()[mainIndex()] : referenceDelay(active, active.index)),
          ),
        );
        body.append(seq);
      }
      body.append(row(main));
    }
    body.append(row(front), row(back), error);
  }
  // Called after the ordinary main raster is painted. Compare never edits the underlying frames.
  function isActive() {
    return (
      !!populated() && !panel.classList.contains("compare-panel-collapsed") && panel.style.display !== "none"
    );
  }
  function fillCheckerboard(ctx, width, height) {
    if (!checkerboard) {
      const tile = node("canvas", "");
      tile.width = tile.height = 16;
      const paint = tile.getContext("2d");
      paint.fillStyle = "#fff";
      paint.fillRect(0, 0, 16, 16);
      paint.fillStyle = "#ccc";
      paint.fillRect(8, 0, 8, 8);
      paint.fillRect(0, 8, 8, 8);
      checkerboard = ctx.createPattern(tile, "repeat");
    }
    ctx.fillStyle = checkerboard;
    ctx.fillRect(0, 0, width, height);
  }

  function sync() {
    const enabled = isActive();
    nav.style.display = enabled ? "none" : "";
    const speedHost = enabled ? body.querySelector(".fp-compare-content") : nav.parentElement;
    if (speedRow.parentElement !== speedHost) {
      if (enabled) speedHost.append(speedRow);
      else nav.after(speedRow);
    }
    canvas.style.visibility = enabled && sequential && active !== main ? "hidden" : "";
    for (const slot of references)
      slot.layer.hidden = !enabled || !slot.count || (sequential && active !== slot);
    if (!enabled) return;
    for (const control of controls) control.sync();
    const sources = references.map(sourceAt);
    const outputW = Number(canvas.dataset.outputWidth) || canvas.width;
    const outputH = Number(canvas.dataset.outputHeight) || canvas.height;
    const locked = sources.every((src) => !src || (src.width === outputW && src.height === outputH));
    align.setAttribute("aria-disabled", String(locked));
    if (locked) {
      closeAlign();
      if (alignment !== 4) {
        alignment = 4;
        savePreferences();
      }
    }
    [...align.children].forEach((dot, i) => dot.classList.toggle("is-selected", i === alignment));
    // Align in logical output pixels, not against the already-downscaled main preview.
    const baseW = Math.max(outputW, ...sources.map((s) => s?.width || 0));
    const baseH = Math.max(outputH, ...sources.map((s) => s?.height || 0));
    const scale = Math.min(1, 512 / Math.max(baseW, baseH));
    const scaled = (n) => Math.max(1, Math.round(n * scale));
    const w = scaled(baseW);
    const h = scaled(baseH);
    const drawBox = (width, height) => {
      const dw = scaled(width),
        dh = scaled(height);
      return [
        Math.round(((w - dw) * (alignment % 3)) / 2),
        Math.round(((h - dh) * Math.floor(alignment / 3)) / 2),
        dw,
        dh,
      ];
    };
    if (outputW !== baseW || outputH !== baseH) {
      copy ??= node("canvas", "");
      if (copy.width !== canvas.width) copy.width = canvas.width;
      if (copy.height !== canvas.height) copy.height = canvas.height;
      const copyContext = copy.getContext("2d");
      copyContext.clearRect(0, 0, copy.width, copy.height);
      copyContext.drawImage(canvas, 0, 0);
      canvas.width = w;
      canvas.height = h;
      canvas.parentElement.style.width = Math.min(512, w) + "px";
      const ctx = canvas.getContext("2d");
      fillCheckerboard(ctx, w, h);
      ctx.drawImage(copy, ...drawBox(outputW, outputH));
    }
    [...alignGrid.children].forEach((cell, i) => cell.setAttribute("aria-pressed", String(alignment === i)));
    for (const [index, slot] of references.entries()) {
      const layer = slot.layer;
      if (layer.hidden) continue;
      const source = sources[index];
      if (source.seeking) continue;
      if (layer.width !== w) layer.width = w;
      if (layer.height !== h) layer.height = h;
      const ctx = layer.getContext("2d");
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(source, ...drawBox(source.width, source.height));
      if (slot.tinted) {
        ctx.save();
        ctx.globalCompositeOperation = "source-atop";
        ctx.globalAlpha = slot.alpha / 255;
        ctx.fillStyle = slot.color;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
      }
      layer.style.opacity = slot.transparent ? String(slot.alpha / 255) : "1";
    }
  }
  panel.append(body);
  if (sequential) {
    active = positions[session.position] ?? main;
    const preceding = positions.slice(0, positions.indexOf(active));
    seqIndex = preceding.reduce((sum, slot) => sum + slot.count, 0) +
      (active === main ? mainIndex() : active.index);
  }
  render();
  if (sequential) active.tag.classList.add("compare-seq-tag-active");
  return { sync, pause, active: isActive };
}
