const PLACEHOLDER_PATTERN = /\{n0?(?::(?:\d+|auto))?\}/g;

/**
 * 渲染帧文件名模板。
 *
 * @param {string} template 模板，如 `"{n:03}"`、`"frame_{n}"`、`"{n0}"`
 * @param {{index?: number, total?: number}} [meta] index 为 0 起始下标，total 为总帧数
 * @returns {string} 渲染后的文件名（**不含扩展名**）
 */
export function renderFrameFileNameTemplate(template, meta) {
  const normalizedTemplate = "string" == typeof template && template["length"] > 0x0 ? template : "{n}",
    index = meta && "number" == typeof meta["index"] ? meta["index"] : 0x0,
    total = meta && "number" == typeof meta["total"] && meta["total"] > 0x0 ? meta["total"] : 0x1,
    oneBased = index + 0x1,
    zeroBased = index,
    totalDigits = String(total)["length"];
  let rendered = normalizedTemplate;
  return (
    PLACEHOLDER_PATTERN["test"](rendered) || (rendered += "{n}"),
    (PLACEHOLDER_PATTERN["lastIndex"] = 0x0),
    rendered["replace"](PLACEHOLDER_PATTERN, (placeholder) => {
      const inner = placeholder["slice"](0x1, -0x1),
        colonIndex = inner["indexOf"](":"),
        name = -0x1 === colonIndex ? inner : inner["slice"](0x0, colonIndex),
        width = -0x1 === colonIndex ? null : inner["slice"](colonIndex + 0x1),
        value = "n0" === name ? zeroBased : oneBased;
      if (null == width) return String(value);
      if ("auto" === width) return String(value)["padStart"](totalDigits, "0");
      const parsedWidth = parseInt(width, 0xa);
      return !Number["isFinite"](parsedWidth) || parsedWidth <= 0x0
        ? String(value)
        : String(value)["padStart"](parsedWidth, "0");
    })
  );
}
