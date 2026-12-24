/**
 * A target-only batch runs after the source edit is committed. Retry the same
 * journal with a fresh cancellation signal, without recording the source twice.
 * @param {number} total Number of target frames, excluding the source.
 * @param {(task: {signal: AbortSignal, onProgress: (done: number) => void}) => Promise<void>} run
 * @returns {Promise<boolean>} False when the user dismisses the cancelled task.
 */
export async function runBatchWithProgress(total, run) {
  const dialog = document.createElement("dialog");
  dialog.setAttribute("aria-label", "批量应用进度");
  dialog.className = "fp-editor-dialog fp-batch-progress";
  dialog.innerHTML = `
    <div class="fp-batch-progress-row">
      <strong>批量渲染</strong>
      <p role="status"></p>
      <span data-percent aria-hidden="true">0%</span>
      <button type="button" data-cancel aria-label="取消批量应用">取消</button>
      <button type="button" data-close hidden>关闭</button>
      <button type="button" data-retry hidden>重试</button>
    </div>
    <progress aria-label="已处理目标帧" value="0"></progress>`;
  const label = dialog.querySelector('[role="status"]');
  const progress = dialog.querySelector("progress");
  const percent = dialog.querySelector("[data-percent]");
  const cancel = dialog.querySelector("[data-cancel]");
  const close = dialog.querySelector("[data-close]");
  const retry = dialog.querySelector("[data-retry]");
  function afterFirstPaint() {
    if (document.hidden) return Promise.resolve();
    return new Promise((resolve) => {
      // Give the browser a paint before decode/replay starts, without stalling
      // work if the tab goes to the background between animation frames.
      let frame;
      const finish = () => {
        clearTimeout(fallback);
        cancelAnimationFrame(frame);
        resolve();
      };
      const fallback = setTimeout(finish, 80);
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(finish);
      });
    });
  }
  progress.max = total;
  dialog.addEventListener("keydown", (event) => event.stopPropagation());
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    if (cancel.hidden) close.click();
    else cancel.click();
  });
  // The editor stays inert while it is updating all target canvases.
  document.body.append(dialog);
  try {
    while (true) {
      const controller = new AbortController();
      const { signal } = controller;
      function onProgress(done) {
        if (signal.aborted) return;
        progress.value = done;
        percent.textContent = `${Math.round(progress.position * 100)}%`;
        label.textContent = `已处理 ${done} / ${total} 帧`;
      }
      delete dialog.dataset.state;
      cancel.hidden = progress.hidden = percent.hidden = false;
      close.hidden = retry.hidden = true;
      cancel.disabled = false;
      cancel.onclick = () => {
        controller.abort();
        cancel.disabled = true;
        label.textContent = "正在取消批量应用…";
      };
      onProgress(0);
      if (!dialog.open) dialog.showModal();
      cancel.focus();
      await afterFirstPaint();
      if (!signal.aborted) await run({ signal, onProgress });
      if (!signal.aborted) return true;

      label.textContent = "已取消批量应用，保留当前帧编辑，其他帧未更改。";
      dialog.dataset.state = "cancelled";
      cancel.hidden = progress.hidden = percent.hidden = true;
      close.hidden = retry.hidden = false;
      close.focus();
      const retryRequested = await new Promise((resolve) => {
        retry.onclick = () => resolve(true);
        close.onclick = () => resolve(false);
      });
      if (!retryRequested) return false;
    }
  } finally {
    dialog.close();
    dialog.remove();
  }
}
