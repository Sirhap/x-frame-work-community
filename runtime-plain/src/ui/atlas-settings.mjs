import { scrubExportNumber } from "./export-number.mjs";
const descriptors = [
  { label: "JSON", id: "json", field: "sheetDescJson" },
  { label: "TPSheet", id: "tpsheet", field: "sheetDescTpsheet" },
  { label: "TPSheet (Unity)", id: "tpsheetUnity", field: "sheetDescTpsheetUnity" },
  { label: "Godot SpriteFrames", id: "tres", field: "sheetDescTres" },
  { label: "Plist", id: "plist", field: "sheetDescPlist" },
];

/** Map the saved project fields to the atlas exporter's options. */
export function atlasExportOptions(settings) {
  return {
    desc: Object.fromEntries(descriptors.map(({ id, field }) => [id, settings[field] ?? id === "json"])),
    trim: settings.sheetTrim === true,
    pot: settings.sheetPotAlign === true,
    padding: Math.min(32, Math.max(0, Math.round(Number(settings.sheetPadding) || 0))),
    maxSize: settings.sheetMaxSizeMax === false ? Number(settings.sheetMaxSize) || 2048 : 0,
  };
}

/** Render the options that the atlas packer consumes and write changes to the project settings. */
export function buildAtlasSettings(settings, buildChoiceRow, onGodotChange) {
  const panel = document.createElement("div");
  panel.className = "fp-atlas-settings";
  const toggles = document.createElement("div");
  toggles.className = "fp-sheet-descriptors";
  const heading = document.createElement("strong");
  heading.textContent = "描述文件";
  toggles.append(heading);
  let syncButtons;
  function setTrim() {
    settings.sheetTrim = !atlasExportOptions(settings).trim;
    if (settings.sheetTrim && !Object.values(atlasExportOptions(settings).desc).some(Boolean)) {
      settings.sheetDescJson = true;
    }
  }
  function toggleDescriptor({ id, field }) {
    const { desc, trim } = atlasExportOptions(settings);
    if (trim && desc[id] && Object.values(desc).filter(Boolean).length === 1) return;
    settings[field] = !desc[id];
    if (id === "tres") onGodotChange?.(settings[field]);
  }

  const actions = [
    ["裁切透明边缘", () => atlasExportOptions(settings).trim, setTrim],
    [
      "2 的幂对齐",
      () => atlasExportOptions(settings).pot,
      () => {
        settings.sheetPotAlign = !atlasExportOptions(settings).pot;
      },
    ],
    ...descriptors.map((descriptor) => [
      descriptor.label,
      () => atlasExportOptions(settings).desc[descriptor.id],
      () => toggleDescriptor(descriptor),
    ]),
  ];
  const buttons = actions.map(([label, active, run], index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "fp-sheet-checkbox";
    button.setAttribute("aria-label", label);
    button.textContent =
      {
        裁切透明边缘: "去除透明边距",
        "2 的幂对齐": "2ⁿ 对齐",
        TPSheet: "tpsheet (Godot)",
        "TPSheet (Unity)": "tpsheet (Unity)",
        Plist: "plist",
      }[label] || label;
    button.addEventListener("click", () => {
      run();
      syncButtons();
    });
    if (index >= 2) toggles.append(button);
    return { button, active };
  });
  syncButtons = () => {
    for (const { button, active } of buttons) {
      const selected = active();
      button.setAttribute("aria-pressed", String(selected));
    }
  };
  syncButtons();

  const size = atlasExportOptions(settings).maxSize;
  const sizes = [...new Set([512, 1024, 2048, 4096, 8192, size])].filter(Boolean).sort((a, b) => a - b);
  const sizeRow = buildChoiceRow(
    "图集尺寸",
    [...sizes.map((value) => [String(value), value]), ["最大", 0]],
    size,
    (value) => {
      settings.sheetMaxSizeMax = value === 0;
      if (value > 0) settings.sheetMaxSize = value;
    },
  );
  const spacing = document.createElement("label");
  spacing.className = "fp-sheet-spacing";
  spacing.textContent = "间距 ";
  const input = document.createElement("input");
  input.type = "number";
  input.min = "0";
  input.max = "32";
  input.value = String(atlasExportOptions(settings).padding);
  input.addEventListener("input", () => {
    settings.sheetPadding = input.valueAsNumber;
  });
  input.addEventListener("change", () => {
    input.value = String(atlasExportOptions(settings).padding);
    settings.sheetPadding = input.valueAsNumber;
  });
  input.setAttribute("aria-label", "间距");
  spacing.append(scrubExportNumber(input, "sheet-padding-input-wrap"), "px");
  panel.append(sizeRow, buttons[1].button, spacing, buttons[0].button, toggles);
  return panel;
}
