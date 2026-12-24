const descriptionPriority = ["json", "godot", "unity", "plist"];
const imageExtensions = [".png", ".jpg", ".jpeg"];

export function isMacOsResourceForkPath(path) {
  if (typeof path !== "string" || path === "") return true;
  const segments = path.split("/");
  return segments.slice(0, -1).includes("__MACOSX") || segments.at(-1).startsWith("._");
}

function compareNames(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function texturePath(names, reference) {
  if (typeof reference !== "string" || !reference) return null;
  const target = reference.toLowerCase();
  return names.find((name) => {
    const lower = name.toLowerCase();
    return lower === target || lower.endsWith("/" + target);
  });
}

function parseUnitySheet(text) {
  const lines = text.split("\n").map((line) => line.trim());
  let texture = null;
  let sheetHeight = 0;
  let sourceWidth = 0;
  let sourceHeight = 0;
  const frames = [];
  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith(":texture=")) {
      texture = line.slice(":texture=".length).trim();
    } else if (line.startsWith(":size=")) {
      const size = line.match(/:size=(\d+)x(\d+)/);
      if (size) sheetHeight = Number(size[2]);
    } else if (line.startsWith(":sourceSize=") || line.startsWith("# FramePacker:sourceSize=")) {
      const size = line.match(/sourceSize=(\d+)x(\d+)/);
      if (size) {
        sourceWidth = Number(size[1]);
        sourceHeight = Number(size[2]);
      }
    } else if (!line.startsWith(":") && !line.startsWith("#")) {
      const [name, left, bottom, width, height, px, py] = line.split(";");
      const [x, y, w, h] = [left, bottom, width, height].map((value) => parseInt(value, 10));
      if (name.trim() && Number.isFinite(x) && Number.isFinite(y) && w > 0 && h > 0) {
        frames.push({ name: name.trim(), x, y, w, h, pivotX: parseFloat(px), pivotY: parseFloat(py) });
      }
    }
  }
  return { texture, sheetHeight, sourceWidth, sourceHeight, frames };
}

function readPlistValue(node) {
  if (!node) return null;
  switch (node.tagName) {
    case "string":
      return node.textContent;
    case "integer":
      return parseInt(node.textContent, 10);
    case "real":
      return parseFloat(node.textContent);
    case "true":
      return true;
    case "false":
      return false;
    case "array":
      return Array.from(node.children, readPlistValue);
    case "dict": {
      const props = Object.create(null);
      const children = node.children;
      for (let index = 0; index < children.length - 1; index += 2) {
        if (children[index].tagName === "key") {
          props[children[index].textContent] = readPlistValue(children[index + 1]);
        }
      }
      return props;
    }
    default:
      return null;
  }
}

function parsePlist(text) {
  const xml = new DOMParser().parseFromString(text, "text/xml");
  return readPlistValue(xml.querySelector("plist > dict") ?? xml.querySelector("dict"));
}

function describeZipEntry(extension, text) {
  if (extension === "plist") {
    const plist = parsePlist(text);
    const texture = plist?.metadata?.textureFileName || plist?.metadata?.realTextureFileName;
    return texture ? [{ format: "plist", texture, layout: plist.frames }] : [];
  }
  if (extension === "tpsheet" && text.includes(":format=")) {
    const sheet = parseUnitySheet(text);
    return sheet.texture ? [{ format: "unity", texture: sheet.texture, layout: sheet }] : [];
  }
  const description = JSON.parse(text);
  if (extension === "json") {
    return description?.frames && description.meta?.image
      ? [{ format: "json", texture: description.meta.image, layout: description.frames }]
      : [];
  }
  if (!Array.isArray(description?.textures)) return [];
  return description.textures
    .filter((texture) => texture?.image && texture.sprites)
    .map((texture) => ({ format: "godot", texture: texture.image, layout: texture.sprites }));
}

