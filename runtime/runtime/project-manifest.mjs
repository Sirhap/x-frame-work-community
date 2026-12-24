let logManifestWarning = () => {};
let logMigrationWarning = () => {};

/** Use the page logger for save and migration warnings. */
export function setProjectLoggers({ log, warn } = {}) {
  if (log) logManifestWarning = log;
  if (warn) logMigrationWarning = warn;
}

// 基础常量
const BASE_LAYER = Object.freeze({
  id: "L0",
  name: null,
  visible: true,
  locked: false,
  kind: "base",
});

/** 默认图层注册表：返回 [{ id:"L0", name:null, visible:true, locked:false, kind:"base" }] */
export function defaultLayerRegistry() {
  return [{ ...BASE_LAYER }];
}

// 字节工具
/** 是否“类字节数组”：非空判断 length 为 number */
function isByteArray(value) {
  return null != value && "number" == typeof value.length;
}

/** 把任意视图/缓冲/数组转 Uint8Array；不可转换则 null */
export function toUint8(value) {
  return null == value
    ? null
    : value instanceof Uint8Array
      ? value
      : value instanceof ArrayBuffer
        ? new Uint8Array(value)
        : ArrayBuffer.isView(value)
          ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
          : Array.isArray(value)
            ? Uint8Array.from(value)
            : null;
}

/** 字节相等（转 Uint8Array 后逐字节；不可转换时退化到引用相等） */
function bytesEqual(a, b) {
  const ua = toUint8(a),
    ub = toUint8(b);
  if (null == ua || null == ub) return ua === ub;
  if (ua.length !== ub.length) return false;
  for (let i = 0; i < ua.length; i++) if (ua[i] !== ub[i]) return false;
  return true;
}

/** 把字节数组扩容到不小于 needed（翻倍扩容） */
function growByteArray(array, needed) {
  let cap = array.length > 0 ? array.length : 64;
  for (; cap < needed;) cap *= 2;
  const out = new Uint8Array(cap);
  return (out.set(array), out);
}

/** mask 资源文件名：resources/masks/<key>.rle */
function maskResourcePath(key) {
  return "resources/masks/" + key + ".rle";
}

// RLE 编码
/** mask 像素 -> RLE 三元组 [runLo, runHi, value]；非字节数组返回空 */
function encodeMaskRle(bytes) {
  if (!isByteArray(bytes)) return new Uint8Array(0);
  const length = bytes.length;
  let out = new Uint8Array(Math.max(24, 64)),
    offset = 0,
    i = 0;
  for (; i < length;) {
    const value = 255 & Number(bytes[i]);
    let run = 1;
    for (; i + run < length && run < 0xffff && (255 & Number(bytes[i + run])) === value;) run++;
    (offset + 3 > out.length && (out = growByteArray(out, 2 * out.length)),
      (out[offset] = 255 & run),
      (out[offset + 1] = (run >>> 8) & 255),
      (out[offset + 2] = value),
      (offset += 3),
      (i += run));
  }
  return offset === out.length ? out : out.subarray(0, offset);
}

/** RLE + 像素数 -> maskKey："m"+FNV1a32(hex8)+"-"+base36(pixels) */
function maskKeyOfRle(rle, pixels) {
  const bytes = toUint8(rle),
    count = Number.isInteger(pixels) && pixels >= 0 ? pixels : 0;
  if (null == bytes) return "m00000000-" + count.toString(36);
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) ((hash ^= bytes[i]), (hash = Math.imul(hash, 0x1000193) >>> 0));
  return "m" + (hash >>> 0).toString(16).padStart(8, "0") + "-" + count.toString(36);
}

// 遍历 ops
/** 遍历 frames 中每个 op（跳过 null），对每个非 null op 调 cb */
export function forEachOperation(frames, cb) {
  if (Array.isArray(frames) && "function" == typeof cb)
    for (const frame of frames) {
      const ops = null != frame && Array.isArray(frame.operations) ? frame.operations : null;
      if (null != ops) {
        for (const op of ops) null != op && cb(op);
      }
    }
}

/** 资源引用规范化：非空字符串返回本身，否则 null */
function normalizeResourceRef(ref) {
  return "string" == typeof ref && ref.length > 0 ? ref : null;
}

/** 取 op 的资源引用键：仅 bake / placeImage 类型有意义 */
export function opResourceRef(op) {
  return null == op
    ? null
    : "bake" === op.type || "placeImage" === op.type
      ? normalizeResourceRef(op.ref)
      : null;
}

