const snapshotFields = ["id", "kind", "name", "visible", "locked", "order", "archivedBy"];

function copyLayerSnapshot(layer) {
  if (layer == null) return null;
  const snapshot = {};
  for (const field of snapshotFields) {
    if (layer[field] !== undefined) snapshot[field] = layer[field];
  }
  return snapshot;
}

export function isStructureShape(snapshot) {
  return (
    snapshot != null &&
    typeof snapshot === "object" &&
    Array.isArray(snapshot.struct) &&
    snapshot.struct.length > 0 &&
    Array.isArray(snapshot.archived)
  );
}

/** Keep the persisted layer fields and detach the snapshot from live editor state. */
export function normalizeStructureSnapshot(snapshot) {
  if (snapshot == null) return null;
  return {
    struct: Array.isArray(snapshot.struct) ? snapshot.struct.map(copyLayerSnapshot) : [],
    archived: Array.isArray(snapshot.archived) ? snapshot.archived.map(copyLayerSnapshot) : [],
    activeLayerId: typeof snapshot.activeLayerId === "string" ? snapshot.activeLayerId : null,
  };
}

export function buildStructureSnapshot(layerStructure, activeLayerId) {
  return normalizeStructureSnapshot({
    struct: layerStructure?.struct,
    archived: layerStructure?.archived,
    activeLayerId,
  });
}

function sameLayer(left, right) {
  if (left == null || right == null) return left === right;
  return (
    left.id === right.id &&
    (left.name ?? null) === (right.name ?? null) &&
    (left.visible !== false) === (right.visible !== false)
  );
}

function archiveOrder(value) {
  return Number.isInteger(value) ? value : null;
}

/** Compare replayed structure. Layer locks and the active selection are tracked separately. */
export function sameStructure(left, right) {
  if (!isStructureShape(left) || !isStructureShape(right)) return false;
  if (left.struct.length !== right.struct.length || left.archived.length !== right.archived.length)
    return false;
  for (const [index, layer] of left.struct.entries()) {
    if (!sameLayer(layer, right.struct[index])) return false;
  }
  for (const [index, layer] of left.archived.entries()) {
    const other = right.archived[index];
    if (!sameLayer(layer, other)) return false;
    if (archiveOrder(layer?.order) !== archiveOrder(other?.order)) return false;
    if (archiveOrder(layer?.archivedBy) !== archiveOrder(other?.archivedBy)) return false;
  }
  return true;
}

function validatedStepSeqs(step) {
  if (step == null || typeof step !== "object" || !Array.isArray(step.seqs)) return null;
  const hasSide = isStructureShape(step.side);
  if ((!hasSide && step.side != null) || (!hasSide && step.seqs.length === 0)) return null;

  let previous = 0;
  for (const seq of step.seqs) {
    if (!Number.isInteger(seq) || seq <= previous) return null;
    previous = seq;
  }
  return step.seqs.slice();
}

export function isValidUndoStep(step) {
  return validatedStepSeqs(step) !== null;
}

/** Validate and copy a saved history, preserving structure-only steps and grouped operations. */
export function validateHistory(history) {
  if (history == null || typeof history !== "object" || !isStructureShape(history.start)) return null;
  if (!Array.isArray(history.steps) || history.steps.length === 0) return null;

  let lastSeq = 0;
  const steps = [];
  for (const step of history.steps) {
    const seqs = validatedStepSeqs(step);
    if (!seqs) return null;
    if (seqs.length > 0) {
      if (seqs[0] <= lastSeq) return null;
      lastSeq = seqs.at(-1);
    }
    const normalized = { seqs };
    if (isStructureShape(step.side)) normalized.side = normalizeStructureSnapshot(step.side);
    steps.push(normalized);
  }
  return { start: normalizeStructureSnapshot(history.start), steps };
}

function historyIndex(steps, fromIndex) {
  return Number.isInteger(fromIndex) && fromIndex > 0 ? Math.min(fromIndex, steps.length) : 0;
}

export function lastStepIndexAtOrBelowSeq(historySteps, fallbackSeq, fromIndex) {
  const steps = Array.isArray(historySteps) ? historySteps : [];
  for (let index = historyIndex(steps, fromIndex) - 1; index >= 0; index--) {
    const seqs = steps[index]?.seqs;
    if (Array.isArray(seqs) && seqs.length > 0) return seqs.at(-1);
  }
  return Number.isInteger(fallbackSeq) && fallbackSeq > 0 ? fallbackSeq : 0;
}

export function structureAtStepIndex(historySteps, fallback, fromIndex) {
  const steps = Array.isArray(historySteps) ? historySteps : [];
  for (let index = historyIndex(steps, fromIndex) - 1; index >= 0; index--) {
    const side = steps[index]?.side;
    if (isStructureShape(side)) return side;
  }
  return fallback ?? null;
}

export function structureAtStackTop(steps, fallback) {
  return structureAtStepIndex(steps, fallback, Array.isArray(steps) ? steps.length : 0);
}

export function stepHasOps(step) {
  return step != null && (step.op != null || (Array.isArray(step.seqs) && step.seqs.length > 0));
}

