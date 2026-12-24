const operators = {
  add: { label: "加", apply: (base, delta, count) => base + delta * count },
  subtract: { label: "减", apply: (base, delta, count) => base - delta * count },
  multiply: { label: "乘", apply: (base, delta, count) => base * delta ** count },
  divide: { label: "除", apply: (base, delta, count) => (delta ? base / delta ** count : base) },
  power: { label: "乘方", apply: (base, delta, count) => base ** (delta * count) },
};

const colorLabels = {
  selectionMove: "填充色",
  transform: "填充色",
  brushStroke: "笔刷色",
  rectFill: "填充色",
  ellipseFill: "填充色",
  floodFill: "填充色",
};
const operationLabels = {
  selectionMove: "移动选区",
  transform: "变换",
  brushStroke: "画笔",
  rectFill: "矩形",
  ellipseFill: "椭圆",
  floodFill: "填充",
  brightnessContrast: "亮度/对比度",
  hueSaturation: "色相/饱和度",
  levels: "色阶",
  sharpen: "锐化",
  soften: "柔化",
  edgeSoften: "边缘柔化",
  castShadow: "阴影",
};
const offsetFields = [
  ["nox", "水平偏移", -2, 2, 6, false, "width"],
  ["noy", "垂直偏移", -2, 2, 6, false, "height"],
];

const numericFields = {
  selectionMove: offsetFields,
  castShadow: [["groundNy", "地面线", 0, 1, 6, false, "height"]],
  transform: [
    ...offsetFields,
    ["rotation", "旋转角度", 0, 360, 0, true],
    ["scaleX", "水平缩放", -50, 50, 2],
    ["scaleY", "垂直缩放", -50, 50, 2],
  ],
  brightnessContrast: [
    ["brightness", "亮度", -100, 100, 2],
    ["contrast", "对比度", -100, 100, 2],
  ],
  hueSaturation: [
    ["hue", "色相", 0, 360, 2, true],
    ["saturation", "饱和度", -100, 100, 2],
    ["lightness", "明度", -100, 100, 2],
  ],
  levels: [
    ["inBlack", "输入黑场", 0, 254],
    ["inWhite", "输入白场", 1, 255],
    ["gamma", "伽马", 0.1, 9.99, 2],
    ["outBlack", "输出黑场", 0, 254],
    ["outWhite", "输出白场", 1, 255],
  ],
  sharpen: [
    ["amount", "强度", 0, 100, 2],
    ["radius", "半径", 1, 50],
    ["threshold", "阈值", 0, 50],
  ],
  soften: [["radius", "半径", 1, 50]],
  edgeSoften: [["radius", "半径", 1, 50]],
};

function colorBytes(color) {
  if (color === "transparent") return [0, 0, 0, 0];
  const rgba = /^rgba?\(([^)]+)\)$/i.exec(color);
  if (rgba) {
    const [r, g, b, alpha = 1] = rgba[1].split(",").map(Number);
    return [r, g, b, alpha * 255].map(Math.round);
  }
  const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color);
  return hex ? `${hex[1]}${hex[2] ?? "ff"}`.match(/../g).map((pair) => parseInt(pair, 16)) : null;
}

function progressionFields(operation, canvasSize) {
  const fields = (numericFields[operation.type] ?? [])
    .filter(([key]) => Number.isFinite(operation[key]))
    .map(([key, label, min, max, precision = 0, cyclic = false, axis]) => ({
      axisLength: axis ? canvasSize[axis] : 1,
      key,
      label,
      min,
      max,
      precision,
      cyclic,
      base: operation[key],
    }));
  const colorLabel = colorLabels[operation.type];
  const color = colorLabel && colorBytes(operation.fillColor);
  if (color) {
    fields.push(
      ...Array.from("RGBA", (channel, index) => ({
        key: "fillColor",
        label: `${colorLabel} ${channel}`,
        min: 0,
        max: 255,
        precision: 0,
        channel: index,
        base: color[index],
      })),
    );
  }
  return fields;
}

function progressedValue(field, base, steps, count) {
  const { min, max, precision, cyclic } = field;
  const scale = 10 ** precision;
  let value = base;
  // Each formula is evaluated for the same frame distance and limited before the next formula runs.
  for (const { operator, operand } of steps) {
    if (operator === "divide" && operand === 0) continue;
    // The editor displays pixel offsets. Only additive steps need conversion to canvas units.
    const delta =
      field.axisLength && (operator === "add" || operator === "subtract")
        ? operand / field.axisLength
        : operand;
    const calculated = operators[operator].apply(value, delta, count);
    if (Number.isNaN(calculated)) continue;
    const limited = Math.min(max, Math.max(min, calculated));
    if (cyclic) {
      const span = max - min;
      const input = Number.isFinite(calculated) ? calculated : limited;
      const wrapped = min + ((((input - min) % span) + span) % span);
      value = Math.round(wrapped * scale) / scale;
      if (value >= max) value = min;
    } else value = Math.round(limited * scale) / scale;
  }
  return value;
}

/** Apply confirmed rules to recorded operations for a target's forward distance from its source. */
export function applyBatchProgression(operations, rules, distance) {
  if (distance <= 0 || !rules.length) return operations;
  const result = operations.slice();
  for (const { index, field, base, every, steps } of rules) {
    const count = Math.floor(distance / every);
    if (count < 1) continue;
    const operation = result[index];
    if (field.channel === undefined) {
      result[index] = { ...operation, [field.key]: progressedValue(field, base, steps, count) };
      continue;
    }
    const color = colorBytes(operation[field.key]);
    color[field.channel] = progressedValue(field, color[field.channel], steps, count);
    const [r, g, b, alpha] = color;
    result[index] = { ...operation, [field.key]: `rgba(${r},${g},${b},${alpha / 255})` };
  }
  return result;
}

