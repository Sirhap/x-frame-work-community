const workflowStages = [
  ["intake", "取帧", "导入与切分", "M5 3h10v14H5z M5 7h3 M5 13h3 M12 7h3 M12 13h3"],
  ["edit", "编辑", "逐帧调整", "m4 13 8-8 3 3-8 8H4z m7-7 3 3"],
  ["organize", "整理", "工作集与顺序", "M3 4h5v5H3z M12 4h5v5h-5z M3 12h5v5H3z M12 12h5v5h-5z"],
  ["export", "导出", "格式与成品", "M10 3v10 m-4-4 4 4 4-4 M4 13v4h12v-4"],
];

export function workbenchHeading(compact = false) {
  return `<header class="workspace-heading" ${compact ? "data-compact" : ""}>
    <div class="studio-heading-main">
      <div><span class="workspace-kicker">X-FRAME / FRAME STUDIO</span><h1>帧动画工作台</h1>
      <p>导入素材，逐帧编辑，再输出到你需要的格式。</p></div>
      <span class="workspace-privacy">本机处理</span>
    </div>
    <nav class="studio-flow" aria-label="工作流程">
      <div class="studio-flow-title" aria-hidden="true">工作流程</div>
      <ol>${workflowStages.map(([stage, label, description, icon]) => `
        <li><button type="button" data-flow-stage="${stage}" aria-label="前往${label}">
          <span class="studio-flow-icon" aria-hidden="true"><svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><path d="${icon}"/></svg></span>
          <span class="studio-flow-text"><span>${label}</span><small>${description}</small></span>
        </button></li>`).join("")}</ol>
    </nav>
  </header>`;
}

export function workbenchCards(root) {
  return [...root.querySelectorAll(".page-body > .step-card")];
}

/** Update state without replacing focused controls or the persistent workflow rail. */
export function syncWorkbenchNav(root, state, { hasFrames, canExport }) {
  const [intake, work, exportCard] = workbenchCards(root);
  if (!intake || !work || !exportCard) return;
  intake.id = "studio-step-intake";
  work.id = "studio-step-work";
  exportCard.id = "studio-step-export";
  const nav = root.querySelector(".studio-flow");
  const header = root.querySelector(".app-header-inner");
  const actions = root.querySelector(".app-header-right");
  if (nav && header && actions && nav.parentElement !== header) header.insertBefore(nav, actions);
  // Export keeps its card across renders, but only the fresh work header has current frame actions.
  const frameActions = work.querySelector(".step2-header-actions");
  if (frameActions) {
    exportCard.querySelector(".step2-header-actions")?.remove();
    if (state === "export") exportCard.querySelector(":scope > .step-header").append(frameActions);
  }
  root.querySelector(".page-body").dataset.studioStage = state;
  for (const [card, active] of [[intake, state === "intake"], [work, state === "edit" || state === "organize"], [exportCard, state === "export"]]) {
    card.inert = !active;
  }
  const inWorkbench = !work.classList.contains("step-inactive");
  const available = {
    intake: true,
    edit: inWorkbench && hasFrames,
    organize: inWorkbench,
    export: inWorkbench && canExport,
  };
  for (const button of root.querySelectorAll(".studio-flow button")) {
    const stage = button.dataset.flowStage;
    button.disabled = !available[stage] && stage !== state;
    button.setAttribute("aria-controls", stage === "intake" ? intake.id : stage === "export" ? exportCard.id : work.id);
    if (stage === state) button.setAttribute("aria-current", "step");
    else button.removeAttribute("aria-current");
  }
}
