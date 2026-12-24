import { readProjectDestination } from "../core/project-destination.mjs";
import { listRecentProjects, readRecentProject, removeRecentProject } from "../core/recent-projects.mjs";

function action(label) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  return button;
}

/** Bind the recent projects entry beside the existing project controls. */
export function mountRecentProjectsMenu(anchor, { openProject, hasWorkspace }) {
  const container = document.createElement("div");
  container.className = "recent-projects-dropdown";
  container.hidden = true;
  const trigger = action("打开最近工程");
  trigger.className = "recent-projects-trigger";
  trigger.setAttribute("aria-expanded", "false");
  const list = document.createElement("div");
  list.className = "recent-projects-menu";
  list.hidden = true;
  container.append(trigger, list);
  anchor.after(container);

  function setExpanded(expanded) {
    list.hidden = !expanded;
    trigger.setAttribute("aria-expanded", String(expanded));
  }
  trigger.addEventListener("click", () => setExpanded(list.hidden));
  container.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || list.hidden) return;
    setExpanded(false);
    trigger.focus();
  });
  container.addEventListener("focusout", (event) => {
    if (!container.contains(event.relatedTarget)) setExpanded(false);
  });

  async function open(entry, button) {
    if (hasWorkspace() && !globalThis.confirm("打开最近工程会替换当前工作区。继续打开？")) return;
    button.disabled = true;
    try {
      const current = await readProjectDestination(entry.handle);
      if (current) {
        setExpanded(false);
        await openProject(current, entry.handle);
        return;
      }
      const snapshot = await readRecentProject(entry.id);
      if (!(snapshot instanceof Blob)) throw new Error("最近工程副本无法读取");
      const file = new File([snapshot], entry.fileName, { type: snapshot.type });
      setExpanded(false);
      await openProject(file);
    } catch (error) {
      globalThis.alert?.(`打开最近工程失败：${error.message}`);
    } finally {
      button.disabled = false;
    }
  }

  async function remove(entry, button) {
    if (!globalThis.confirm(`从最近工程移除「${entry.name}」的本地副本？`)) return;
    button.disabled = true;
    try {
      await removeRecentProject(entry.id);
      await refresh();
      if (!container.hidden) trigger.focus();
    } catch (error) {
      globalThis.alert?.(`移除最近工程失败：${error.message}`);
      button.disabled = false;
    }
  }

  async function refresh() {
    const entries = await listRecentProjects();
    const date = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" });
    list.replaceChildren();
    for (const entry of entries) {
      const row = document.createElement("div");
      row.className = "recent-project-item";
      const openButton = action(entry.name);
      const info = document.createElement("span");
      info.textContent = `${entry.frameCount} 帧 · ${date.format(entry.updatedAt)}`;
      const removeButton = action("移除");
      removeButton.setAttribute("aria-label", `移除最近工程 ${entry.name}`);
      openButton.onclick = () => open(entry, openButton);
      removeButton.onclick = () => remove(entry, removeButton);
      row.append(openButton, info, removeButton);
      list.append(row);
    }
    container.hidden = entries.length === 0;
    if (!entries.length) setExpanded(false);
  }

  return refresh;
}
