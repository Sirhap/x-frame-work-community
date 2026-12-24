import { bindNumberScrub } from "./number-scrub.mjs";

/** Keep native editing, horizontal drag and range input on the same input/change path. */
export function scrubExportNumber(input, className = "") {
  const wrap = document.createElement("span");
  wrap.className = "fp-drag-input-hint fp-export-number " + className;
  Object.assign(wrap.dataset, { min: input.min, max: input.max, step: input.step || "1" });
  wrap.append(input);
  bindNumberScrub(wrap, input, {
    read: () => Number(input.value),
    change(value) {
      // Linked offsets can have tighter limits after the user changes the output size.
      input.value = String(Math.min(Number(input.max), Math.max(Number(input.min), value)));
      input.dispatchEvent(new Event("input", { bubbles: true }));
    },
    commit: () => input.dispatchEvent(new Event("change", { bubbles: true })),
  });
  return wrap;
}

/** Range and typed values share the same underlying integer. Returns a setter for linked readouts. */
export function exportRange(name, input, { caption = name, unit = "", className = "" } = {}) {
  const row = document.createElement("div");
  row.className = "fp-export-range";
  const title = document.createElement("span");
  title.textContent = caption;
  const slider = document.createElement("input");
  slider.type = "range";
  slider.setAttribute("aria-label", name + "滑块");
  input.setAttribute("aria-label", name);
  const lower = document.createElement("small");
  const upper = document.createElement("small");
  const sync = () => {
    lower.textContent = slider.min = input.min;
    upper.textContent = slider.max = input.max;
    slider.value = input.value;
    row.style.setProperty(
      "--position",
      ((Number(slider.value) - Number(slider.min)) / (slider.max - slider.min)) * 100 + "%",
    );
  };
  for (const type of ["input", "change"]) {
    slider.addEventListener(type, () => {
      input.value = slider.value;
      input.dispatchEvent(new Event(type, { bubbles: true }));
    });
    input.addEventListener(type, sync);
  }
  sync();
  row.append(title, lower, slider, upper, scrubExportNumber(input, className), unit);
  return { row, sync };
}

/** A short hint accessible to mouse, touch, and keyboard users. */
export function addExportHelp(label, name, text) {
  const help = document.createElement("button");
  help.className = "fp-export-help";
  help.type = "button";
  help.textContent = "?";
  help.setAttribute("aria-label", name + "说明");
  const explanation = document.createElement("span");
  explanation.setAttribute("role", "tooltip");
  explanation.textContent = text;
  const show = (visible) => {
    explanation.hidden = !visible;
    help.setAttribute("aria-expanded", String(visible));
  };
  show(false);
  help.onmouseenter = () => show(true);
  help.onmouseleave = help.onblur = () => show(false);
  help.onclick = () => show(true);
  help.onkeydown = (event) => {
    if (event.key === "Escape") show(false);
  };
  label.append(help, explanation);
}
