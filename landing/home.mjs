const english = document.documentElement.lang === "en";
const phases = english
  ? ["Ready", "Windup", "Sweep", "Spin", "Upswing", "Recovery"]
  : ["准备", "起手", "横扫", "回旋", "上挑", "落势"];
// Hold the anticipation and landing longer than the cuts.
const durations = [420, 210, 120, 260, 155, 380];
const $ = (selector) => document.querySelector(selector);
const track = $(".track");
const thumbnails = [...track.querySelectorAll("button")];
const control = $("#play");
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const desktop = matchMedia("(min-width: 741px)");
const art = $("#source-frame");
const frames = thumbnails.map(button => button.querySelector("image").getAttribute("href"));
let current = 3, timer, state = "paused";
let visible = false, autoReady = false, autoAllowed = true, playback;
function status(next) {
  state = next;
  const [text, label] = english ? next === "playing" ? ["Ⅱ Pause", "Pause animation"]
    : next === "loading" ? ["… Loading", "Cancel loading animation"] : ["▷ Play", "Play animation"]
    : next === "playing" ? ["Ⅱ 暂停", "暂停动作演示"]
    : next === "loading" ? ["… 载入", "取消载入动作"] : ["▷ 播放", "播放动作演示"];
  control.textContent = text;
  control.setAttribute("aria-label", label);
}
function render(frame) {
  current = frame;
  art.setAttribute("href", frames[frame]);
  $("#hud-frame").textContent = `FRAME 0${frame + 1} / 06`;
  $("#hud-name").textContent = phases[frame];
  thumbnails.forEach((button, i) => button.setAttribute("aria-pressed", String(i === frame)));
}
// Scrolling away suspends a run; an explicit pause or frame pick ends it.
function suspend() {
  clearTimeout(timer);
  if (state !== "paused") status("paused");
}
function pause() {
  autoAllowed = false;
  playback = undefined;
  suspend();
}
function step(run) {
  render(run.frame);
  timer = setTimeout(() => {
    if (document.hidden || !visible) return suspend();
    run.frame = (run.frame + 1) % frames.length;
    if (run.automatic && run.frame === 0) {
      pause();
      render(3);
      return;
    }
    step(run);
  }, durations[run.frame]);
}
async function resume(run) {
  $("#motion-error").hidden = true;
  status("loading");
  try {
    await Promise.all(frames.map(src => {
      const image = new Image();
      image.src = src;
      return image.decode();
    }));
  } catch {
    if (playback !== run) return;
    pause();
    const error = $("#motion-error");
    error.textContent = english ? "Animation unavailable. Select a keyframe to preview it."
      : "动作暂未载入，仍可点选关键帧。";
    error.hidden = false;
    return;
  }
  if (playback !== run || state !== "loading") return;
  if (document.hidden || !visible) return suspend();
  status("playing");
  step(run);
}
function syncPlayback() {
  const canAuto = desktop.matches && !reduced.matches && !navigator.connection?.saveData;
  if (playback?.automatic && !canAuto) return pause();
  if (!visible || document.hidden) return suspend();
  if (autoReady && autoAllowed && canAuto) {
    autoAllowed = false;
    playback = { automatic: true, frame: 0 };
  }
  if (playback && state === "paused") void resume(playback);
}
function play() {
  // The "demo" anchor can be clicked before the stage scrolls into view.
  autoAllowed = false;
  playback ??= { automatic: false, frame: current };
  syncPlayback();
}
track.addEventListener("click", (event) => {
  const button = event.target.closest("[data-frame]");
  if (button) { pause(); render(Number(button.dataset.frame)); }
});
control.addEventListener("click", () => state === "paused" ? play() : pause());
$("#demo").addEventListener("click", play);
function transparency(on) {
  $("#scene").setAttribute("aria-pressed", String(!on));
  $("#transparency").setAttribute("aria-pressed", String(on));
  $("#transparency-grid").setAttribute("visibility", on ? "visible" : "hidden");
}
$("#scene").addEventListener("click", () => transparency(false));
$("#transparency").addEventListener("click", () => transparency(true));
document.addEventListener("visibilitychange", syncPlayback);
reduced.addEventListener?.("change", syncPlayback);
desktop.addEventListener?.("change", syncPlayback);
navigator.connection?.addEventListener?.("change", syncPlayback);
if ("IntersectionObserver" in window) {
  new IntersectionObserver((entries) => {
    const entry = entries[entries.length - 1];
    visible = entry.isIntersecting && entry.intersectionRatio > 0;
    syncPlayback();
  }, { threshold: [0, 0.001] }).observe(art);
} else {
  const measure = () => {
    const rect = art.getBoundingClientRect();
    visible = rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth;
    syncPlayback();
  };
  addEventListener("scroll", measure, { passive: true });
  addEventListener("resize", measure);
  measure();
}
const auto = () => { autoReady = true; syncPlayback(); };
if ("requestIdleCallback" in window) requestIdleCallback(auto, {timeout: 1800});
else setTimeout(auto, 1000);
