import { isSvgImageFile } from "./media-intake.mjs";
import { canvasToBlob } from "./canvas-resize.mjs";

const SVG_NS = "http://www.w3.org/2000/svg";
const LINK_NS = "http://www.w3.org/1999/xlink";
const XML_NS = "http://www.w3.org/XML/1998/namespace";
const XMLNS_NS = "http://www.w3.org/2000/xmlns/";
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_SIDE = 4096;
const MAX_NODES = 4096;
const STATIC_ELEMENTS = new Set(
  "svg g defs path rect circle ellipse line polyline polygon linearGradient radialGradient stop clipPath mask pattern text tspan".split(" "),
);
const METADATA_ELEMENTS = new Set(["title", "desc", "metadata"]);
const PAINT = new Set(
  ("color fill fill-opacity fill-rule stroke stroke-opacity stroke-width stroke-linecap stroke-linejoin " +
   "stroke-miterlimit stroke-dasharray stroke-dashoffset clip-rule clip-path mask opacity display " +
   "visibility paint-order vector-effect stop-color stop-opacity shape-rendering font-family font-size " +
   "font-style font-weight text-anchor dominant-baseline letter-spacing word-spacing").split(" "),
);
const GEOMETRY = new Set(
  ("id x y x1 y1 x2 y2 cx cy r rx ry fx fy fr width height dx dy rotate d points pathLength " +
   "viewBox preserveAspectRatio transform gradientTransform gradientUnits spreadMethod offset " +
   "clipPathUnits maskUnits maskContentUnits patternUnits patternContentUnits patternTransform " +
   "lengthAdjust textLength").split(" "),
);

export class StaticSvgError extends Error {}

function localRef(value) {
  return /^#[A-Za-z_][\w:.-]*$/.test(value);
}

