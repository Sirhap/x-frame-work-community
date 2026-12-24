import { findOrganizerLoopInWorker } from "./organizer-loop-client.mjs";
import { bindNumberScrub } from "./number-scrub.mjs";

/** Both organizer players use the same interval scale and duration precision. */
export function organizerDuration(count, speed) {
  const seconds = count * (550 - speed) / 1000;
  if (seconds >= 60) {
    const rounded = Math.round(seconds);
    return `${Math.floor(rounded / 60)}m ${rounded % 60}s`;
  }
  return `${seconds.toFixed(seconds < 1 ? 2 : Number(!Number.isInteger(seconds)))}s`;
}

/** Keep selection and workset membership independent: only an explicit trim changes membership. */
export function openLoopFinder(root, frames, { highlight, trim, signal }) {
  const dialog = document.createElement("dialog");
  dialog.className = "fp-loop-results";
  dialog.setAttribute("aria-label", "寻找循环帧");
  dialog.innerHTML = `
    <header>寻找循环帧<button type="button" aria-label="关闭窗口" class="fp-icon-close"></button></header>
    <form novalidate>
      <section>
        <fieldset>
          <legend>循环偏好</legend>
          <div class="loop-tabs">
            <label><input type="radio" name="preference" value="auto" checked>自动</label>
            <label><input type="radio" name="preference" value="short">短动画优先</label>
            <label><input type="radio" name="preference" value="long">长动画优先</label>
          </div>
        </fieldset>
        <fieldset>
          <legend>起始帧</legend>
          <label><input type="radio" name="start" value="auto" checked>自动</label>
          <label><input type="radio" name="start" value="manual">指定</label>
          <div class="loop-offset" hidden>第
            <span class="fp-drag-input-hint" data-min="1" data-max="${frames.length}" data-step="1">
              <input type="number" aria-label="起始帧序号" min="1" max="${frames.length}" value="1">
            </span>帧
          </div>
        </fieldset>
      </section>
      <section hidden class="loop-results-body">
        <output aria-live="polite"></output>
        <progress></progress>
        <div class="loop-preview" hidden>
          <div class="loop-candidates" role="group" aria-label="循环候选"></div>
          <div class="loop-player">
            <strong>循环帧预览</strong><span class="loop-duration"></span>
            <div class="loop-stage">
              <div class="loop-outline"><canvas aria-label="循环预览"></canvas></div>
            </div>
            <div class="loop-controls">
              <button type="button" data-action="prev" aria-label="上一帧">◀</button>第
              <input type="number" aria-label="循环帧序号" min="1" value="1">
              <span class="loop-total"></span>
              <button type="button" data-action="next" aria-label="下一帧">▶</button>
              <input type="range" aria-label="循环预览帧" min="1" value="1">
              <button type="button" data-action="play" aria-label="播放"></button>
            </div>
            <label>播放速度: <span>慢</span><input type="range" aria-label="循环速度" min="50" max="500" value="275"><span>快</span></label>
          </div>
        </div>
      </section>
      <footer>
        <button type="button" data-action="close">取消</button>
        <button type="submit">开始搜索</button>
        <button type="button" data-action="trim" hidden>裁剪到循环区间</button>
      </footer>
    </form>`;
  const form = dialog.querySelector("form");
  const [settings, results] = form.querySelectorAll("section");
  const field = form.querySelector(".loop-offset");
  const offset = field.querySelector("input");
  const status = form.querySelector("output");
  const progress = form.querySelector("progress");
  const preview = form.querySelector(".loop-preview");
  const choices = preview.querySelector(".loop-candidates");
  const canvas = preview.querySelector("canvas");
  const [frameField, seek, speed] = preview.querySelectorAll("input");
  const action = (name) => form.querySelector(`[data-action="${name}"]`);
  const play = action("play");
  const close = action("close");
  let timer;
  let selected;
  let search;
  const setTrack = (input) => {
    const ratio = (Number(input.value) - Number(input.min)) / (Number(input.max) - Number(input.min) || 1);
    input.style.setProperty("--filled", `${100 * ratio}%`);
  };
  function updateSpeed() {
    setTrack(speed);
    preview.querySelector(".loop-duration").textContent =
      `· ${organizerDuration(selected.frameUids.length, Number(speed.value))}`;
  }
  const cancelled = () => search?.signal.aborted || !dialog.open || !dialog.isConnected;
  function stop() {
    clearInterval(timer);
    timer = null;
    play.setAttribute("aria-label", "播放");
  }
  function render(position) {
    const count = selected.frameUids.length;
    const index = (position + count) % count;
    frameField.value = seek.value = String(index + 1);
    setTrack(seek);
    const image = frames[selected.startIdx + index].canvas;
    if (canvas.width !== image.width || canvas.height !== image.height) {
      canvas.width = image.width;
      canvas.height = image.height;
    }
    const context = canvas.getContext("2d");
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0);
  }
  function start() {
    stop();
    play.setAttribute("aria-label", "暂停");
    timer = setInterval(() => render(Number(seek.value)), 550 - Number(speed.value));
  }
  function jump(position) {
    stop();
    render(position);
  }
  play.onclick = () => timer ? stop() : start();
  action("prev").onclick = () => jump(Number(seek.value) - 2);
  action("next").onclick = () => jump(Number(seek.value));
  seek.oninput = () => jump(Number(seek.value) - 1);
  frameField.oninput = () => {
    if (!frameField.value) return;
    const value = Math.max(1, Math.min(selected.frameUids.length, Math.trunc(Number(frameField.value))));
    if (value !== Number(seek.value)) jump(value - 1);
    else frameField.value = seek.value;
  };
  frameField.onblur = () => { frameField.value = seek.value; };
  speed.oninput = () => { updateSpeed(); if (timer) start(); };
  action("trim").onclick = () => {
    trim(new Set(selected.frameUids));
    dialog.close();
  };
  const dispose = () => {
    search?.abort();
    dialog.close();
  };
  signal.addEventListener("abort", dispose, { once: true });
  // Escape also clears the grid selection. The explicit Close button keeps the candidate highlighted.
  dialog.oncancel = () => {
    search?.abort();
    highlight(new Set());
  };
  dialog.onclose = () => {
    search?.abort();
    stop();
    signal.removeEventListener("abort", dispose);
    dialog.remove();
  };
  dialog.querySelector("header button").onclick = dispose;
  close.onclick = () => {
    if (settings.hidden && !progress.hidden) search?.abort();
    else dispose();
  };
  form.onchange = () => { field.hidden = form.elements.start.value !== "manual"; };
  function clampOffset() {
    offset.value = String(Math.max(1, Math.min(frames.length, parseInt(offset.value, 10) || 1)));
  }
  offset.onblur = clampOffset;
  bindNumberScrub(offset.parentElement, offset, {
    read: () => Number(offset.value), change: clampOffset, commit: clampOffset,
  });
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (settings.hidden) return;
    clampOffset();
    const options = { preference: form.elements.preference.value };
    if (!field.hidden) options.startFrame = Number(offset.value) - 1;
    settings.hidden = form.querySelector('[type="submit"]').hidden = true;
    search = new AbortController();
    results.hidden = progress.hidden = false;
    progress.removeAttribute("value");
    status.textContent = "正在寻找循环帧…";
    try {
      const { candidates } = await findOrganizerLoopInWorker(frames, options, {
        signal: search.signal,
        onProgress(done, total) {
          progress.max = total;
          progress.value = done;
          const stage = Math.floor(total / 3);
          status.textContent = done <= stage ? `正在解码帧 ${done}/${stage}`
            : done <= 2 * stage ? `正在比较帧 ${done - stage}/${stage}` : "正在分析循环…";
        },
      });
      if (cancelled()) return;
      if (!candidates.length) {
        status.textContent = "未找到循环候选\n尝试切换循环偏好模式，或检查素材是否包含完整循环";
        return;
      }
      status.hidden = true;
      dialog.classList.add("loop-results-wide");
      preview.hidden = action("trim").hidden = false;
      function showCandidate(candidate, card) {
        choices.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
        card.setAttribute("aria-pressed", "true");
        selected = candidate;
        highlight(new Set(selected.frameUids));
        frameField.max = seek.max = String(selected.frameUids.length);
        preview.querySelector(".loop-total").textContent = `/${seek.max}帧`;
        const image = frames[selected.startIdx].canvas;
        canvas.parentElement.style.setProperty("--ratio", String(image.width / image.height));
        updateSpeed();
        render(0);
        start();
      }
      for (const candidate of candidates) {
        const card = document.createElement("button");
        card.type = "button";
        card.setAttribute("aria-pressed", "false");
        card.innerHTML = `<strong>周期 ${candidate.period} 帧</strong>
          <span class="${candidate.smoothness < 0.8 ? "loop-low" : ""}">平滑度 ${Math.round(candidate.smoothness * 100)}%</span>
          <span>覆盖率 ${Math.round(candidate.coverage * 100)}%</span>
          <span>范围 ${candidate.startIdx + 1}–${candidate.endIdx + 1} 帧</span>`;
        card.onclick = () => showCandidate(candidate, card);
        choices.append(card);
      }
      showCandidate(candidates[0], choices.firstElementChild);
    } catch (error) {
      if (!cancelled()) status.textContent = `查找失败：${error.message}`;
    } finally {
      progress.hidden = true;
      if (search.signal.aborted && dialog.open) {
        results.hidden = true;
        settings.hidden = form.querySelector('[type="submit"]').hidden = false;
      } else close.textContent = "关闭";
    }
  };
  root.append(dialog);
  dialog.showModal();
}
