const SKIP_SINGLE = "fp.organizer.skipSingleDeleteConfirm";

function maySkipSingle() {
  try {
    return sessionStorage.getItem(SKIP_SINGLE) === "1";
  } catch {
    // Storage can be disabled in private windows. In that case always ask.
    return false;
  }
}

/** The corner X is the only action eligible for a per-tab opt-out. Toolbar and
 * keyboard deletions still require confirmation, even with only one highlight. */
export function confirmOrganizerDeletion(root, kind, count, total, signal) {
  if (signal.aborted || root.querySelector(".fp-organizer-delete")) return false;
  const single = kind === "single";
  if (single && maySkipSingle()) return true;
  const [title, content] = {
    single: ["是否确定删除？", "可通过「撤销删除」恢复本次删除。"],
    highlighted: ["删除选中的帧？", `将删除 ${count} 帧。可通过「撤销删除」恢复。`],
    excluded: ["删除未加入工作集的帧？", `将删除 ${count} 帧（未加入工作集），保留 ${total - count} 帧。`],
  }[kind];
  const dialog = document.createElement("dialog");
  dialog.className = "fp-organizer-delete";
  dialog.setAttribute("aria-label", title);
  dialog.setAttribute("aria-describedby", "fp-deletion-summary");
  dialog.innerHTML = `
    <form method="dialog">
      <h3>${title}</h3>
      <p id="fp-deletion-summary">${content}</p>
      ${single ? '<label><input type="checkbox">本次会话不再提示</label>' : ""}
      <footer>
        <button value="cancel" autofocus>取消</button>
        <button value="delete">${single ? "删除" : "确认删除"}</button>
      </footer>
    </form>`;
  root.append(dialog);
  // Deletion is a blocking choice. Neither backdrop clicks nor Escape can confirm it.
  dialog.oncancel = (event) => event.preventDefault();
  return new Promise((resolve) => {
    const abort = () => finish(false);
    function finish(confirmed) {
      signal.removeEventListener("abort", abort);
      dialog.onclose = null;
      dialog.remove();
      if (confirmed && dialog.querySelector("input")?.checked) {
        try {
          sessionStorage.setItem(SKIP_SINGLE, "1");
        } catch {
          // Confirming the current deletion does not depend on storing the preference.
        }
      }
      resolve(confirmed);
    }
    signal.addEventListener("abort", abort, { once: true });
    dialog.onclose = () => finish(dialog.returnValue === "delete");
    dialog.showModal();
  });
}