// mask 表
/**
 * 构建 mask 表。
 * 返回 { entries, files, keyOf, size, missingMaskIds }：
 *   entries[key] = { fileName:"resources/masks/<key>.rle", size:像素数 }
 *   files       = [{ fileName, data: RLE Uint8Array }]
 *   keyOf(bytes)-> key | null（带 WeakMap 记忆 + Map 去重，碰撞追加 "~n"）
 *   missingMaskIds: 带 maskId 但无（可用）mask 的 op 所携带的 maskId 列表
 */
export function buildMaskTable(frames) {
  const seen = new Map(),
    memo = new WeakMap(),
    missingMaskIds = [],
    keyOf = (bytes) => {
      if (null == bytes || "number" != typeof bytes.length) return null;
      const cached = memo.get(bytes);
      if (null != cached) return cached;
      const pixels = bytes.length,
        rle = encodeMaskRle(bytes),
        base = maskKeyOfRle(rle, pixels);
      let key = base,
        suffix = 1;
      for (;;) {
        const existing = seen.get(key);
        if (null == existing) {
          seen.set(key, { rle: rle, pixels: pixels });
          break;
        }
        if (existing.pixels === pixels && bytesEqual(existing.rle, rle)) break;
        ((suffix += 1), (key = base + "~" + suffix));
      }
      return (memo.set(bytes, key), key);
    };
  forEachOperation(frames, (op) => {
    (null != op.mask ? keyOf(op.mask) : null != op.maskId && missingMaskIds.push(op.maskId),
      null != op.base && null != op.base.mask && keyOf(op.base.mask));
  });
  const entries = {},
    files = [];
  for (const [key, data] of seen) {
    const fileName = maskResourcePath(key);
    ((entries[key] = { fileName: fileName, size: data.pixels }),
      files.push({ fileName: fileName, data: data.rle }));
  }
  return {
    entries: entries,
    files: files,
    keyOf: keyOf,
    size: seen.size,
    missingMaskIds: missingMaskIds,
  };
}

const MIGRATION_CODES = Object.freeze({
  MIGRATE_UNKNOWN_LAYER_FORM: "migrate-unknown-layer-form",
  MASK_MIGRATE_DROPPED: "mask-migrate-dropped",
  MIGRATE_BATCH_STACK_DEGRADED: "migrate-batch-stack-degraded",
});
let pendingWarnings = [],
  warnedCodes = new Set();


function recordMigrationWarning(code, detail) {
  warnedCodes.has(code) || (warnedCodes.add(code), pendingWarnings.push({ code: code, detail: detail }));
}


export function drainMigrationWarnings() {
  const drained = (function () {
    const old = pendingWarnings;
    return ((pendingWarnings = []), (warnedCodes = new Set()), old);
  })();
  for (const item of drained)
    null != item &&
      null != item.code &&
      logMigrationWarning("[layer-migrate] " + item.code + ":\x20" + item.detail);
  return drained.length;
}

/** 按 uid 在 batchUndo.entries 中查找 */
function findBatchUndoEntry(project, uid) {
  if (null == project || null == uid) return null;
  const entries =
    null != project.batchUndo && Array.isArray(project.batchUndo.entries) ? project.batchUndo.entries : null;
  if (null == entries) return null;
  for (const entry of entries) if (null != entry && entry.uid === uid) return entry;
  return null;
}