/** Identify atlas pages with a source image inside the archive. */
export async function collectAtlasZipEntries(archive, { signal } = {}) {
  signal?.throwIfAborted();
  const images = [];
  const descriptors = [];
  archive.forEach((path, entry) => {
    if (entry.dir || isMacOsResourceForkPath(path)) return;
    const lower = path.toLowerCase();
    const extension = lower.slice(lower.lastIndexOf(".") + 1);
    if (extension === "json" || extension === "tpsheet" || extension === "plist") {
      descriptors.push({ entry, extension });
    } else if (imageExtensions.some((suffix) => lower.endsWith(suffix))) {
      images.push(path);
    }
  });
  const candidates = [];
  for (const { entry, extension } of descriptors) {
    signal?.throwIfAborted();
    try {
      const text = await entry.async("text");
      signal?.throwIfAborted();
      const descriptions = describeZipEntry(extension, text);
      for (const description of descriptions) {
        const imageFile = texturePath(images, description.texture);
        if (imageFile) candidates.push({ ...description, imageFile });
      }
    } catch {
      signal?.throwIfAborted();
      // ZIP sequences can contain unrelated JSON, plist, or damaged annotations.
    }
  }
  return candidates.sort(
    (left, right) => descriptionPriority.indexOf(left.format) - descriptionPriority.indexOf(right.format),
  );
}

function sizedRect(rect) {
  if (!rect) return null;
  const w = rect.w | 0;
  const h = rect.h | 0;
  if (!(w > 0 && h > 0)) return null;
  return { x: rect.x | 0, y: rect.y | 0, w, h };
}

function imageCrop(rect, width, height, left = 0, top = 0, rotated = false) {
  return {
    ...rect,
    width: width > 0 ? width : rect.w,
    height: height > 0 ? height : rect.h,
    left,
    top,
    rotated,
  };
}

function texturePackerFrame(frame) {
  const rect = sizedRect(frame?.frame ?? frame);
  if (!rect) return null;
  const size = frame.sourceSize;
  const offset = frame.spriteSourceSize;
  return imageCrop(rect, size?.w | 0, size?.h | 0, offset?.x | 0, offset?.y | 0, frame.rotated === true);
}

function godotSprite(sprite) {
  const rect = sizedRect(sprite?.region);
  if (!rect) return null;
  const margin = sprite.margin;
  return imageCrop(rect, rect.w + (margin?.w | 0), rect.h + (margin?.h | 0), margin?.x | 0, margin?.y | 0);
}

function plistSize(text) {
  if (typeof text !== "string") return null;
  const match = text.match(/\{(-?\d+),(-?\d+)\}/);
  return match ? { w: Number(match[1]), h: Number(match[2]) } : null;
}

function plistFrame(frame) {
  const match =
    typeof frame?.textureRect === "string" &&
    frame.textureRect.match(/\{\{(-?\d+),(-?\d+)\},\{(\d+),(\d+)\}\}/);
  if (!match) return null;
  const [x, y, w, h] = match.slice(1).map(Number);
  if (!(w > 0 && h > 0)) return null;
  const size = plistSize(frame.spriteSourceSize) ?? { w, h };
  const offset = plistSize(frame.spriteOffset) ?? { w: 0, h: 0 };
  const left = Math.floor((size.w - w) / 2 + offset.w);
  const top = Math.round((size.h - h) / 2 - offset.h);
  return imageCrop({ x, y, w, h }, size.w, size.h, left, top, frame.textureRotated === true);
}

function unityFrame(frame, sheet, imageHeight) {
  const { sourceWidth, sourceHeight } = sheet;
  const { x, y, w, h, pivotX, pivotY } = frame;
  const rect = { x, y: (imageHeight || sheet.sheetHeight) - y - h, w, h };
  if (!(sourceWidth > 0 && sourceHeight > 0) || Number.isNaN(pivotX) || Number.isNaN(pivotY)) {
    return imageCrop(rect, w, h);
  }
  const left = Math.max(0, Math.round(sourceWidth / 2 - pivotX * w));
  const top = Math.max(0, Math.round(sourceHeight - h * (1 - pivotY)));
  return imageCrop(rect, sourceWidth, sourceHeight, left, top);
}

function orderedEntries(frames, nameOf) {
  if (Array.isArray(frames)) {
    return frames
      .map((frame, index) => ({ frame, name: nameOf(frame) || String(index) }))
      .sort((left, right) => compareNames(left.name, right.name))
      .map(({ frame }) => frame);
  }
  return frames && typeof frames === "object"
    ? Object.keys(frames)
        .sort()
        .map((key) => frames[key])
    : [];
}

