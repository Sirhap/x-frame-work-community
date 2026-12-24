// 项目状态 store：简单的单例 + 订阅模式，无 Vue 依赖
// 承载三步流程间共享的帧数据、导入选项、导出选项等
const listeners = new Set();

/** 初始状态 shape */
const DEFAULT_STATE = Object.freeze({
  // 当前步骤: "intake" | "organizer" | "export"
  currentStep: "intake",

  // 帧列表：每一帧为 { uid, canvas, width, height, duration, name, selected }
  frames: [],
  projectGlobalLayers: null,

  // 导入源
  intake: {
    fileName: "",
    fileSize: 0,
    sourceType: "", // "gif" | "apng" | "image" | "atlas" | "video"
    originalWidth: 0,
    originalHeight: 0,
    frameCount: 0,
  },

  // 整理选项
  organize: {
    sortMode: "original", // "original" | "name" | "custom"
    resolution: { mode: "original", width: 0, height: 0 },
    selectedUids: new Set(),
  },

  // 导出选项
  export: {
    format: "png", // "png" | "gif" | "apng" | "atlas" | "zip"
    resolution: { mode: "original", width: 0, height: 0 },
    fps: 30,
    loopCount: 0,
    fileName: "framepacker-export",
  },

  // 当前选中帧索引（单帧编辑）
  activeFrameIndex: -1,

  // UI 状态
  ui: {
    loading: false,
    progress: { current: 0, total: 0, label: "" },
    error: "",
    toast: "",
  },
});

// 深拷贝 frames 数组内的 Set（避免引用共享）
function cloneInitialState() {
  return {
    ...DEFAULT_STATE,
    frames: [],
    intake: { ...DEFAULT_STATE.intake },
    organize: {
      ...DEFAULT_STATE.organize,
      selectedUids: new Set(),
      resolution: { ...DEFAULT_STATE.organize.resolution },
    },
    export: {
      ...DEFAULT_STATE.export,
      resolution: { ...DEFAULT_STATE.export.resolution },
    },
    ui: { ...DEFAULT_STATE.ui, progress: { ...DEFAULT_STATE.ui.progress } },
  };
}

let state = cloneInitialState();

export function getState() {
  return state;
}

export function setState(patch) {
  state = { ...state, ...patch };
  emit();
}

export function update(mutator) {
  mutator(state);
  emit();
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit() {
  for (const fn of listeners) {
    try {
      fn(state);
    } catch (e) {
      console.error("[state] subscriber error:", e);
    }
  }
}

export function resetState() {
  state = cloneInitialState();
  emit();
}

/** 帧对象工厂：创建带唯一 uid 的帧 */
let uidCounter = 0;
export function createFrame({ canvas, width, height, duration = 0, name = "", blob = null, originalIndex = -1, selected = true }) {
  return {
    uid: `f_${++uidCounter}_${Date.now()}`,
    canvas,
    width,
    height,
    duration,
    name: name || `frame-${uidCounter.toString().padStart(4, "0")}.png`,
    selected,
    blob,
    originalIndex,
  };
}