export function rebuildAppliedSeqs(batchStack, frames) {
  const stack = Array.isArray(batchStack) ? batchStack : [];
  if (0 === stack.length) return [];
  const frameList = Array.isArray(frames) ? frames : [];
  return stack.map((batch, batchIndex) => {
    const applied = {};
    if (null == batch) return { appliedSeqs: applied };
    const isLast = batchIndex === stack.length - 1,
      nextBatch = isLast ? null : stack[batchIndex + 1],
      candidates = [];
    for (const frame of frameList) {
      const uid = null != frame ? frame.uid : null;
      if (null == uid) continue;
      const ops = Array.isArray(frame.operations) ? frame.operations : [],
        startEntry = findBatchUndoEntry(batch, uid);
      if (null == startEntry) {
        candidates.push({ uid: uid, ops: ops, ok: false, skip: true });
        continue;
      }
      const startIdx = Array.isArray(startEntry.operations) ? startEntry.operations.length : 0,
        endEntry = isLast ? { operations: ops } : findBatchUndoEntry(nextBatch, uid);
      if (null == endEntry || !Array.isArray(endEntry.operations)) {
        candidates.push({
          uid: uid,
          ops: ops,
          ok: false,
          skip: false,
          reason: "end-unresolved",
          startIdx: startIdx,
        });
        continue;
      }
      const endIdx = isLast ? ops.length : endEntry.operations.length;
      candidates.push({ uid: uid, ops: ops, ok: false, skip: false, startIdx: startIdx, endIdx: endIdx });
    }
    const lengths = [];
    for (const cand of candidates)
      cand.skip ||
        null == cand.startIdx ||
        null == cand.endIdx ||
        cand.endIdx > cand.ops.length ||
        cand.startIdx > cand.endIdx ||
        lengths.push(cand.endIdx - cand.startIdx);
    const modeLength = (function (values) {
      if (!Array.isArray(values) || 0 === values.length) return null;
      const freq = new Map();
      for (const v of values) freq.set(v, (freq.get(v) ?? 0) + 1);
      let best = null,
        bestCount = 0;
      for (const [v, n] of freq)
        (n > bestCount || (n === bestCount && null != best && v > best)) && ((best = v), (bestCount = n));
      return best;
    })(lengths);
    for (const cand of candidates) {
      if (cand.skip) {
        applied[cand.uid] = [];
        continue;
      }
      if (null == cand.startIdx || null == cand.endIdx) {
        ((applied[cand.uid] = []),
          recordMigrationWarning(
            MIGRATION_CODES.MIGRATE_BATCH_STACK_DEGRADED,
            "batch=" + batchIndex + " uid=" + cand.uid + "\x20" + (cand.reason ?? "end-unresolved"),
          ));
        continue;
      }
      if (cand.endIdx > cand.ops.length || cand.startIdx > cand.endIdx) {
        ((applied[cand.uid] = []),
          recordMigrationWarning(
            MIGRATION_CODES.MIGRATE_BATCH_STACK_DEGRADED,
            "batch=" +
              batchIndex +
              " uid=" +
              cand.uid +
              " range=[" +
              cand.startIdx +
              "," +
              cand.endIdx +
              ") len=" +
              cand.ops.length,
          ));
        continue;
      }
      const span = cand.endIdx - cand.startIdx;
      if (null != modeLength && span !== modeLength) {
        ((applied[cand.uid] = []),
          recordMigrationWarning(
            MIGRATION_CODES.MIGRATE_BATCH_STACK_DEGRADED,
            "batch=" + batchIndex + " uid=" + cand.uid + " len=" + span + " != mode=" + modeLength,
          ));
        continue;
      }
      const seqs = [];
      for (let i = cand.startIdx; i < cand.endIdx; i++) {
        const op = cand.ops[i];
        null != op && Number.isInteger(op.seq) && seqs.push(op.seq);
      }
      applied[cand.uid] = seqs;
    }
    return { appliedSeqs: applied };
  });
}

/** frame 归一化：重算 sessionBoundarySeqs，去掉 layers/sessionBoundaries，补 savedCompositeRev 等 */
export function normalizeFrame(frame, savedCompositeRev) {
  const ops = Array.isArray(frame.operations) ? frame.operations : [],
    out = { ...frame, operations: [...ops] };
  return (
    (out.sessionBoundarySeqs = (function (boundaries, operations) {
      if (!Array.isArray(boundaries)) return [];
      const list = Array.isArray(operations) ? operations : [],
        seqs = [];
      for (const boundary of boundaries) {
        if (!Number.isInteger(boundary) || boundary <= 0 || boundary > list.length) continue;
        const op = list[boundary - 1];
        null != op &&
          Number.isInteger(op.seq) &&
          ((seqs.length > 0 && seqs[seqs.length - 1] === op.seq) || seqs.push(op.seq));
      }
      return seqs;
    })(frame.sessionBoundaries, ops)),
    (out.savedCompositeRev = savedCompositeRev),
    (out.contentDirty = false),
    (out.editedBlobKey = null),
    delete out.sessionBoundaries,
    delete out.layers,
    out
  );
}

// v2 -> v3