function collectCrops({ format, layout }, imageHeight) {
  switch (format) {
    case "json":
      return orderedEntries(layout, (frame) => frame?.filename).map(texturePackerFrame);
    case "godot":
      return orderedEntries(layout, (sprite) => sprite?.filename).map(godotSprite);
    case "unity":
      return orderedEntries(layout.frames, (frame) => frame.name).map((frame) =>
        unityFrame(frame, layout, imageHeight),
      );
    case "plist":
      return orderedEntries(layout, () => "").map(plistFrame);
    default:
      return [];
  }
}

function drawCrop(image, crop) {
  const { x, y, w, h, width, height, left, top, rotated } = crop;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (rotated) {
    ctx.translate(top + h, left);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(image, x, y, w, h, 0, 0, w, h);
  } else {
    ctx.drawImage(image, x, y, w, h, left, top, w, h);
  }
  return canvas;
}

async function drawZipAtlasCrops(image, crops, signal, onProgress) {
  /** Let the changed progress bar paint and let touch/keyboard events run. */
  function yieldPaint() {
    if (!onProgress || document.hidden || typeof requestAnimationFrame !== "function") {
      return new Promise((resolve) => setTimeout(resolve, 0));
    }
    return new Promise((resolve) => {
      let frame;
      let task;
      const finish = () => {
        clearTimeout(fallback);
        clearTimeout(task);
        cancelAnimationFrame(frame);
        signal?.removeEventListener("abort", finish);
        resolve();
      };
      // A foreground tab may become hidden while its frame is pending.
      const fallback = setTimeout(finish, 80);
      signal?.addEventListener("abort", finish, { once: true });
      frame = requestAnimationFrame(() => { task = setTimeout(finish, 0); });
    });
  }

  const drawn = [];
  const candidates = crops.filter(Boolean);
  const canYield = Boolean(signal || onProgress);
  let yieldAt = performance.now() + 8;
  let slice = 0;
  try {
    for (const crop of candidates) {
      signal?.throwIfAborted();
      drawn.push(drawCrop(image, crop));
      // Even cheap large sheets must give the progress bar a chance to paint.
      if (canYield && drawn.length < candidates.length &&
          ((onProgress && ++slice >= 48) || performance.now() >= yieldAt)) {
        onProgress?.(drawn.length / candidates.length);
        signal?.throwIfAborted();
        await yieldPaint();
        signal?.throwIfAborted();
        yieldAt = performance.now() + 8;
        slice = 0;
      }
    }
    signal?.throwIfAborted();
    return drawn;
  } catch (error) {
    for (const canvas of drawn) canvas.width = 0;
    throw error;
  }
}

/** Decode each atlas page once, trying its descriptions in the legacy format priority. */
export async function decodeAtlasZipEntries(archive, entries, { signal, onProgress } = {}) {
  const pages = new Map();
  for (const entry of entries) {
    if (!pages.has(entry.imageFile)) pages.set(entry.imageFile, []);
    pages.get(entry.imageFile).push(entry);
  }
  const frames = [];
  let completedPages = 0;
  let lastProgress = 0;
  const trackPageProgress = onProgress && ((fraction) => {
    const current = completedPages + fraction;
    // Description fallback may redraw a page. Never go backwards or claim
    // completion while the workbench is still assembling the new workset.
    if (current <= lastProgress || current >= pages.size) return;
    lastProgress = current;
    onProgress(current, pages.size);
  });
  try {
    for (const [path, candidates] of pages) {
      signal?.throwIfAborted();
      const blob = await archive.file(path).async("blob");
      signal?.throwIfAborted();
      const image = await createImageBitmap(blob);
      try {
        signal?.throwIfAborted();
        let result = [];
        let lastError;
        for (const candidate of candidates) {
          try {
            result = await drawZipAtlasCrops(image, collectCrops(candidate, image.height), signal, trackPageProgress);
            if (result.length) break;
          } catch (error) {
            signal?.throwIfAborted();
            lastError = error;
          }
        }
        if (result.length === 0)
          throw new Error(`Atlas page has no valid frames: ${path}`, { cause: lastError });
        for (const frame of result) frames.push(frame);
        signal?.throwIfAborted();
        trackPageProgress?.(1);
        completedPages++;
      } finally {
        image.close();
      }
    }
    signal?.throwIfAborted();
    if (frames.length === 0) throw new Error("Atlas has no valid frames");
    return { frames, reportsProgress: Boolean(onProgress) };
  } catch (error) {
    for (const canvas of frames) canvas.width = 0;
    throw error;
  }
}
