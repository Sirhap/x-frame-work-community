/**
 * Keep the fixed-size cells and their controls in the grid for sorting, Shift ranges and
 * keyboard focus. Only their raster content needs to be mounted while visible. Playback
 * can request any frame, including one which has never entered the scroll viewport.
 */
export function organizerThumbnails(frames, template, displayCanvas, previous) {
  const fragment = document.createElement("template");
  fragment.innerHTML = template;
  const picture = fragment.content.querySelector(".thumbnail-img");
  picture.remove();
  const cellTemplate = fragment.innerHTML;

  // A short loop should not re-encode every PNG each time it plays. Bound both the
  // entry count and the retained data URL characters in case the images are very large.
  // Scroll, drag ghosts and edits use PNGs at gallery resolution only.
  // Never resize the editable source, original canvas, export or playback.
  const bound = Math.min(384, Math.ceil(200 * (window.devicePixelRatio || 1)));
  let scratch;
  function thumbnailUrl(source) {
    const scale = bound / Math.max(source.width, source.height);
    if (scale >= 1) return source.toDataURL("image/png");
    scratch ??= document.createElement("canvas");
    const w = Math.max(1, Math.round(source.width * scale));
    const h = Math.max(1, Math.round(source.height * scale));
    if (scratch.width !== w) scratch.width = w;
    if (scratch.height !== h) scratch.height = h;
    const ctx = scratch.getContext("2d", { willReadFrequently: true });
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(source, 0, 0, w, h);
    return scratch.toDataURL("image/png");
  }

  // Only the active large preview needs a native-size surface. Blit straight
  // from the source rather than resampling the thumbnail or serializing a PNG.
  let surface;
  function drawPreview(index, image, backdrop) {
    const frame = frames[index];
    if (Math.max(frame.canvas.width, frame.canvas.height) <= bound) {
      surface?.remove();
      const url = urlFor(index);
      image.src = url;
      backdrop.style.backgroundImage = `url("${url}")`;
      return;
    }
    if (!surface?.isConnected) {
      image.removeAttribute("src");
      backdrop.style.backgroundImage = "none";
      surface ??= document.createElement("canvas");
      surface.style.cssText = "display:block;width:100%;height:100%;object-fit:contain;pointer-events:none";
      backdrop.append(surface);
    }
    const source = displayCanvas(frame);
    if (surface.width !== source.width) surface.width = source.width;
    if (surface.height !== source.height) surface.height = source.height;
    const ctx = surface.getContext("2d");
    ctx.clearRect(0, 0, surface.width, surface.height);
    ctx.drawImage(source, 0, 0);
  }

  // Share only on explicit tab navigation with the same frame array and DPI.
  // Mutation paths, including editor dismissal, rebuild with no previous cache.
  const cache = previous?.frames === frames && previous.bound === bound
    ? previous
    : { frames, bound, recent: new Map(), size: 0 };
  const { recent } = cache;
  function urlFor(index) {
    let url = recent.get(index);
    if (url) recent.delete(index);
    else {
      url = thumbnailUrl(displayCanvas(frames[index]));
      cache.size += url.length;
    }
    recent.set(index, url);
    while (recent.size > 50 || cache.size > 16 * 1024 * 1024) {
      const oldest = recent.keys().next().value;
      cache.size -= recent.get(oldest).length;
      recent.delete(oldest);
    }
    return url;
  }

  // Global layer changes affect all frames, including cached ones outside the viewport.
  function invalidate() {
    recent.clear();
    cache.size = 0;
  }

  function mount(cell) {
    const url = urlFor(Number(cell.dataset.index));
    const image = picture.cloneNode(true);
    image.querySelector("img").src = url;
    image.querySelector("div").style.backgroundImage = `url("${url}")`;
    cell.prepend(image);
  }

  function observe(cells, signal, beforeMount) {
    if (typeof IntersectionObserver === "undefined" || cells.length <= 12) {
      for (const cell of cells) {
        beforeMount?.(cell);
        mount(cell);
      }
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (signal.aborted) return;
      for (const { target, isIntersecting } of entries) {
        if (isIntersecting) {
          beforeMount?.(target);
          mount(target);
        } else target.querySelector(".thumbnail-img")?.remove();
      }
    }, { root: cells[0].closest(".edit-grid-scroll"), rootMargin: "200px" });
    for (const cell of cells) observer.observe(cell);
    signal.addEventListener("abort", () => observer.disconnect(), { once: true });
  }

  return { cellTemplate, observe, urlFor, drawPreview, invalidate, cache };
}