export function migrateProjectV2ToV3(project) {
  if (null == project) return project;
  const rawFrames = Array.isArray(project.frames) ? project.frames : [],
    layerForms = rawFrames.map((frame) =>
      null != frame
        ? (function (layers) {
            const form = {
              unknownForm: false,
              unknownLayers: [],
              hasParts: false,
              materializedLayers: [],
            };
            if (!Array.isArray(layers) || 0 === layers.length) return form;
            for (const layer of layers)
              null != layer &&
                null != layer.id &&
                (Array.isArray(layer.parts) && layer.parts.length > 0 && (form.hasParts = true),
                "L0" !== layer.id
                  ? form.unknownLayers.push(layer.id)
                  : null != layer.fileName && form.materializedLayers.push("L0"));
            return (
              (form.unknownForm =
                form.unknownLayers.length > 0 || form.hasParts || form.materializedLayers.length > 0),
              form
            );
          })(frame.layers)
        : null,
    ),
    rewroteOps = (function (frames, startSeq) {
      let nextSeq =
          null != startSeq && Number.isInteger(startSeq.startSeq) && startSeq.startSeq > 0
            ? startSeq.startSeq
            : 1,
        maskDropped = false;
      const outFrames = [];
      for (const frame of Array.isArray(frames) ? frames : []) {
        if (null == frame) {
          outFrames.push(frame);
          continue;
        }
        const ops = Array.isArray(frame.operations) ? frame.operations : [],
          rewritten = [];
        for (const op of ops) {
          if (null == op) continue;
          const next = { ...op, seq: nextSeq, layerId: "L0" };
          (null != op.maskId && ((next.maskId = null), (maskDropped = true)),
            rewritten.push(next),
            (nextSeq += 1));
        }
        outFrames.push({ ...frame, operations: rewritten });
      }
      return { frames: outFrames, nextSeq: nextSeq, maskDropped: maskDropped };
    })(rawFrames);
  rewroteOps.maskDropped &&
    recordMigrationWarning(
      MIGRATION_CODES.MASK_MIGRATE_DROPPED,
      "op.maskId dropped (mask payload not recoverable)",
    );
  const migratedFrames = [];
  for (let i = 0; i < rewroteOps.frames.length; i++) {
    const frame = rewroteOps.frames[i];
    if (null == frame) {
      migratedFrames.push(frame);
      continue;
    }
    const form = layerForms[i];
    null != form
      ? (form.unknownForm &&
          recordMigrationWarning(
            MIGRATION_CODES.MIGRATE_UNKNOWN_LAYER_FORM,
            "frame=" +
              frame.uid +
              " layers=[" +
              form.unknownLayers.join(",") +
              "] materialized=[" +
              form.materializedLayers.join(",") +
              "] parts=" +
              form.hasParts,
          ),
        migratedFrames.push(normalizeFrame(frame, 0)))
      : migratedFrames.push(frame);
  }
  const appliedSeqs = rebuildAppliedSeqs(project.batchStack, migratedFrames),
    batchStack = (Array.isArray(project.batchStack) ? project.batchStack : [])
      .map((batch, batchIndex) => {
        if (null == batch) return null;
        const next = { ...batch };
        if (null != next.editSnapshot && "object" == typeof next.editSnapshot) {
          const snapshot = { ...next.editSnapshot },
            sessionStartOpsLength = Number.isInteger(snapshot.sessionStartOpsLength)
              ? snapshot.sessionStartOpsLength
              : 0;
          ((snapshot.floorSeq = (function (frames, uid, count) {
            if (!Number.isInteger(count) || count <= 0) return 0;
            for (const frame of Array.isArray(frames) ? frames : []) {
              if (null == frame || frame.uid !== uid) continue;
              const op = (Array.isArray(frame.operations) ? frame.operations : [])[count - 1];
              return null != op && Number.isInteger(op.seq) ? op.seq : 0;
            }
            return 0;
          })(migratedFrames, snapshot.frameUid, sessionStartOpsLength)),
            delete snapshot.sessionStartOpsLength,
            delete snapshot.operationVersion,
            delete snapshot.layerStartOpsLength,
            (next.editSnapshot = snapshot));
        }
        return (
          delete next.batchUndo,
          (next.appliedSeqs =
            (null != appliedSeqs[batchIndex] ? appliedSeqs[batchIndex].appliedSeqs : null) ?? {}),
          next
        );
      })
      .filter((batch) => null != batch),
    nextSeq = rewroteOps.nextSeq,
    layers = (function (oldLayers, seq) {
      const droppedStructLayers = (
        null != oldLayers && Array.isArray(oldLayers.structure) ? oldLayers.structure : []
      ).filter((layer) => null != layer && "L0" !== layer.id).length;
      return (
        droppedStructLayers > 0 &&
          recordMigrationWarning(
            MIGRATION_CODES.MIGRATE_UNKNOWN_LAYER_FORM,
            "manifest.layers.structure dropped=" + droppedStructLayers,
          ),
        {
          layers: {
            registry: [{ id: "L0", name: null, visible: true, locked: false }],
            archived: [],
            activeLayerId: "L0",
            nextLayerSeq:
              null != oldLayers && Number.isInteger(oldLayers.nextLayerSeq) && oldLayers.nextLayerSeq > 0
                ? oldLayers.nextLayerSeq
                : 1,
            nextSeq: seq,
            nextMaskId: 1,
            compositeRev: 0,
          },
          droppedStructLayers: droppedStructLayers,
        }
      );
    })(project.layers, nextSeq),
    result = {
      ...project,
      schemaVersion: 3,
      layers: layers.layers,
      frames: migratedFrames,
      resources: { blobs: {}, masks: {} },
    };
  return (batchStack.length > 0 ? (result.batchStack = batchStack) : delete result.batchStack, result);
}