/** Mount progression rules for the current source journal and read them when the dialog is confirmed. */
export function mountBatchProgression(fieldset, operations, forwardCount, canvasSize) {
  const candidates = operations
    .map((operation, index) => ({
      index,
      label: operationLabels[operation.type],
      fields: progressionFields(operation, canvasSize),
    }))
    .filter(({ fields }) => fields.length > 0);
  if (!candidates.length || !forwardCount) return () => [];
  fieldset.hidden = false;
  const readers = new Map();
  const rows = fieldset.querySelector("[data-progression-rows]");
  const add = fieldset.querySelector("[data-add-progression]");
  const readRules = () => Array.from(readers.values(), (read) => read());

  function updatePreviews() {
    const rules = readRules();
    const valid = rows.querySelector("input:invalid") === null;
    let ruleIndex = 0;
    for (const row of readers.keys()) {
      const preview = row.querySelector("output");
      const { index, field, every } = rules[ruleIndex++];
      if (!valid) {
        preview.textContent = "";
        continue;
      }
      // Use the confirmed batch path so repeated rules and channel clipping agree with export.
      function valueAt(distance) {
        const operation = applyBatchProgression(operations, rules, distance)[index];
        const value = operation[field.key];
        if (field.channel !== undefined) return colorBytes(value)[field.channel];
        return field.axisLength > 1 ? Math.round(value * field.axisLength) : value;
      }
      const labels = [1, 2, 3].map((step) => {
        const distance = every * step;
        return `+${distance} 帧 ${valueAt(distance)}`;
      });
      if (Math.floor(forwardCount / every) > 3) labels.push(`末帧 ${valueAt(forwardCount)}`);
      preview.textContent = labels.join("，");
    }
  }

  rows.addEventListener("input", updatePreviews);
  rows.addEventListener("change", updatePreviews);
  add.addEventListener("click", () => {
    const row = document.createElement("div");
    row.style.cssText = "display:grid;gap:6px;margin:10px 0";
    row.innerHTML = `
      <label>递进操作 <select data-operation></select></label>
      <label>递进参数 <select data-parameter></select></label>
      <label>基础值 <input data-base type="number" step="any" required></label>
      <label>每隔帧数 <input data-every type="number" value="1" min="1" required></label>
      <div data-steps></div>
      <output aria-label="递进预览"></output>
      <div><button data-add-step type="button">添加公式</button> <button data-remove-rule type="button">移除规则</button></div>`;
    const operation = row.querySelector("[data-operation]");
    const parameter = row.querySelector("[data-parameter]");
    const base = row.querySelector("[data-base]");
    const every = row.querySelector("[data-every]");
    const steps = row.querySelector("[data-steps]");
    const candidate = () => candidates[operation.selectedIndex];
    const field = () => candidate().fields[parameter.selectedIndex];
    operation.replaceChildren(...candidates.map(({ index, label }) => new Option(`${index + 1}. ${label}`)));
    function setBase() {
      const { min, max, base: sourceValue, channel, cyclic } = field();
      if (field().axisLength > 1) {
        base.min = -9999;
        base.max = 9999;
        base.value = Math.round(sourceValue * field().axisLength);
        base.disabled = false;
        return;
      }
      base.min = cyclic ? Math.min(min, sourceValue) : min;
      base.max = cyclic ? Math.max(max, sourceValue) : max;
      base.value = sourceValue;
      base.disabled = channel !== undefined;
    }
    function setParameters() {
      parameter.replaceChildren(...candidate().fields.map(({ label }) => new Option(label)));
      setBase();
    }
    function addStep() {
      const step = document.createElement("div");
      step.innerHTML = `
        <label>递进运算符 <select></select></label>
        <label>递进数值 <input type="number" step="any" value="1" required></label>
        <button type="button" aria-label="移除公式">×</button>`;
      const select = step.querySelector("select");
      select.replaceChildren(
        ...Object.entries(operators).map(([value, { label }]) => new Option(label, value)),
      );
      step.querySelector("button").addEventListener("click", () => {
        if (steps.childElementCount > 1) step.remove();
        updateStepButtons();
        updatePreviews();
      });
      steps.append(step);
      updateStepButtons();
      updatePreviews();
    }
    function updateStepButtons() {
      for (const button of steps.querySelectorAll("button")) button.disabled = steps.childElementCount < 2;
    }
    readers.set(row, () => ({
      index: candidate().index,
      field: field(),
      base: base.valueAsNumber / (field().axisLength ?? 1),
      every: every.valueAsNumber,
      steps: Array.from(steps.children, (step) => ({
        operator: step.querySelector("select").value,
        operand: step.querySelector("input").valueAsNumber,
      })),
    }));
    operation.addEventListener("change", setParameters);
    parameter.addEventListener("change", setBase);
    row.querySelector("[data-add-step]").addEventListener("click", addStep);
    row.querySelector("[data-remove-rule]").addEventListener("click", () => {
      readers.delete(row);
      row.remove();
      updatePreviews();
      add.focus();
    });
    rows.append(row);
    setParameters();
    addStep();
    operation.focus();
  });
  return readRules;
}