function safeValue(value) {
  // CSS escape sequences, instructions and obscure URL spellings aren't needed for local paints.
  if (/[\\@\u0000-\u001f\u007f]|\/\*/.test(value)) throw new StaticSvgError("SVG 含不支持的样式");
  const rest = value.replace(/url\(\s*(["']?)(#[A-Za-z_][\w:.-]*)\1\s*\)/gi, "");
  if (/url\b/i.test(rest)) throw new StaticSvgError("SVG 不允许引用外部资源");
  return value;
}

function inlineStyle(value) {
  return value.split(";").filter((entry) => entry.trim()).map((entry) => {
    const colon = entry.indexOf(":");
    const name = entry.slice(0, colon).trim().toLowerCase();
    if (colon < 0 || !PAINT.has(name)) throw new StaticSvgError("SVG 含不支持的样式");
    return name + ":" + safeValue(entry.slice(colon + 1).trim());
  }).join(";");
}

function positivePx(value) {
  if (value == null || /^\s*(?:auto|[0-9.]+%)\s*$/i.test(value)) return null;
  const match = /^\s*((?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*(px|in|cm|mm|pt|pc|q)?\s*$/i.exec(value);
  if (!match) throw new StaticSvgError("SVG 尺寸不受支持");
  const scales = { px: 1, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, pt: 96 / 72, pc: 16, q: 96 / 101.6 };
  const pixels = Number(match[1]) * scales[match[2]?.toLowerCase() || "px"];
  if (!Number.isFinite(pixels) || pixels <= 0) throw new StaticSvgError("SVG 尺寸无效");
  return pixels;
}

function canvasSize(root) {
  let width = positivePx(root.getAttribute("width"));
  let height = positivePx(root.getAttribute("height"));
  const rawViewBox = root.getAttribute("viewBox");
  const viewBox = rawViewBox?.trim().split(/[\s,]+/).map(Number);
  if (viewBox) {
    if (viewBox.length !== 4 || !viewBox.every(Number.isFinite) || viewBox[2] <= 0 || viewBox[3] <= 0)
      throw new StaticSvgError("SVG 的 viewBox 无效");
    const ratio = viewBox[2] / viewBox[3];
    if (width == null && height == null) [, , width, height] = viewBox;
    else if (width == null) width = height * ratio;
    else if (height == null) height = width / ratio;
  }
  if (width == null || height == null) throw new StaticSvgError("SVG 需要有效的尺寸或 viewBox");
  width = Math.max(1, Math.round(width));
  height = Math.max(1, Math.round(height));
  if (width > MAX_SIDE || height > MAX_SIDE) throw new StaticSvgError("SVG 的宽高不能超过 4096 像素");
  return { width, height };
}

function sanitizedSvg(source) {
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(source)) throw new StaticSvgError("SVG 不接受外部文档类型或实体声明");
  const parsed = new DOMParser().parseFromString(source, "image/svg+xml");
  const root = parsed.documentElement;
  if (root.localName !== "svg" || parsed.doctype || parsed.querySelector("parsererror"))
    throw new StaticSvgError("不是有效的静态 SVG");
  const { width, height } = canvasSize(root);
  const clean = document.implementation.createDocument(SVG_NS, "svg", null);
  let nodes = 0;

  function copy(sourceNode, dest, depth) {
    if (++nodes > MAX_NODES || depth > 32) throw new StaticSvgError("SVG 结构过于复杂");
    for (const attr of sourceNode.attributes) {
      const name = attr.localName;
      if (attr.namespaceURI === XMLNS_NS) continue;
      if (attr.namespaceURI === XML_NS && (name === "lang" || name === "space")) {
        dest.setAttributeNS(XML_NS, "xml:" + name, attr.value);
      } else if (name === "href" && (attr.namespaceURI == null || attr.namespaceURI === LINK_NS)) {
        if (!localRef(attr.value.trim())) throw new StaticSvgError("SVG 不允许引用外部资源");
        dest.setAttribute("href", attr.value.trim());
      } else if (attr.namespaceURI == null && name === "style") {
        dest.setAttribute("style", inlineStyle(attr.value));
      } else if (attr.namespaceURI == null && (PAINT.has(name) || GEOMETRY.has(name))) {
        dest.setAttribute(name, safeValue(attr.value));
      } else if (/^on/i.test(name) || name === "base" || name === "src") {
        throw new StaticSvgError("SVG 含不支持的活动内容");
      }
      // Ignore editor metadata, CSS classes (stylesheets are not imported), and attributes outside the static subset.
    }

    for (const child of sourceNode.childNodes) {
      if (child.nodeType === 3 || child.nodeType === 4) {
        if (["text", "tspan"].includes(sourceNode.localName)) dest.appendChild(clean.createTextNode(child.data));
        continue;
      }
      if (child.nodeType === 8) continue;
      if (child.nodeType !== 1 || (child.namespaceURI !== SVG_NS && child.namespaceURI !== null))
        throw new StaticSvgError("SVG 含不支持的活动内容");
      if (METADATA_ELEMENTS.has(child.localName)) continue;
      if (!STATIC_ELEMENTS.has(child.localName)) throw new StaticSvgError("SVG 包含不支持的元素：" + child.localName);
      const output = clean.createElementNS(SVG_NS, child.localName);
      copy(child, output, depth + 1);
      dest.appendChild(output);
    }
  }
  if (root.namespaceURI !== SVG_NS && root.namespaceURI !== null) throw new StaticSvgError("SVG 命名空间无效");
  copy(root, clean.documentElement, 0);
  clean.documentElement.setAttribute("width", String(width));
  clean.documentElement.setAttribute("height", String(height));
  const xml = new XMLSerializer().serializeToString(clean.documentElement);
  return { xml, width, height };
}

/** Decode a constrained, static SVG image document directly to the existing PNG-backed canvas workflow. */
export async function decodeStaticSvg(file) {
  if (!isSvgImageFile(file)) throw new StaticSvgError("不是 SVG 文件");
  if (file.size > MAX_BYTES) throw new StaticSvgError("SVG 文件不能超过 2 MiB");
  let source;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    throw new StaticSvgError("SVG 必须使用 UTF-8");
  }
  const { xml, width, height } = sanitizedSvg(source);
  const url = URL.createObjectURL(new Blob([xml], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d").drawImage(image, 0, 0, width, height);
    // Later editor/history paths may decode the original blob again. Store only a sanitized raster.
    const raster = await canvasToBlob(canvas);
    if (!raster) throw new StaticSvgError("SVG 无法保存为编辑帧");
    const blob = new File([raster], file.name, { type: "image/png", lastModified: file.lastModified });
    return { canvas, width, height, duration: 0, blob };
  } catch {
    throw new StaticSvgError("SVG 无法栅格化");
  } finally {
    URL.revokeObjectURL(url);
  }
}
