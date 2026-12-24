import { mountTransformFill } from "./transform-fill.mjs";
import { bindNumberScrub } from "./number-scrub.mjs";

/** Keep the original full precision until the user scrubs; then quantize in display units. */
function scrub(input, unit, read = () => Number(input.value)) {
  const wrapper = document.createElement("span");
  wrapper.className = "fp-drag-input-hint";
  input.before(wrapper);
  wrapper.append(input);
  // Pointer capture targets the wrapper on release. Prevent its label from
  // refocusing the field after a scrub; a normal click still focuses via bindNumberScrub.
  wrapper.addEventListener("click", (event) => {
    if (event.target === wrapper) event.preventDefault();
  });
  const suffix = document.createElement("small");
  suffix.textContent = unit;
  wrapper.after(suffix);
  bindNumberScrub(wrapper, input, {
    read,
    valueAt(base, dx) {
      if (unit === "°") return ((Math.round(base + dx / 2) % 360) + 360) % 360;
      const next = unit === "px" ? Math.round(base + dx) : Math.round((base + dx / 30) * 100) / 100;
      return Math.min(Number(input.max), Math.max(Number(input.min), next));
    },
    change() {
      input.dispatchEvent(new Event("input", { bubbles: true }));
    },
  });
}

function caption(row, text, tip) {
  const title = document.createElement("span");
  title.textContent = text + ":";
  const info = document.createElement("span");
  info.className = "info-tip";
  info.setAttribute("aria-hidden", "true");
  info.title = tip;
  info.textContent = "?";
  title.append(info);
  row.firstChild.replaceWith(title);
}

/** A blank joint scale represents unequal X/Y values; do not force uniform scaling on collapse. */
export function mountTransformFields(controls, axis, snap) {
  const { dx, dy, scaleX, scaleY, rotation, fillMode } = controls;
  const scales = scaleX.closest("p");
  const rotationRow = rotation.closest("p");
  const common = scaleX.cloneNode();
  common.name = "uniformScale";
  common.required = false;
  common.setAttribute("aria-label", "缩放");
  const joint = document.createElement("label");
  joint.append("", common);
  scales.prepend(joint);
  rotationRow.before(scales);

  const rows = [
    [dx, "水平偏移", "向右为正，向左为负。", "px"],
    [dy, "垂直偏移", "向上为正，向下为负。", "px"],
    [common, "缩放", "同时调整两个方向；负值表示镜像。", ""],
    [scaleX, "水平缩放", "1 为原始宽度；负值表示水平镜像。", ""],
    [scaleY, "垂直缩放", "1 为原始高度；负值表示垂直镜像。", ""],
    [rotation, "旋转", "以度为单位，顺时针为正。", "°"],
  ];
  let last = 1;
  for (const [field, text, tip, unit] of rows) {
    field.setAttribute("aria-label", field === rotation ? "旋转角度" : text);
    caption(field.closest("label"), text, tip);
    scrub(
      field,
      unit,
      field === common ? () => (common.value === "" ? last : common.valueAsNumber) : undefined,
    );
  }
  caption(axis, "轴向锁定", axis.title);
  caption(snap, "吸附", snap.title);
  caption(
    scales.parentNode.querySelector(".selection-pivot-row"),
    "枢轴",
    "旋转和缩放的参考点，默认为中心。",
  );
  fillMode.setAttribute("aria-label", "空白填充");
  fillMode.querySelector('[value="original"]').textContent = "原始帧";
  caption(fillMode.closest("label"), "填充方式", "填充变换后空出的区域。");

  mountTransformFill(fillMode);

  const expand = document.createElement("button");
  expand.type = "button";
  expand.className = "transform-scale-toggle";
  expand.setAttribute("aria-label", "分轴缩放");
  scales.prepend(expand);
  function split(separate) {
    expand.setAttribute("aria-expanded", String(separate));
    joint.hidden = separate;
    scaleX.closest("label").hidden = scaleY.closest("label").hidden = !separate;
  }
  expand.onclick = () => {
    if (scales.closest("form").reportValidity()) split(!joint.hidden);
  };
  split(false);
  for (const field of [common, scaleX, scaleY]) {
    field.addEventListener("input", () => {
      if (field.validity.valid && field.value !== "") last = field.valueAsNumber;
      if (field === common) scaleX.value = scaleY.value = field.value;
    });
  }
  return () => {
    const next = scaleX.valueAsNumber === scaleY.valueAsNumber ? scaleX.value : "";
    if (common.value !== next) common.value = next;
  };
}
