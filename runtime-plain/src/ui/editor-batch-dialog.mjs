import { cycleDialogFocus } from "./editor-shortcuts.mjs";
import { mountBatchProgression } from "./editor-batch-progression.mjs";

/** Ask for batch settings. A null result leaves the editor session untouched. */
export function confirmBatchApply(
  overlay,
  {
    operations,
    canvasSize,
    frameCount,
    forwardCount,
    supportsSmart,
    untrackedCount,
  },
) {
  return confirmBatchAction(overlay, {
    title: "批量应用",
    text: `将 ${operations.length} 个操作应用到 ${frameCount} 帧？`,
    operations,
    canvasSize,
    forwardCount,
    supportsSmart,
    untrackedCount,
  });
}

/** Ask for confirmation before removing the last group of applied frame edits. */
export async function confirmBatchUndo(overlay) {
  return (
    (await confirmBatchAction(overlay, {
      title: "撤回批量应用",
      text: "撤回上次批量应用到其他帧的操作？",
    })) !== null
  );
}

/** Report the frames where the original sample region could not be identified. */
export function showSmartBatchReport(overlay, skipped, untrackedCount) {
  const messages = [];
  if (skipped.size) {
    const total = [...skipped.values()].reduce((sum, count) => sum + count, 0);
    messages.push(
      `有 ${skipped.size} 帧部分编辑操作寻找位置失败，已跳过（共涉及 ${total} 个编辑操作）`,
    );
  }
  if (untrackedCount) messages.push(`${untrackedCount} 个非智能操作本次未应用`);
  return confirmBatchAction(overlay, {
    title: "智能模式报告",
    text: messages.join("。"),
    report: true,
  });
}

function confirmBatchAction(
  overlay,
  {
    title,
    text,
    operations = [],
    canvasSize,
    forwardCount = 0,
    supportsSmart = false,
    untrackedCount = 0,
    report = false,
  },
) {
  const dialog = document.createElement("dialog");
  dialog.setAttribute("aria-label", title);
  dialog.className = "fp-editor-dialog";
  dialog.innerHTML = `
    <form method="dialog">
      <h3></h3>
      <div class="fp-editor-dialog-body">
        <p></p>
        <label data-smart-batch hidden><input type="checkbox" name="smart"> 智能模式</label>
        <div data-remaining hidden>
          <p>无法智能匹配的操作可以按当前编辑轨迹应用。</p>
          <label><input type="checkbox" name="applyRemaining"> 一起应用剩余 ${untrackedCount} 个编辑操作</label>
        </div>
        <fieldset data-progression hidden>
          <legend>递进规则</legend>
          <p>后续工作集帧按规则递进，当前帧及前置帧使用原始值。</p>
          <button type="button" data-add-progression>添加递进规则</button>
          <div data-progression-rows></div>
        </fieldset>
      </div>
      <footer>
        <button type="submit" value="cancel" autofocus formnovalidate>取消</button>
        <button type="submit" value="confirm">确定</button>
      </footer>
    </form>`;
  dialog.querySelector("h3").textContent = title;
  dialog.querySelector("p").textContent = text;
  dialog.querySelector("[data-smart-batch]").hidden = !supportsSmart;
  dialog.querySelector('[value="cancel"]').hidden = report;
  const smart = dialog.querySelector('[name="smart"]');
  const remaining = dialog.querySelector("[data-remaining]");
  smart.addEventListener("change", () => {
    remaining.hidden = !smart.checked || untrackedCount === 0;
    if (remaining.hidden) remaining.querySelector("input").checked = false;
  });
  const readRules = mountBatchProgression(
    dialog.querySelector("[data-progression]"),
    operations,
    forwardCount,
    canvasSize,
  );
  dialog.addEventListener("keydown", cycleDialogFocus);
  overlay.append(dialog);
  return new Promise((resolve) => {
    dialog.addEventListener(
      "close",
      () => {
        const settings =
          dialog.returnValue === "confirm"
            ? {
                rules: readRules(),
                smart: smart.checked,
                applyBlindUnsmart:
                  smart.checked && remaining.querySelector("input").checked,
              }
            : null;
        dialog.remove();
        resolve(settings);
      },
      { once: true },
    );
    dialog.showModal();
  });
}