// 辅助
/** 是否有 editedBlob（有 editedBlob 且 operations 非空） */
export function hasEditedBlob(frame) {
  return (
    null != frame &&
    null != frame.editedBlob &&
    Array.isArray(frame.operations) &&
    frame.operations.length > 0
  );
}

/** 生成 projectId：fp_proj_<base36(Date.now())>_<base36(rand).slice(2,8)> */
export function generateProjectId() {
  return "fp_proj_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
}

// buildManifest
/**
 * 组装 schemaVersion 3 工程描述（决定 .fp.html 内嵌描述文件字节）。
 *
 * @param {object} runtimeState  含 frames / source / step1 / step2 / step3 / flow
 * @param {object} [opts]        { maskTable? }
 * @returns {object} 描述对象（字段顺序是硬约束）
 */
export function buildManifest(runtimeState, opts) {
  if (!runtimeState || "object" != typeof runtimeState)
    throw new Error("buildManifest: runtimeState is required");
  const {
    frames: inputFrames,
    source: sourceInfo,
    step1: step1Info,
    step2: step2Info,
    step3: step3Info,
    flow: flowInfo,
  } = runtimeState;
  if (!Array.isArray(inputFrames)) throw new Error("buildManifest: frames must be an array");
  if (!sourceInfo || "object" != typeof sourceInfo) throw new Error("buildManifest: source is required");
  if (!step1Info || "object" != typeof step1Info) throw new Error("buildManifest: step1 is required");
  if (!step2Info || "object" != typeof step2Info) throw new Error("buildManifest: step2 is required");
  if (!step3Info || "object" != typeof step3Info) throw new Error("buildManifest: step3 is required");
  if (!flowInfo || "object" != typeof flowInfo) throw new Error("buildManifest: flow is required");
  const nowIso = new Date().toISOString(),
    projectId = runtimeState.projectId || generateProjectId(),
    projectName = runtimeState.name || "untitled",
    createdAt = runtimeState.createdAt || nowIso,
    resourceRefs = (function (frames) {
      const refs = new Set();
      forEachOperation(frames, (op) => {
        const key = opResourceRef(op);
        null != key && refs.add(key);
      });
      return refs;
    })(inputFrames),
    maskTable = null != opts && null != opts.maskTable ? opts.maskTable : buildMaskTable(inputFrames),
    frameWidth = Math.max(1, sourceInfo.width || 0),
    frameHeight = Math.max(1, sourceInfo.height || 0),
    seenUids = new Set();
  for (const frame of inputFrames)
    (frame.uid &&
      seenUids.has(frame.uid) &&
      logManifestWarning(
        "[buildManifest] duplicate frame uid detected: " +
          frame.uid +
          ", later frame will overwrite earlier in ZIP",
      ),
      seenUids.add(frame.uid));
  const frames = inputFrames.map((frame) => {
      const edited = hasEditedBlob(frame),
        record = {
          uid: frame.uid,
          delayMs: frame.delayMs,
          sourceIndex: frame.sourceIndex ?? null,
          copyIndex: frame.copyIndex ?? null,
          fileName: "frames/" + frame.uid + ".png",
          width: frameWidth,
          height: frameHeight,
          source: frame.source,
          tagColor: frame.tagColor ?? null,
          selected: frame.selected ?? true,
          operations: Array.isArray(frame.operations)
            ? frame.operations.map((op) =>
                (function (op, table) {
                  const { mask, maskRecipe, _opKey, _layerId, ...rest } = op;
                  if (null != mask && null != table) {
                    const key = table.keyOf(mask);
                    null != key && (rest.maskKey = key);
                  }
                  if (null != rest.base && "mask" in rest.base) {
                    const { mask: baseMask, ...baseRest } = rest.base,
                      baseKey = null != baseMask && null != table ? table.keyOf(baseMask) : null;
                    rest.base = null != baseKey ? { ...baseRest, maskKey: baseKey } : baseRest;
                  }
                  try {
                    return JSON.parse(JSON.stringify(rest));
                  } catch (error) {
                    return { ...rest };
                  }
                })(op, maskTable),
              )
            : [],
          sessionBoundarySeqs: Array.isArray(frame.sessionBoundarySeqs) ? [...frame.sessionBoundarySeqs] : [],
          savedCompositeRev: Number.isInteger(frame.savedCompositeRev) ? frame.savedCompositeRev : 0,
          editedBlobKey: frame.editedBlobKey ?? null,
        };
      (true === frame.contentDirty && (record.contentDirty = true),
        edited && (record.editedFileName = "frames/" + frame.uid + ".e.png"),
        true === frame._layersDirty && (record._layersDirty = true));
      const naturalWidth = Number(frame.naturalWidth),
        naturalHeight = Number(frame.naturalHeight);
      return (
        naturalWidth > 0 &&
          naturalHeight > 0 &&
          (naturalWidth !== frameWidth || naturalHeight !== frameHeight) &&
          ((record.naturalWidth = naturalWidth), (record.naturalHeight = naturalHeight)),
        record
      );
    }),
    layers = {
      registry:
        Array.isArray(runtimeState.layerStructure) && runtimeState.layerStructure.length > 0
          ? runtimeState.layerStructure.map((layer) => (null == layer ? layer : { ...layer }))
          : defaultLayerRegistry(),
      archived: Array.isArray(runtimeState.archivedLayers)
        ? runtimeState.archivedLayers.map((layer) => (null == layer ? layer : { ...layer }))
        : [],
      activeLayerId: runtimeState.activeLayerId ?? "L0",
      nextLayerSeq:
        Number.isInteger(runtimeState.nextLayerSeq) && runtimeState.nextLayerSeq > 0
          ? runtimeState.nextLayerSeq
          : 1,
      nextSeq: Number.isInteger(runtimeState.nextSeq) && runtimeState.nextSeq > 0 ? runtimeState.nextSeq : 1,
      nextMaskId:
        Number.isInteger(runtimeState.nextMaskId) && runtimeState.nextMaskId > 0
          ? runtimeState.nextMaskId
          : 1,
      compositeRev:
        Number.isInteger(runtimeState.compositeRev) && runtimeState.compositeRev >= 0
          ? runtimeState.compositeRev
          : 0,
    },
    resources = { blobs: {}, masks: {} };
  (!(function (source, blobs, refs) {
    const store = null != source && null != source.blobs ? source.blobs : source;
    if (null == store || "object" != typeof store) return;
    const items = "function" == typeof store.entries ? [...store.entries()] : Object.entries(store);
    for (const [key, value] of items)
      "string" == typeof key &&
        0 !== key.length &&
        (null == refs || refs.has(key)) &&
        null != (null != value && "object" == typeof value && "blob" in value ? value.blob : value) &&
        (blobs[key] = { fileName: "resources/" + key + ".png" });
  })(runtimeState.resources, resources.blobs, resourceRefs),
    (resources.masks = maskTable.entries),
    Array.isArray(maskTable.missingMaskIds) &&
      maskTable.missingMaskIds.length > 0 &&
      logManifestWarning(
        "[buildManifest] " +
          maskTable.missingMaskIds.length +
          " 条 op 带 maskId 但无 mask payload，选区信息无法落盘（maskId: " +
          maskTable.missingMaskIds.join(",") +
          "）",
      ));
  const source = {
      type: sourceInfo.type || "unknown",
      name: sourceInfo.name || "",
      size: sourceInfo.size ?? 0,
      width: sourceInfo.width ?? 0,
      height: sourceInfo.height ?? 0,
      duration: sourceInfo.duration ?? 0,
      extractedAt: sourceInfo.extractedAt || nowIso,
    },
    step1 = {
      fps: step1Info.fps ?? 30,
      totalFramesExtracted: step1Info.totalFramesExtracted ?? inputFrames.length,
    },
    step2 = {
      bgColor: step2Info.bgColor ?? "#00C800",
      similarityThreshold: step2Info.similarityThreshold ?? 100,
    },
    step3 = applyDefaults({}, exportSettingsDefaults, step3Info),
    flow = {
      currentStep: flowInfo.currentStep ?? 2,
      step1Completed: flowInfo.step1Completed ?? true,
      step2Completed: flowInfo.step2Completed ?? false,
    },
    batchStack = Array.isArray(runtimeState.batchStack) ? runtimeState.batchStack : null;
  return {
    schemaVersion: 3,
    projectId: projectId,
    name: projectName,
    createdAt: createdAt,
    updatedAt: nowIso,
    appVersion: "undefined" != typeof __APP_VERSION__ ? __APP_VERSION__ : "unknown",
    source: source,
    frames: frames,
    step1: step1,
    step2: step2,
    step3: step3,
    flow: flow,
    batchStack: batchStack,
    layers: layers,
    resources: resources,
  };
}

