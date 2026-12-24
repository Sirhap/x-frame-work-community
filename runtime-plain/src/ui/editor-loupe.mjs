/** Render just the lens footprint in stack order. Guides and checkerboards never enter the RGBA readout. */
export function drawLoupe(canvas, layers, point, factor, brush, gridEnabled) {
  const size = canvas.width;
  const center = size / 2;
  const scale = Math.max(1, factor);
  const span = size / scale;
  const x = Math.floor(point.x) + 0.5 - span / 2;
  const y = Math.floor(point.y) + 0.5 - span / 2;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.clearRect(0, 0, size, size);
  ctx.imageSmoothingEnabled = false;
  for (const layer of layers) ctx.drawImage(layer, x, y, span, span, 0, 0, size, size);
  const sample = ctx.getImageData(center, center, 1, 1).data;

  ctx.save();
  ctx.translate(center + 0.5, center + 0.5);
  if (gridEnabled && scale >= 2) {
    const grid = new Path2D();
    for (let edge = scale / 2; edge < center; edge += scale) {
      for (const position of [-edge, edge]) {
        grid.moveTo(position, -center);
        grid.lineTo(position, center);
        grid.moveTo(-center, position);
        grid.lineTo(center, position);
      }
    }
    ctx.strokeStyle = "rgba(128, 128, 128, .4)";
    ctx.stroke(grid);
  }
  const marks = new Path2D();
  marks.rect(-scale / 2, -scale / 2, scale, scale);
  for (const dir of [-1, 1]) {
    const end = dir * (scale + size / 6);
    marks.moveTo(dir * scale, 0);
    marks.lineTo(end, 0);
    marks.moveTo(0, dir * scale);
    marks.lineTo(0, end);
  }
  function stroke(path) {
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#0008";
    ctx.stroke(path);
    ctx.lineWidth = 1;
    ctx.strokeStyle = "#fffe";
    ctx.stroke(path);
  }
  stroke(marks);
  if (brush && brush.size * scale >= 6) {
    const ring = new Path2D();
    ring.arc(0, 0, (brush.size * scale) / 2, 0, Math.PI * 2);
    if (brush.eraser) ctx.setLineDash([4, 4]);
    stroke(ring);
  }
  ctx.restore();
  return sample;
}

/** Prefer the upper-right of the pointer, switching sides before clipping to the viewport. */
export function placeLoupe(loupe, event, radius, offset) {
  const gap = offset + radius / Math.SQRT2;
  const { clientX: x, clientY: y } = event;
  const size = loupe.offsetWidth;
  const left = x + gap + size <= innerWidth ? x + gap : x - size - gap;
  const top = y - gap - size >= 0 ? y - gap - size : y + gap;
  loupe.style.left = Math.round(Math.max(4, left)) + "px";
  loupe.style.top = Math.round(Math.max(4, Math.min(top, innerHeight - size - 4))) + "px";
}

const preferences = "x-frame-work.editor.loupe";
const options = [
  ["zoom", "倍率", [2, 4, 8], (n) => n + "×"],
  ["grid", "像素网格", [true, false], (value) => (value ? "开" : "关")],
  ["size", "镜片尺寸", [120, 160, 220]],
  ["offset", "鼠标偏移", [8, 24, 40]],
];

/** Reuse the editor header's original dropdown styles and persist only recognized local settings. */
export function mountLoupeMenu(host, hideLoupe) {
  const toggle = host.querySelector(".editor-loupe-btn");
  const trigger = host.querySelector(".editor-loupe-dropdown-arrow");
  const group = trigger.parentElement;
  const loupe = host.querySelector(".loupe-magnifier");
  const canvas = loupe.querySelector("canvas");
  const label = loupe.querySelector(".loupe-mag-label");
  const state = {
    enabled: toggle.classList.contains("loupe-btn-active"),
    grid: true,
    zoom: 4,
    size: 160,
    offset: 24,
  };
  try {
    const saved = JSON.parse(localStorage.getItem(preferences));
    if (typeof saved?.enabled === "boolean") state.enabled = saved.enabled;
    for (const [key, , values] of options) if (values.includes(saved?.[key])) state[key] = saved[key];
  } catch {
    // Privacy mode or malformed storage should not disable the magnifier.
  }
  function element(tag, className) {
    const el = document.createElement(tag);
    el.setAttribute("data-v-503f2bee", "");
    el.className = className;
    return el;
  }
  const panel = element("div", "loupe-dropdown-panel");
  panel.setAttribute("role", "group");
  panel.setAttribute("aria-label", "放大镜设置");
  toggle.setAttribute("aria-label", "放大镜");
  trigger.setAttribute("aria-label", "放大镜设置");
  const items = [];
  for (const [key, title, values, format = String] of options) {
    const row = element("div", "loupe-dropdown-row");
    const name = element("span", "loupe-dropdown-label");
    name.textContent = title;
    const segment = element("div", "loupe-dropdown-seg");
    segment.setAttribute("role", "group");
    segment.setAttribute("aria-label", title);
    for (const value of values) {
      const button = element("button", "loupe-seg-btn");
      button.type = "button";
      button.textContent = format(value);
      button.onclick = () => {
        state[key] = value;
        refresh(true);
      };
      segment.append(button);
      items.push({ key, value, button });
    }
    row.append(name, segment);
    panel.append(row);
  }
  let timer;
  function display(open) {
    clearTimeout(timer);
    panel.hidden = !open;
    trigger.setAttribute("aria-expanded", String(open));
  }
  function refresh(persist) {
    toggle.classList.toggle("loupe-btn-active", state.enabled);
    toggle.setAttribute("aria-pressed", String(state.enabled));
    if (!state.enabled) hideLoupe();
    if (canvas.width !== state.size) {
      canvas.width = canvas.height = state.size;
      for (const node of [loupe, canvas]) node.style.width = node.style.height = state.size + "px";
    }
    label.textContent = "放大 " + state.zoom * 100 + "%";
    for (const { key, value, button } of items) {
      const active = state[key] === value;
      button.classList.toggle("loupe-seg-active", active);
      button.setAttribute("aria-pressed", String(active));
    }
    if (persist) {
      try {
        localStorage.setItem(preferences, JSON.stringify(state));
      } catch {
        // Retain this session's preferences even if storage is disabled.
      }
    }
  }
  group.append(panel);
  display(false);
  refresh(false);
  toggle.onclick = () => {
    state.enabled = !state.enabled;
    refresh(true);
  };
  trigger.onclick = () => {
    display(panel.hidden);
  };
  group.onpointerenter = (event) => {
    if (event.pointerType === "mouse" && !event.buttons) display(true);
  };
  group.onpointerleave = (event) => {
    if (event.pointerType === "mouse") timer = setTimeout(() => display(false), 150);
  };
  host.addEventListener(
    "pointerdown",
    (event) => {
      if (!group.contains(event.target)) display(false);
    },
    true,
  );
  host.addEventListener("focusin", (event) => {
    if (!group.contains(event.target)) display(false);
  });
  return {
    state,
    handleKey(event) {
      if (panel.hidden || event.key !== "Escape") return false;
      event.preventDefault();
      display(false);
      trigger.focus();
      return true;
    },
  };
}
