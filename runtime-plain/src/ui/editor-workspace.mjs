import { bindKeyboardButton } from "./editor-shortcuts.mjs";

/** A pinned frame has no source number. Copies keep their suffix after a reorder. */
export function editorFrameLabel(frames, index) {
  const item = frames[index];
  const source = item.workspaceOrder ?? (item.originalIndex >= 0 ? item.originalIndex : index);
  const suffix = item.copyIndex > 0 ? "-" + item.copyIndex : "";
  const single = frames.length === 1 && !suffix && source === 0 && item.blob?.type.startsWith("image/");
  return item.organizerBlank || (item.organizerUnnumbered ?? single)
    ? "📌" : String(source + 1).padStart(3, "0") + suffix;
}

/** Keep only the visible thumbnails plus a small overscan, even for a long video. */
function mountFilmstrip(overlay, el, navigate) {
  const strip = document.createElement("nav");
  strip.className = "editor-filmstrip";
  strip.setAttribute("aria-label", "帧导航");
  strip.innerHTML = `<span class="editor-frame-counter"></span>
    <div class="editor-frame-scroll"><div class="editor-frame-track"></div></div>`;
  const counter = strip.firstElementChild;
  const scroller = strip.lastElementChild;
  const track = scroller.firstElementChild;
  const pitch = 64;
  track.style.setProperty("--frame-pitch", pitch + "px");
  for (const [button, title] of [[el.prev, "上一帧"], [el.next, "下一帧"]]) {
    bindKeyboardButton(button);
    button.setAttribute("aria-label", title);
    button.title = title;
  }
  scroller.before(el.prev);
  scroller.after(el.next);
  overlay.querySelector(".zoom-controls").after(strip);
  let frames = [];
  let current = -1;
  const visible = new Map();

  function draw() {
    if (strip.hidden || !frames.length) return;
    const first = Math.max(0, Math.floor(scroller.scrollLeft / pitch) - 2);
    const last = Math.min(frames.length, Math.ceil((scroller.scrollLeft + scroller.clientWidth) / pitch) + 2);
    for (const [index, tile] of visible) {
      if (index >= first && index < last) continue;
      tile.remove();
      visible.delete(index);
    }
    // Insert in document order so tab traversal follows the timeline in both directions.
    let next = null;
    for (let index = last - 1; index >= first; index--) {
      let tile = visible.get(index);
      if (!tile) {
        tile = document.createElement("button");
        tile.type = "button";
        tile.className = "editor-frame-tile";
        tile.style.left = index * pitch + "px";
        tile.setAttribute("aria-label", "编辑第 " + (index + 1) + " 帧");
        tile.onclick = () => navigate(index);
        const preview = document.createElement("canvas");
        preview.width = 96;
        preview.height = 64;
        const source = frames[index].canvas;
        const scale = Math.min(preview.width / source.width, preview.height / source.height);
        const w = source.width * scale, h = source.height * scale;
        preview.getContext("2d").drawImage(source, (preview.width - w) / 2, (preview.height - h) / 2, w, h);
        tile.append(preview, editorFrameLabel(frames, index));
        track.insertBefore(tile, next);
        visible.set(index, tile);
      }
      tile.setAttribute("aria-current", String(index === current));
      next = tile;
    }
  }
  const observer = new ResizeObserver(draw);
  observer.observe(scroller);
  scroller.addEventListener("scroll", draw);

  return {
    sync(items, index) {
      const changed = index !== current;
      frames = items;
      current = index;
      strip.hidden = frames.length < 2;
      el.prev.setAttribute("aria-disabled", String(index === 0));
      el.next.setAttribute("aria-disabled", String(index === frames.length - 1));
      counter.textContent = (index + 1) + " / " + frames.length;
      track.style.width = pitch * frames.length + "px";
      // A save, layer edit or batch may replace any visible frame's composite.
      track.replaceChildren();
      visible.clear();
      if (changed && !strip.hidden) {
        const left = index * pitch;
        if (left < scroller.scrollLeft || left + pitch > scroller.scrollLeft + scroller.clientWidth)
          scroller.scrollLeft = left - (scroller.clientWidth - pitch) / 2;
      }
      draw();
    },
    dispose() { observer.disconnect(); },
  };
}

/** Move live controls, not copies, so all input bindings and drawing surfaces survive reflow. */
export function mountEditorWorkspace(overlay, el, navigate) {
  const wrapper = el.container.parentElement;
  const stage = document.createElement("div");
  stage.className = "editor-stage";
  stage.append(el.container, ...wrapper.querySelectorAll(".fp-custom-scrollbar"));
  const inspector = document.createElement("aside");
  inspector.className = "editor-inspector";
  inspector.setAttribute("aria-label", "工具参数");
  inspector.innerHTML = `<button class="editor-inspector-toggle" type="button" aria-expanded="true"
      aria-controls="editor-options"><span>工具参数</span><small></small></button>
    <div class="editor-options" id="editor-options"></div>`;
  const toggle = inspector.firstElementChild;
  const body = inspector.lastElementChild;
  toggle.onclick = () => {
    body.hidden = !body.hidden;
    toggle.setAttribute("aria-expanded", String(!body.hidden));
  };
  body.append(
    overlay.querySelector(".editor-selection-modes"),
    ...wrapper.querySelectorAll(".editor-rectangle-options"),
    overlay.querySelector(".editor-despill-controls"),
    overlay.querySelector(".sample-hint"),
    wrapper.querySelector(".np-params-panel"),
    wrapper.querySelector(".preview-params-panel"),
    overlay.querySelector(".brush-attr-row"),
    wrapper.querySelector(".editor-selection-actions"),
  );
  wrapper.append(stage, inspector);
  const footer = document.createElement("div");
  footer.className = "editor-footer";
  const actions = overlay.querySelector(".editor-actions-bar");
  actions.before(footer);
  footer.append(actions, overlay.querySelector(".editor-bottom-bar"));
  const strip = mountFilmstrip(overlay, el, navigate);
  return {
    sync(frames, index) {
      const { width, height } = frames[index].canvas;
      toggle.lastElementChild.textContent = width + " × " + height + " px";
      strip.sync(frames, index);
    },
    resetOptions() {
      if (body.hidden) toggle.click();
      body.scrollTop = 0;
    },
    dispose: strip.dispose,
  };
}