const exportSettingsDefaults = Object.freeze({
  exportFormat: "zip",
  exportResolution: "original",
  customWidth: 256,
  customHeight: 256,
  keepAspectRatio: true,
  scalingAlgorithm: "smooth",
  exportFitMode: "fit",
  exportScaleX: null,
  exportScaleY: null,
  exportFillStrategy: "solid",
  exportFillColor: "#808080",
  exportOffsetX: 0,
  exportOffsetY: 0,
  fillColorManual: false,
  mp4FillColor: "#808080",
  mp4FillColorManual: false,
  syncScale: true,
  sheetMaxSize: 0x800,
  sheetMaxSizeMax: true,
  gifFps: 12,
  gifLoop: true,
  gifAlphaThreshold: 128,
  gifColorMode: "default",
  gifDenoiseLevel: 0,
  gifDitherEnabled: false,
  gifExportAlphaMode: "hard",
  gifCompressionLevel: 1,
  mp4Fps: 30,
  mp4Quality: "medium",
  webmFps: 30,
  webmQuality: "medium",
  webmCodec: "vp9",
  apngFps: 15,
  apngLoop: true,
  svgFps: 12,
  svgLoop: true,
  svgMode: "bitmap",
  svgVector: null,
  sheetColumnsAuto: true,
  sheetColumns: 8,
  sheetPadding: 0,
  sheetTrim: false,
  sheetPotAlign: false,
  sheetDescJson: true,
  sheetDescTpsheet: false,
  sheetDescTpsheetUnity: false,
  sheetDescPlist: false,
  frameNamingTemplate: "{n:03}",
  frameNamingDirty: false,
  pngBitDepth: "32",
  useVideoName: false,
});

