import { bindNumberScrub } from "./number-scrub.mjs";

const dragGap = 0.1;

function timecode(seconds) {
  const ticks = Math.round(seconds * 100);
  const minutes = String(Math.floor(ticks / 6000)).padStart(2, "0");
  return minutes + ":" + ((ticks % 6000) / 100).toFixed(2).padStart(5, "0");
}

/** Accept seconds or mm:ss.ss, without rounding a decoded duration to display precision. */
function readTime(input) {
  const raw = input.value.trim();
  if (input.dataset.seconds !== undefined && timecode(Number(input.dataset.seconds)) === raw) {
    return Number(input.dataset.seconds);
  }
  const match = /^(?:(\d+):)?(\d+(?:\.\d*)?|\.\d+)$/.exec(raw);
  if (!match) return NaN;
  return Number(match[1] || 0) * 60 + Number(match[2]);
}

function writeTime(input, value) {
  input.dataset.seconds = String(value);
  input.value = timecode(value);
}

/** Dragging a handle uses the track scale. Dragging a time field scrubs by 50 ms per pixel. */
function bindEndpoint(input, thumb, track, readRange, setTime) {
  const first = input.name === "start";
  function move(seconds) {
    const { start, end, duration } = readRange();
    if (!(duration > 0) || !Number.isFinite(start) || !Number.isFinite(end)) return;
    const value = first
      ? Math.max(0, Math.min(seconds, end - dragGap))
      : Math.min(duration, Math.max(seconds, start + dragGap));
    setTime(input, value === duration ? duration : Math.round(value * 100) / 100);
  }

  thumb.onpointerdown = (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    thumb.setPointerCapture(event.pointerId);
  };
  thumb.onpointermove = (event) => {
    if (!thumb.hasPointerCapture(event.pointerId)) return;
    const rect = track.getBoundingClientRect();
    if (rect.width > 0) move(((event.clientX - rect.left) / rect.width) * readRange().duration);
  };
  thumb.onkeydown = (event) => {
    const { start, end, duration } = readRange();
    const current = first ? start : end;
    const step = event.shiftKey ? 0.1 : 0.01;
    const destinations = {
      Home: 0,
      End: duration,
      ArrowLeft: current - step,
      ArrowDown: current - step,
      ArrowRight: current + step,
      ArrowUp: current + step,
    };
    if (!Object.hasOwn(destinations, event.key)) return;
    event.preventDefault();
    move(destinations[event.key]);
  };

  let downX, initialTime, moved;
  input.onpointerdown = (event) => {
    if (!event.isPrimary || event.button !== 0 || input === document.activeElement) return;
    const range = readRange();
    if (!(range.duration > 0)) return;
    event.preventDefault();
    downX = event.clientX;
    initialTime = first ? range.start : range.end;
    moved = false;
    input.setPointerCapture(event.pointerId);
  };
  input.onpointermove = (event) => {
    if (!input.hasPointerCapture(event.pointerId)) return;
    const shift = event.clientX - downX;
    if (!moved && Math.abs(shift) < 3) return;
    moved = true;
    move(initialTime + shift * 0.05);
  };
  input.onpointerup = (event) => {
    if (input.hasPointerCapture(event.pointerId) && !moved) {
      input.focus();
      input.select();
    }
  };
}

