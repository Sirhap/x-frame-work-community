const bindings = [
  ["M", "矩形选区", "rectSelection"],
  ["L", "套索", "lasso"],
  ["Shift+L", "多边形套索", "polygon"],
  ["Tab", "切换选区、混合模式或还原目标", "cycleForward"],
  ["Shift+Tab", "反向切换模式", "cycleBackward"],
  ["W", "魔棒", "wand"],
  ["B", "画笔", "brush"],
  ["I", "取色", "eyedropper"],
  ["E", "橡皮擦", "eraser"],
  ["G", "填充", "fill"],
  ["Shift+G", "透明填充", "clearFill"],
  ["V", "变换", "transform"],
  ["Ctrl+Alt+T", "变换", "transform"],
  ["Ctrl+A", "全选", "selectAll"],
  ["Ctrl+D", "取消选区", "deselect"],
  ["Ctrl+Shift+I", "反选", "invertSelection"],
  ["Alt+M", "移动选择框", "moveMarquee"],
  ["Ctrl+H", "显示或隐藏选区轮廓", "toggleOutline"],
  ["Ctrl+I", "反相", "invert"],
  ["Ctrl+L", "色阶", "levels"],
  ["Ctrl+M", "曲线", "curves"],
  ["Ctrl+U", "色相与饱和度", "hueSaturation"],
  ["Ctrl+Shift+Y", "亮度与对比度", "brightnessContrast"],
  ["Ctrl+J", "复制到新图层", "copyLayer"],
  ["Ctrl+Shift+J", "剪切到新图层", "cutLayer"],
  ["Alt+N", "新建图层", "newLayer"],
  ["Ctrl+S", "保存", "save"],
  ["Ctrl+Z", "撤销", "undo"],
  ["Ctrl+Y", "重做", "redo"],
  ["Ctrl+Shift+Z", "重做", "redo"],
  ["Ctrl+0", "适应画布", "fit"],
  ["Ctrl+1", "实际尺寸", "actual"],
  ["Ctrl+=", "放大", "zoomIn"],
  ["Ctrl+-", "缩小", "zoomOut"],
  ["[", "减小画笔", "smaller"],
  ["]", "增大画笔", "larger"],
  ["Shift+[", "降低硬度", "softer"],
  ["Shift+]", "提高硬度", "harder"],
  ["ArrowLeft", "上一帧", "previous"],
  ["ArrowRight", "下一帧", "next"],
  ["?", "快捷键帮助", "help"],
];
const actions = new Map(bindings.map(([key, , action]) => [key.toLowerCase(), action]));

/** Normalize Command and Control while preserving native editing and IME input in form fields. */
export function shortcutFor(event) {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.target.closest?.("input, textarea, select, [contenteditable=true]")
  )
    return;
  const mod = event.ctrlKey || event.metaKey;
  if (!mod && !event.altKey && (event.key === "?" || (event.shiftKey && event.code === "Slash"))) return "help";
  if (mod && !event.altKey && event.key === "+") return "zoomIn";
  const key = event.key === "{" ? "[" : event.key === "}" ? "]" : event.key.toLowerCase();
  return actions.get(
    (mod ? "ctrl+" : "") + (event.altKey ? "alt+" : "") + (event.shiftKey ? "shift+" : "") + key,
  );
}

/** Make a non-native tool trigger accessible without intercepting child inputs. */
export function bindKeyboardButton(button) {
  if (!button || button.tagName === "BUTTON") return;
  button.setAttribute("role", "button");
  button.tabIndex = 0;
  button.addEventListener("keydown", (event) => {
    if (event.target !== button || !["Enter", " "].includes(event.key)) return;
    event.preventDefault();
    if (!event.repeat) button.click();
  });
}

/** Wrap only at Tab boundaries, using the current controls as batch rules are added or removed. */
export function cycleDialogFocus(event) {
  if (event.key !== "Tab" || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
  const dialog = event.currentTarget;
  const stops = [...dialog.querySelectorAll("button, input, select, textarea, [tabindex]")].filter(
    (field) => field.tabIndex >= 0 && !field.matches(":disabled, input[type=radio]:not(:checked)") &&
      field.getClientRects().length,
  );
  const first = stops[0];
  const last = stops.at(-1);
  if (event.target === dialog || event.target === (event.shiftKey ? first : last)) {
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }
}

/** Help derives its entries from the active bindings and returns focus on every closing path. */
export function showEditorShortcuts(host, trigger) {
  // Escape closes the native dialog synchronously, but its close event may arrive after the next key.
  const previous = host.querySelector(".fp-shortcut-help");
  if (previous?.open) return;
  previous?.remove();
  const dialog = document.createElement("dialog");
  dialog.className = "fp-editor-dialog fp-shortcut-help";
  dialog.setAttribute("aria-label", "快捷键");
  dialog.addEventListener("keydown", cycleDialogFocus);
  dialog.innerHTML = `
    <header>
      <strong>编辑器快捷键</strong><button autofocus type="button">关闭</button>
    </header>
    <div class="fp-editor-dialog-body" role="region" aria-label="快捷键列表" tabindex="0">
      <p>Mac 可用 ⌘ 代替 Ctrl。Esc 先关闭面板或取消选区，再退出编辑器。</p>
      <div class="fp-shortcut-list"></div>
    </div>
    <footer>滚轮缩放 · 空格 + 左键拖动平移（也可用右键或中键）</footer>`;
  const grid = dialog.querySelector(".fp-shortcut-list");
  for (const [key, label] of bindings) {
    const shortcut = document.createElement("kbd");
    shortcut.textContent = key.replace("ArrowLeft", "←").replace("ArrowRight", "→");
    const description = document.createElement("span");
    description.textContent = label;
    grid.append(shortcut, description);
  }
  dialog.querySelector("button").onclick = () => dialog.close();
  dialog.onkeydown = (event) => {
    if (shortcutFor(event) === "help") {
      event.preventDefault();
      dialog.close();
    }
    event.stopPropagation();
  };
  dialog.onclick = (event) => {
    if (event.target === dialog) dialog.close();
  };
  dialog.onclose = () => {
    if (!dialog.isConnected) return;
    dialog.remove();
    if (document.activeElement === document.body || !document.activeElement) trigger.focus();
  };
  host.append(dialog);
  dialog.showModal();
}