function applyDefaults(target, defaults, values = target) {
  for (const [key, fallback] of Object.entries(defaults)) target[key] = values[key] ?? fallback;
  return target;
}

function ensureRecord(value) {
  return value && typeof value === "object" ? value : {};
}

/** Fill in the edit fields shared by restored and live frames. */
export function normalizeProjectFrame(frame) {
  if (frame == null) return frame;
  if (!Array.isArray(frame.operations)) frame.operations = [];
  if (!Array.isArray(frame.sessionBoundarySeqs)) frame.sessionBoundarySeqs = [];
  if (!Number.isInteger(frame.savedCompositeRev)) frame.savedCompositeRev = 0;
  frame.editedBlobKey ??= null;
  if (typeof frame.contentDirty !== "boolean") frame.contentDirty = false;
  if (typeof frame._layersDirty !== "boolean") delete frame._layersDirty;
  return frame;
}

/** Recover counters from retained operations when opening old projects. */
export function collectFrameCounters(frames) {
  let lastSeq = 0;
  let compositeRev = 0;
  let lastMaskId = 0;
  for (const frame of Array.isArray(frames) ? frames : []) {
    if (frame == null) continue;
    for (const operation of Array.isArray(frame.operations) ? frame.operations : []) {
      if (Number.isInteger(operation?.seq) && operation.seq > lastSeq) lastSeq = operation.seq;
      if (Number.isInteger(operation?.maskId) && operation.maskId > lastMaskId) lastMaskId = operation.maskId;
    }
    if (Number.isInteger(frame.savedCompositeRev) && frame.savedCompositeRev > compositeRev) {
      compositeRev = frame.savedCompositeRev;
    }
  }
  return { nextSeq: lastSeq + 1, compositeRev, nextMaskId: lastMaskId + 1 };
}

function activeProjectLayer(registry) {
  for (let index = registry.length - 1; index >= 0; index--) {
    const layer = registry[index];
    if (layer != null && layer.visible !== false && layer.id != null) return layer.id;
  }
  return registry[0] != null ? registry[0].id : "L0";
}

