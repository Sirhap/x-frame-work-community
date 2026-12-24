const angles = [0, 5, 15, 45];
const label = (degrees) => degrees ? degrees + "°" : "关闭";

/** Project onto the nearest allowed ray, without extending the edge past the pointer. */
export function snapPolygonVertex(start, end, degrees) {
  if (!start || !degrees) return end;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const step = degrees * Math.PI / 180;
  const angle = Math.round(Math.atan2(dy, dx) / step) * step;
  const ux = Math.cos(angle);
  const uy = Math.sin(angle);
  const projection = dx * ux + dy * uy;
  return { x: start.x + ux * projection, y: start.y + uy * projection };
}

/** The angle chooser sits next to the panel on desktop and stays in the viewport on phones. */
export function setupPolygonCard(panel, { undo, cancel, finish, redraw }) {
  const details = panel.querySelector("details");
  const row = document.createElement("div");
  row.className = "polygon-vertex-actions";
  row.innerHTML = `
    <button type="button" title="Backspace">撤销上一点</button>
    <button type="button" title="Esc">取消</button>
    <button type="button" title="Enter">完成</button>`;
  details.append(row);
  const [undoButton, cancelButton, finishButton] = row.children;
  undoButton.onclick = undo;
  cancelButton.onclick = cancel;
  finishButton.onclick = finish;

  const trigger = panel.querySelector("[data-snap]");
  const popup = document.createElement("div");
  popup.className = "polygon-angles";
  popup.popover = "auto";
  popup.setAttribute("role", "group");
  popup.setAttribute("aria-label", "多边形角度吸附选项");
  popup.innerHTML = '<header>角度吸附:<button type="button" aria-label="关闭角度选项">✕</button></header>';
  popup.querySelector("button").onclick = () => popup.hidePopover();
  panel.append(popup);
  trigger.popoverTargetElement = popup;
  popup.onbeforetoggle = (event) => {
    const open = event.newState === "open";
    trigger.setAttribute("aria-expanded", String(open));
    if (!open) return;
    const box = details.getBoundingClientRect();
    popup.style.left = Math.max(8, Math.min(box.right + 4, innerWidth - 210)) + "px";
    popup.style.top = Math.max(8, Math.min(box.top, innerHeight - 200)) + "px";
  };
  let angle = 0;
  const buttons = angles.map((value) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label(value);
    button.onclick = () => setAngle(value);
    popup.append(button);
    return button;
  });
  function setAngle(value) {
    angle = value;
    trigger.textContent = label(value);
    buttons.forEach((button, i) => button.setAttribute("aria-pressed", String(angles[i] === value)));
    if (popup.matches(":popover-open")) popup.hidePopover();
    redraw();
  }
  trigger.textContent = label(angle);
  buttons[0].setAttribute("aria-pressed", "true");

  return {
    get degrees() { return angle; },
    cycle() { setAngle(angles[(angles.indexOf(angle) + 1) % angles.length]); },
    sync(count) {
      undoButton.disabled = cancelButton.disabled = !count;
      finishButton.disabled = count < 3;
    },
    closeChooser() {
      if (!popup.matches(":popover-open")) return false;
      popup.hidePopover();
      return true;
    },
  };
}