/** Show an optional native preview. Files without browser preview support can still use the extractor. */
export function chooseVideoOptions(root, file, signal, { inline = false } = {}) {
  signal.throwIfAborted();
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "fp-video-range";
    dialog.setAttribute("aria-label", "视频取帧");
    // Both the empty picker and a confirmed sheet give way to the preview.
    // Appending and comparison are modal even when a folded intake is present.
    const upload = inline && root.querySelector(".upload-area, .step1-grid-confirm .step1-grid-reselect");
    const host = upload ? upload.closest(".step-content") : null;
    const replacing = host?.querySelector(".step1-grid-confirm");
    const saveMenu = replacing && root.querySelector(".save-project-dropdown");
    const saveButton = saveMenu?.querySelector(".save-project-trigger");
    dialog.classList.toggle("fp-video-inline", Boolean(upload));
    dialog.innerHTML = `<form method="dialog">
      <div class="step1-grid intake-layout">
        <div class="step1-grid-preview">
          <div class="fp-video-stage">
            <video aria-label="视频区间预览" muted playsinline preload="auto"></video>
            <div class="fp-canvas-frame-inner">${["tl", "tr", "bl", "br"].map(corner =>
              `<i class="fp-canvas-frame-corner fp-canvas-frame-corner-${corner}"></i>`).join("")}</div>
            <button type="button" data-center aria-label="播放视频" disabled>▶</button>
          </div>
          <div class="fp-video-controls">
            <button type="button" data-play class="preview-play-btn" aria-label="播放选区" disabled>▶</button>
            <span data-current>00:00.00</span>
            <input type="range" data-seek aria-label="预览进度" min="0" step="0.01" value="0" disabled>
            <span data-duration>00:00.00</span>
            <label><input type="checkbox" name="loop" checked>循环</label>
          </div>
        </div>
        <div class="step1-grid-config">
          <div class="intake-settings">
            <div class="step1-config-header">
              <div class="info-meta-row">
                <strong>源视频</strong>
                <button type="button" class="step1-grid-reselect">${upload ? "重新选择" : "取消"}</button>
              </div>
              <span class="info-filename"></span>
              <span class="info-meta-text"></span>
            </div>
            <p role="status">正在读取视频时长…</p>
            <div class="fp-video-section">
              <div class="section-label">时间轴</div>
              <div class="fp-video-times">
                <div class="fp-drag-input-hint"><input aria-label="起点（秒）" type="text" name="start" value="00:00.00" required></div>
                <div class="fp-drag-input-hint"><input aria-label="终点（秒）" type="text" name="end" placeholder="视频末尾"></div>
              </div>
              <div data-timeline hidden>
                <div role="group" aria-label="时间轴" class="fp-video-track">
                  <div data-range></div>
                  <span role="slider" aria-label="起始" tabindex="0"></span>
                  <span role="slider" aria-label="结束" tabindex="0"></span>
                </div>
                <div class="fp-video-meta"><span>起始</span><output></output><span>结束</span></div>
              </div>
            </div>
            <div class="fp-video-fps">
              <div class="section-label-row"><span class="section-label">帧率</span> 每秒从视频中提取多少张画面</div>
              <div class="fp-video-controls">
                1 <input type="range" name="rate" aria-label="每秒提取张数" min="1" max="60" value="20"> 60
                <div class="fp-drag-input-hint" data-min="1" data-max="60" data-step="1">
                  <input aria-label="帧率" type="number" name="fps" min="1" max="60" value="20" required>
                </div>帧/秒
              </div>
              <div class="fp-video-estimate">预估帧数 <strong>0</strong> 帧</div>
            </div>
          </div>
          <div class="step-actions fp-video-submit">
            <button type="submit" class="btn-primary btn-standard" aria-label="开始取帧">开始提取</button>
          </div>
        </div>
      </div>
    </form>`;
    const form = dialog.querySelector("form");
    const { fps, rate, start, end, loop } = form.elements;
    const filename = form.querySelector(".info-filename");
    filename.textContent = filename.title = file.name;
    const estimate = form.querySelector(".fp-video-estimate strong");
    const center = form.querySelector("[data-center]");
    const seekBar = form.querySelector("[data-seek]");
    const current = form.querySelector("[data-current]");
    const length = form.querySelector("[data-duration]");
    const video = form.querySelector("video");
    const play = form.querySelector("[data-play]");
    const track = form.querySelector(".fp-video-track");
    const range = track.querySelector("[data-range]");
    const thumbs = track.querySelectorAll('[role="slider"]');
    const status = form.querySelector('[role="status"]');
    const output = form.querySelector("output");
    const url = URL.createObjectURL(file);
    let duration = 0;
    let options = null;
    let frameRequest = 0;

    function readRange() {
      return {
        start: readTime(start),
        end: end.value === "" ? duration : readTime(end),
        duration,
      };
    }
    function pause() {
      cancelAnimationFrame(frameRequest);
      video.pause();
      play.textContent = "▶";
      play.setAttribute("aria-label", "播放选区");
      center.hidden = false;
    }
    function syncPosition() {
      current.textContent = timecode(video.currentTime);
      seekBar.value = video.currentTime;
      paintProgress(seekBar);
    }
    function paintProgress(input) {
      const portion = (input.valueAsNumber - Number(input.min)) / (Number(input.max) - Number(input.min));
      input.style.setProperty("--progress", (100 * portion) + "%");
    }
    function refreshEstimate() {
      paintProgress(rate);
      const { start: from, end: to } = readRange();
      estimate.textContent = fps.validity.valid && to > from ? Math.floor((to - from) * fps.valueAsNumber) : "0";
    }
    fps.oninput = () => {
      if (fps.validity.valid) rate.value = fps.value;
      refreshEstimate();
    };
    fps.onblur = () => {
      const whole = Math.trunc(fps.valueAsNumber || 1);
      fps.value = String(Math.max(1, Math.min(60, whole)));
      fps.oninput();
    };
    rate.oninput = () => {
      fps.value = rate.value;
      refreshEstimate();
    };
    bindNumberScrub(fps.parentElement, fps, {
      read: () => rate.valueAsNumber,
      change: fps.oninput,
      commit: refreshEstimate,
    });
    video.ontimeupdate = syncPosition;
    seekBar.oninput = () => {
      pause();
      video.currentTime = seekBar.valueAsNumber;
      syncPosition();
    };
    center.onclick = () => play.click();
    video.onclick = () => play.click();
    function refresh(changed) {
      pause();
      const { start: from, end: to } = readRange();
      start.setCustomValidity(!Number.isFinite(from) || (duration && from >= duration) ? "请输入有效的起点" : "");
      end.setCustomValidity(!Number.isFinite(to) || (to > duration && duration > 0) ? "请输入有效的终点" :
        (end.value || duration) && to <= from ? "终点必须晚于起点" : "");
      refreshEstimate();
      if (!duration || video.error) return;
      center.disabled = play.disabled = !start.validity.valid || !end.validity.valid;
      output.value = play.disabled ? "请选择有效区间" : "片段时长 " + timecode(to - from);
      if (play.disabled) return;
      range.style.left = (from / duration) * 100 + "%";
      range.style.right = (1 - to / duration) * 100 + "%";
      for (const [index, thumb] of thumbs.entries()) {
        const value = index === 0 ? from : to;
        thumb.style.left = (value / duration) * 100 + "%";
        thumb.setAttribute("aria-valuemin", index === 0 ? 0 : from);
        thumb.setAttribute("aria-valuemax", index === 0 ? to : duration);
        thumb.setAttribute("aria-valuenow", value);
        thumb.setAttribute("aria-valuetext", timecode(value));
      }
      const seek = changed === end ? to : from;
      if (seek !== video.currentTime) video.currentTime = seek;
      syncPosition();
    }
    function setTime(input, value) {
      writeTime(input, value);
      refresh(input);
    }
    bindEndpoint(start, thumbs[0], track, readRange, setTime);
    bindEndpoint(end, thumbs[1], track, readRange, setTime);
    // Keep uncommitted text out of the saved endpoints. Returning to a valid value
    // must also clear the opposite field's validity and seek back to the restored time.
    writeTime(start, 0);
    for (const input of [start, end]) {
      input.oninput = () => refresh(input);
      input.onblur = () => {
        const { start: from, end: to } = readRange();
        if (input.value && input.validity.valid && (!duration || from < to)) {
          writeTime(input, readTime(input));
        } else if (input.dataset.seconds !== undefined) {
          setTime(input, Number(input.dataset.seconds));
        }
      };
    }
    for (const input of [fps, start, end]) {
      input.onkeydown = (event) => {
        if (event.key !== "Enter" || event.isComposing) return;
        event.preventDefault();
        input.blur();
      };
    }
    video.onloadedmetadata = () => {
      if (!Number.isFinite(video.duration) || video.duration <= 0) {
        status.textContent = "无法读取时长，仍可手动指定取帧区间。";
        return;
      }
      duration = video.duration;
      seekBar.max = duration;
      seekBar.disabled = false;
      length.textContent = timecode(duration);
      form.querySelector(".info-meta-text").textContent = `${video.videoWidth}×${video.videoHeight} · ${timecode(duration)}`;
      form.querySelector(".fp-video-stage").style.setProperty("--video-aspect", video.videoWidth / video.videoHeight);
      status.hidden = true;
      form.querySelector("[data-timeline]").hidden = false;
      if (!end.value) writeTime(end, duration);
      refresh();
    };
    video.onerror = () => {
      pause();
      center.disabled = play.disabled = seekBar.disabled = true;
      video.hidden = true;
      status.hidden = false;
      status.textContent = "浏览器无法预览此视频，仍可尝试取帧。";
    };
    play.onclick = async () => {
      if (!video.paused) return pause();
      const { start: from, end: to } = readRange();
      if (video.currentTime < from || video.currentTime >= to) video.currentTime = from;
      try {
        await video.play();
      } catch (error) {
        if (error.name === "AbortError" || !dialog.open) return;
        status.hidden = false;
        status.textContent = "无法播放预览，" + error.message;
        return;
      }
      if (!dialog.open || video.paused) return;
      play.textContent = "Ⅱ";
      play.setAttribute("aria-label", "暂停预览");
      center.hidden = true;
      function update() {
        if (video.currentTime >= to || video.ended) {
          if (!loop.checked) {
            pause();
            video.currentTime = to;
            syncPosition();
            return;
          }
          video.currentTime = from;
          if (video.paused) return void play.onclick();
        }
        syncPosition();
        frameRequest = requestAnimationFrame(update);
      }
      update();
    };
    // Stop the animation loop as well as the video. Returning to the workspace
    // keeps the selected time range and position, but never autoplays footage.
    const onVisibilityChange = () => {
      if (document.hidden) pause();
    };
    const abort = () => dialog.close();
    // A completed intake can be collapsed, or its entire workspace replaced by
    // another step. Removing a dialog from the DOM does not fire its close event.
    let removal;
    if (host?.parentElement?.classList.contains("step-completed")) {
      removal = new MutationObserver(() => {
        if (!root.contains(dialog)) abort();
      });
      removal.observe(host.parentElement, { childList: true });
      removal.observe(root, { childList: true });
    }
    const escape = (event) => {
      if (event.key === "Escape" && !event.defaultPrevented && !root.inert && !root.querySelector("dialog:modal")) abort();
    };
    dialog.addEventListener(
      "close",
      () => {
        removal?.disconnect();
        signal.removeEventListener("abort", abort);
        document.removeEventListener("keydown", escape);
        document.removeEventListener("visibilitychange", onVisibilityChange);
        root.removeEventListener("fp-workspace-hidden", pause);
        pause();
        video.onerror = video.onloadedmetadata = null;
        video.removeAttribute("src");
        video.load();
        URL.revokeObjectURL(url);
        dialog.remove();
        // A second video may already be open by the time this close event fires.
        if (saveMenu && !host.querySelector(".fp-video-inline[open]")) {
          saveMenu.inert = false;
          saveButton?.classList.remove("save-project-trigger-disabled");
        }
        if (upload && !options && !signal.aborted && !root.inert) upload.focus({ preventScroll: true });
        resolve(options);
      },
      { once: true },
    );
    form.querySelector(".step1-grid-reselect").onclick = () => {
      pause();
      if (upload) upload.click();
      else abort();
    };
    form.onsubmit = (event) => {
      event.preventDefault();
      const interval = readRange();
      options = {
        fps: fps.valueAsNumber,
        startTime: interval.start,
        endTime: !end.value || interval.end === duration ? undefined : interval.end,
      };
      dialog.close();
    };
    if (host) {
      if (saveMenu) {
        saveMenu.inert = true;
        saveButton?.classList.add("save-project-trigger-disabled");
      }
      host.append(dialog);
      dialog.show();
      dialog.focus({ preventScroll: true });
      document.addEventListener("keydown", escape);
    } else {
      root.appendChild(dialog);
      dialog.showModal();
    }
    root.addEventListener("fp-workspace-hidden", pause);
    document.addEventListener("visibilitychange", onVisibilityChange);
    signal.addEventListener("abort", abort, { once: true });
    video.src = url;
  });
}