function normalizeLayers(layers, counters) {
  const record = ensureRecord(layers);
  if (!Array.isArray(record.registry) || record.registry.length === 0) {
    record.registry = defaultLayerRegistry();
  }
  if (!Array.isArray(record.archived)) record.archived = [];
  if (record.activeLayerId == null || !record.registry.some((layer) => layer?.id === record.activeLayerId)) {
    record.activeLayerId = activeProjectLayer(record.registry);
  }
  if (!Number.isInteger(record.nextLayerSeq) || record.nextLayerSeq <= 0) {
    let lastLayerSeq = 0;
    for (const layer of record.registry) {
      if (layer?.id == null) continue;
      const match = /^L(\d+)$/.exec(String(layer.id));
      if (match) lastLayerSeq = Math.max(lastLayerSeq, Number(match[1]));
    }
    record.nextLayerSeq = lastLayerSeq + 1;
  }
  if (!Number.isInteger(record.nextSeq) || record.nextSeq <= 0) record.nextSeq = counters.nextSeq;
  record.nextMaskId = Math.max(
    Number.isInteger(record.nextMaskId) && record.nextMaskId > 0 ? record.nextMaskId : 1,
    counters.nextMaskId,
  );
  if (!Number.isInteger(record.compositeRev) || record.compositeRev < 0) {
    record.compositeRev = counters.compositeRev;
  }
  return record;
}

/** Upgrade saved metadata through the versioned schema and fill in older defaults. */
export function normalizeProjectManifest(input, targetVersion = 3) {
  if (!input || typeof input !== "object") throw new Error("invalid manifest: not an object");
  if (!Number.isInteger(input.schemaVersion) || input.schemaVersion < 1) {
    throw new Error("invalid schemaVersion");
  }
  if (input.schemaVersion > targetVersion)
    throw new Error("unsupported future version: " + input.schemaVersion);
  pendingWarnings = [];
  warnedCodes = new Set();
  let migrated = input;
  for (let version = input.schemaVersion; version < targetVersion; version++) {
    if (version === 1) {
      migrated = {
        ...migrated,
        layers: { structure: defaultLayerRegistry(), activeLayerId: "L0", nextLayerSeq: 1 },
        frames: Array.isArray(migrated.frames)
          ? migrated.frames.map((frame) => ({ ...frame, layers: [] }))
          : [],
      };
    } else if (version === 2) {
      migrated = migrateProjectV2ToV3(migrated);
    } else {
      throw new Error("no migrator from v" + version);
    }
    migrated.schemaVersion = version + 1;
  }
  drainMigrationWarnings();

  const manifest = { ...migrated };
  manifest.source = applyDefaults(ensureRecord(manifest.source), {
    type: "unknown",
    name: "",
    size: 0,
    width: 0,
    height: 0,
    duration: 0,
  });
  manifest.source.extractedAt ??= manifest.createdAt ?? new Date().toISOString();
  if (!Array.isArray(manifest.frames)) manifest.frames = [];
  for (const frame of manifest.frames) {
    frame.uid ??= "";
    frame.sourceIndex ??= null;
    frame.fileName ??= `frames/${frame.uid}.png`;
    applyDefaults(frame, { width: 0, height: 0, source: "unknown", tagColor: null, selected: true });
    normalizeProjectFrame(frame);
  }
  manifest.step1 = applyDefaults(ensureRecord(manifest.step1), {
    fps: 30,
    totalFramesExtracted: manifest.frames.length,
  });
  manifest.step2 = applyDefaults(ensureRecord(manifest.step2), {
    bgColor: "#00C800",
    similarityThreshold: 100,
  });
  manifest.step3 = applyDefaults(ensureRecord(manifest.step3), exportSettingsDefaults);
  manifest.flow = applyDefaults(ensureRecord(manifest.flow), {
    currentStep: 2,
    step1Completed: true,
    step2Completed: false,
  });
  applyDefaults(manifest, { projectId: "", name: "untitled" });
  manifest.createdAt ??= new Date().toISOString();
  manifest.updatedAt ??= new Date().toISOString();
  manifest.appVersion ??= "unknown";
  if (!Array.isArray(manifest.batchStack)) manifest.batchStack = null;
  manifest.layers = normalizeLayers(manifest.layers, collectFrameCounters(manifest.frames));
  manifest.resources = ensureRecord(manifest.resources);
  manifest.resources.blobs = ensureRecord(manifest.resources.blobs);
  manifest.resources.masks = ensureRecord(manifest.resources.masks);
  return { manifest, warnings: [] };
}
