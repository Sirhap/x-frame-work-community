/** 关闭压缩。 */
export const LEVEL_OFF = "off";

/** 标准压缩。 */
export const LEVEL_STANDARD = "standard";

/** 最高压缩。 */
export const LEVEL_MAX = "max";

/** 三个合法档位，按原定义的声明顺序。 */
export const LEVELS = [LEVEL_OFF, LEVEL_STANDARD, LEVEL_MAX];

/**
 * 档位 → 压缩引擎配置。
 * 注意 `engine: "none"` 表示不压缩而非「无引擎」。
 */
export const LEVEL_PROFILES = {
  [LEVEL_OFF]: { engine: "none" },
  [LEVEL_STANDARD]: { engine: "pako", deflateLevel: 0x9 },
  [LEVEL_MAX]: { engine: "zopfli", iterations: 0xf },
};

/**
 * 把任意输入归一化成三个合法档位之一。
 *
 * @param {unknown} level 期望档位；`true` 会被当作「显式要求压缩」而归到 standard
 * @returns {"off"|"standard"|"max"}
 */
export function normalizeCompressionLevel(level) {
  return level === LEVEL_STANDARD || level === LEVEL_MAX
    ? level
    : !0x0 === level
      ? LEVEL_STANDARD
      : LEVEL_OFF;
  // 注：`!0x0` 即 `true`，所以上式等价于 `true === level ? standard : off`。
}
