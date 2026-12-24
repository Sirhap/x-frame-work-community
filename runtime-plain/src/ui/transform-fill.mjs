const descriptions = {
  brush: "用当前笔刷色填充变换后的露空区域",
  current: "原位保留本帧当前画面——内容被复制而非移动",
  original: "使用原始帧画面填充变换后的露空区域",
};

/** Keep the select as the form's sole value, including for replay and non-popover browsers. */
export function mountTransformFill(select) {
  if (!("showPopover" in HTMLElement.prototype)) return;
  const row = select.closest("label");
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "transform-fill-btn";
  row.after(select);
  row.append(trigger);
  select.tabIndex = -1;
  select.setAttribute("aria-hidden", "true");

  const popup = document.createElement("div");
  popup.className = "transform-fill-popup";
  popup.popover = "auto";
  popup.setAttribute("role", "group");
  popup.setAttribute("aria-label", "选择填充方式");
  popup.innerHTML =
    '<header>选择填充方式:<button type="button" aria-label="关闭填充方式">✕</button></header>';
  select.closest("dialog").append(popup);
  trigger.popoverTargetElement = popup;
  trigger.setAttribute("aria-expanded", "false");
  popup.onbeforetoggle = (event) => {
    const open = event.newState === "open";
    trigger.setAttribute("aria-expanded", String(open));
    if (!open) return;
    const box = select.form.getBoundingClientRect();
    popup.style.left = Math.max(8, Math.min(box.right - 210, innerWidth - 210)) + "px";
    popup.style.top = Math.max(8, Math.min(box.top + 1, innerHeight - 244)) + "px";
  };
  function close() {
    popup.hidePopover();
    trigger.focus({ preventScroll: true });
  }
  popup.querySelector("button").onclick = close;
  const choices = Array.from(select.options, (option) => {
    const button = document.createElement("button");
    button.type = "button";
    const description = document.createElement("span");
    description.textContent = descriptions[option.value];
    button.append(option.label, description);
    button.onclick = () => {
      close();
      if (option.selected) return;
      select.value = option.value;
      select.dispatchEvent(new Event("input", { bubbles: true }));
      select.dispatchEvent(new Event("change", { bubbles: true }));
    };
    popup.append(button);
    return button;
  });
  function sync() {
    trigger.textContent = select.selectedOptions[0].label;
    trigger.setAttribute("aria-label", "填充方式：" + trigger.textContent);
    choices.forEach((button, index) => {
      button.setAttribute("aria-pressed", String(index === select.selectedIndex));
    });
  }
  select.addEventListener("input", sync);
  sync();
}