/** Ensure the ordered undo steps cover exactly the operation chain being saved. */
export function stepsCoverOpsExactly(historySteps, operations) {
  const steps = Array.isArray(historySteps) ? historySteps : [];
  const ops = Array.isArray(operations) ? operations : [];
  let opIndex = 0;
  for (const step of steps) {
    if (!Array.isArray(step?.seqs)) continue;
    for (const seq of step.seqs) {
      if (!Number.isInteger(seq)) continue;
      if (ops[opIndex]?.seq !== seq) return false;
      opIndex++;
    }
  }
  return opIndex === ops.length;
}

export const historySourceKinds = Object.freeze({ HISTORY: "history", LEGACY: "legacy", NONE: "none" });

/** Resolve structural and content changes from current or legacy edit-session snapshots. */
export function projectSnapshotHistory(snapshot) {
  const history = validateHistory(snapshot?.history);
  const hasLegacyFields =
    snapshot != null &&
    (snapshot.structBefore != null ||
      snapshot.structAfter != null ||
      typeof snapshot.hasContentOps === "boolean");
  if (history) {
    const top = structureAtStackTop(history.steps, history.start);
    return {
      source: historySourceKinds.HISTORY,
      start: history.start,
      top,
      replaceWhole: false,
      structureChanged: !sameStructure(history.start, top),
      hasContent: history.steps.some((step) => step.seqs.length > 0),
      ambiguous: hasLegacyFields,
      history,
    };
  }

  const start = snapshot?.structBefore ?? null;
  const top = snapshot?.structAfter ?? null;
  const hasStart = Array.isArray(start?.struct) && start.struct.length > 0;
  return {
    source: hasLegacyFields ? historySourceKinds.LEGACY : historySourceKinds.NONE,
    start,
    top,
    replaceWhole: top == null,
    structureChanged: hasStart,
    hasContent: typeof snapshot?.hasContentOps === "boolean" ? snapshot.hasContentOps : !hasStart,
    ambiguous: false,
    history: null,
  };
}

function filterHistorySteps(steps, operationsBySequence) {
  let missingCount = 0;
  const retained = [];
  for (const step of steps) {
    const seqs = step.seqs.filter((seq) => operationsBySequence.has(seq));
    missingCount += step.seqs.length - seqs.length;
    if (step.side) retained.push({ seqs, side: step.side });
    else if (seqs.length) retained.push({ seqs });
  }
  return { retained, missingCount };
}

/** Restore saved undo groups against the actual operation chain before attaching editor-only state. */
export function rebuildHistorySteps(history, operations, currentStructure, isCrossFrameOperation) {
  const diagnostics = [];
  const fallback = { start: null, steps: null, diagnostics };
  if (history == null) return fallback;
  const validated = validateHistory(history);
  if (!validated) {
    diagnostics.push({
      code: "history-shape-invalid",
      detail: "history 形状非法（start / steps / 步内升序 / 步间递增 / side 合法性）",
    });
    return fallback;
  }

  const ops = Array.isArray(operations) ? operations : [];
  const opsBySequence = new Map();
  for (const op of ops) {
    if (Number.isInteger(op?.seq) && !opsBySequence.has(op.seq)) opsBySequence.set(op.seq, op);
  }
  const { retained: steps, missingCount } = filterHistorySteps(validated.steps, opsBySequence);
  if (missingCount) {
    diagnostics.push({ code: "history-ghost-seq", detail: "剔除不在链上的 seq：count=" + missingCount });
  }

  const covered = new Set();
  let lastCovered = 0;
  for (const step of steps) {
    const crossFrameCount = step.seqs.filter((seq) => isCrossFrameOperation(opsBySequence.get(seq))).length;
    if (crossFrameCount > 1) {
      diagnostics.push({
        code: "history-multi-carrier",
        detail: "单步含 " + crossFrameCount + " 条跨帧载体（Step.op 是单数，无法表达）",
      });
      return fallback;
    }
    for (const seq of step.seqs) {
      covered.add(seq);
      lastCovered = seq;
    }
  }

  const laterOps = [];
  for (const op of ops) {
    const seq = op?.seq;
    if (!Number.isInteger(seq) || covered.has(seq)) continue;
    if (seq <= lastCovered - 1) {
      diagnostics.push({
        code: "history-uncovered-gap",
        detail: "未覆盖且早于已覆盖最大值：seq=" + seq + "（上限 " + lastCovered + "）",
      });
      return fallback;
    }
    if (seq > lastCovered) laterOps.push(seq);
  }
  if (laterOps.length > 0) {
    laterOps.sort((left, right) => left - right);
    for (const seq of laterOps) steps.push({ seqs: [seq] });
    diagnostics.push({
      code: "history-uncovered-ops",
      detail: "未覆盖的晚到 op 追加到末尾：count=" + laterOps.length,
    });
  }

  if (!sameStructure(structureAtStackTop(steps, validated.start), currentStructure)) {
    diagnostics.push({ code: "history-tail-mismatch", detail: "尾侧 ≠ 当前结构（存在未登记的结构侧变化）" });
    return fallback;
  }
  return { start: validated.start, steps, diagnostics };
}
