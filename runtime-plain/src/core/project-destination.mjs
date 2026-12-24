import { downloadBlob } from "./exporters.mjs";

/** Ask before packing so Edge still has the originating click's user activation. */
export async function selectProjectDestination(name, existingHandle, saveAs) {
  if (saveAs) {
    if (typeof window.showSaveFilePicker !== "function") return { name: name + "-副本" };
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: name + ".fp.html",
        types: [{ description: "FramePacker 工程", accept: { "text/html": [".fp.html"] } }],
      });
      return { handle, name: handle.name.replace(/\.fp\.html$/i, "").trim() || name };
    } catch (error) {
      if (error.name === "AbortError") return null;
      console.warn("[project] 无法选择位置，将下载工程副本", error);
      return { name: name + "-副本" };
    }
  }
  if (!existingHandle) return { name };
  try {
    const access = { mode: "readwrite" };
    let permission = await existingHandle.queryPermission(access);
    if (permission === "prompt") permission = await existingHandle.requestPermission(access);
    if (permission !== "granted") return null;
    return { name, handle: existingHandle };
  } catch (error) {
    console.warn("[project] 已选文件不可用，将下载工程副本", error);
    return { name };
  }
}

/** Return a handle only once the file is successfully closed. A failed write keeps a downloadable copy. */
export async function writeProjectDestination(handle, blob, fileName) {
  if (handle) {
    let writer;
    try {
      writer = await handle.createWritable();
      await writer.write(blob);
      await writer.close();
      return handle;
    } catch (error) {
      if (writer) await writer.abort().catch((cause) => console.warn("[project] 取消写入失败", cause));
      console.warn("[project] 写入失败，将下载工程副本", error);
    }
  }
  downloadBlob(blob, fileName);
  return null;
}

/** A missing or unreadable backing file must never receive updates from its cached snapshot. */
export async function readProjectDestination(handle) {
  if (!handle) return null;
  try {
    const access = { mode: "read" };
    let permission = await handle.queryPermission(access);
    if (permission === "prompt") permission = await handle.requestPermission(access);
    if (permission !== "granted") return null;
    return await handle.getFile();
  } catch (error) {
    console.warn("[project] 无法访问原文件，改用本地快照", error);
    return null;
  }
}
