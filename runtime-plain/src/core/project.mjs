import { writeProjectDestination } from "./project-destination.mjs";
import { loadProject, saveProject } from "../utils/project-save.mjs";
import { createFrame } from "../utils/state.mjs";
import { readProjectMetadata } from "../../../runtime/runtime/project-archive.js";
import { normalizeProjectManifest } from "../../../runtime/runtime/project-manifest.mjs";

import { migrateSvgKeyFrames } from "../../../runtime/runtime/svg-trace.mjs";

const DEFAULT_PROJECT_NAME = "framepacker-project";
const PROJECT_FILE_EXT = ".fp.html";

/** The preview shell reads fileName while the project archive stores the display name as name. */
function normalizeWorkspaceFrame(frame) {
  const { canvas } = frame;
  const uid = frame.uid || createFrame(frame).uid;
  const name = frame.name || frame.fileName || `${uid}.png`;
  return {
    ...frame,
    uid,
    name,
    fileName: name,
    width: canvas.width,
    height: canvas.height,
    selected: frame.selected !== false,
  };
}

function requireZip() {
  const JSZip = globalThis.JSZip;
  if (!JSZip) throw new Error("JSZip 未加载，无法读写工程文件（页面需先加载 JSZip）");
  return JSZip;
}

function projectFileName(name) {
  const base = String(name ?? "")
    .trim()
    .replace(/\.fp\.html$/i, "")
    .replace(/[\\/:*?"<>|]/g, "-");
  return `${base || DEFAULT_PROJECT_NAME}${PROJECT_FILE_EXT}`;
}

/** 把新外壳的 frames 与 meta 拼成 saveProject 需要的运行时状态。 */
function saveState(frames, meta) {
  const intake = meta.intake ?? {};
  const width = meta.width ?? frames[0]?.width ?? 0;
  const height = meta.height ?? frames[0]?.height ?? 0;
  return {
    frames,
    projectId: meta.projectId,
    savedProjectName: meta.savedProjectName,
    step3: meta.step3,
    intake: {
      fileName: intake.fileName ?? meta.sourceName ?? "",
      sourceType: intake.sourceType ?? meta.sourceType ?? "project",
      originalWidth: intake.originalWidth ?? width,
      originalHeight: intake.originalHeight ?? height,
    },
    organize: { sortMode: meta.sortMode ?? "original", refitted: Boolean(meta.refitted) },
    workspaceGlobalLayers: meta.workspaceGlobalLayers,
    projectArchiveSource: meta.archiveSource ?? null,
  };
}

/** 统一工程来源字段，旧工程可能完全没有 source。 */
function normalizeSource(source, file, frames) {
  return {
    fileName: source?.fileName || file.name,
    sourceType: source?.sourceType || "project",
    originalWidth: source?.originalWidth || frames[0]?.width || 0,
    originalHeight: source?.originalHeight || frames[0]?.height || 0,
    frameCount: source?.frameCount ?? frames.length,
  };
}

async function loadArchive(file) {
  const JSZip = requireZip();
  try {
    return await JSZip.loadAsync(file);
  } catch (error) {
    throw new Error(
      "无法解析工程文件：不是有效的 .fp.html 工程（" + (error?.message || "zip 数据缺失") + "）",
      { cause: error },
    );
  }
}

/** 读取 manifest.json；缺少清单或清单损坏都转成中文说明。 */
async function readManifest(archive) {
  if (!archive.file("manifest.json")) throw new Error("工程缺少 manifest.json，文件可能已损坏");
  try {
    return await readProjectMetadata(archive);
  } catch (error) {
    throw new Error("工程清单已损坏：" + (error?.message || "无法解析 manifest.json"), { cause: error });
  }
}

/** Save the frames as a .fp.html archive to a chosen file or a browser download. */
export async function saveProjectFile(frames, meta = {}) {
  if (!Array.isArray(frames) || frames.length === 0) throw new Error("没有可保存的帧");
  const missing = frames.findIndex((frame) => !frame?.canvas);
  if (missing >= 0) throw new Error(`第 ${missing + 1} 帧缺少画布，无法写入工程`);
  requireZip();

  let blob;
  try {
    blob = await saveProject(saveState(frames.map(normalizeWorkspaceFrame), meta), {
      name: meta.name || DEFAULT_PROJECT_NAME,
    });
  } catch (error) {
    throw new Error("保存工程失败：" + (error?.message || "未知错误"), { cause: error });
  }
  const fileName = projectFileName(meta.name);
  const handle = await writeProjectDestination(meta.handle, blob, fileName);
  return { fileName: handle?.name ?? fileName, size: blob.size, blob, handle };
}

/** Open a .fp.html project and retain the versioned source for lossless saves after replay. */
export async function openProjectFile(file) {
  if (!file) throw new Error("未选择工程文件");
  requireZip();

  let project;
  try {
    project = await loadProject(file);
  } catch (error) {
    throw new Error("打开工程失败：" + (error?.message || "未知错误"), { cause: error });
  }
  const frames = (project.frames ?? []).filter((frame) => frame?.canvas).map(normalizeWorkspaceFrame);
  if (!frames.length) throw new Error("工程中没有可用的帧，文件可能已损坏");
  return {
    frames,
    projectId: project.projectId,
    step3: migrateSvgKeyFrames(project.step3, frames.filter(({ selected }) => selected !== false)),
    source: normalizeSource(project.source, file, frames),
    archiveSource: project.archiveSource ?? null,
    workspaceGlobalLayers: project.workspaceGlobalLayers,
  };
}

/** Read manifest metadata only: no frame blob decode, no pixel replay. */
export async function readProjectMeta(file) {
  if (!file) throw new Error("未选择工程文件");
  const archive = await loadArchive(file);
  const raw = await readManifest(archive);

  if (raw.schemaVersion == null) {
    const frames = Array.isArray(raw.frames) ? raw.frames : [];
    const source = normalizeSource(raw.source, file, frames);
    return {
      format: "plain",
      schemaVersion: null,
      projectId: raw.projectId ?? null,
      name: raw.name || file.name,
      createdAt: raw.createdAt ?? null,
      updatedAt: null,
      appVersion: null,
      frameCount: frames.length,
      width: frames[0]?.width ?? source.originalWidth ?? 0,
      height: frames[0]?.height ?? source.originalHeight ?? 0,
      source,
    };
  }

  let manifest;
  try {
    ({ manifest } = normalizeProjectManifest(raw));
  } catch (error) {
    throw new Error("工程清单版本不受支持：" + (error?.message || "未知错误"), { cause: error });
  }
  const frames = manifest.frames ?? [];
  return {
    format: "versioned",
    schemaVersion: manifest.schemaVersion,
    projectId: manifest.projectId,
    name: manifest.name,
    createdAt: manifest.createdAt,
    updatedAt: manifest.updatedAt,
    appVersion: manifest.appVersion,
    frameCount: frames.length,
    width: manifest.source.width || frames[0]?.width || 0,
    height: manifest.source.height || frames[0]?.height || 0,
    source: {
      fileName: manifest.source.name || file.name,
      sourceType: manifest.source.type,
      originalWidth: manifest.source.width,
      originalHeight: manifest.source.height,
      frameCount: frames.length,
    },
  };
}
