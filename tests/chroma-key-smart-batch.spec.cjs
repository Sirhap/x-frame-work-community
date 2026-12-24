const { readFile } = require("node:fs/promises");
const { expect, test } = require("playwright/test");

const JSZip = require("jszip");
const origin = `http://127.0.0.1:${process.env.PORT || 44173}`;

const size = 24;
const clear = [0, 0, 0, 0];
const green = [0, 255, 0, 255];
const shiftedGreen = [0, 230, 0, 255];
const blue = [32, 64, 192, 255];
const subject = { x: 16, y: 4, w: 6, h: 16, color: blue };
// 取样点落在背景上，三帧同一位置都是背景或整帧异色。
const samplePoint = { x: 4, y: 12 };

const canvasPixels = (locator) =>
  locator.evaluate((canvas) => [
    ...canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data,
  ]);

function framePixels(base, rects = []) {
  return Array.from({ length: size * size }, (_, index) => {
    const x = index % size;
    const y = Math.floor(index / size);
    let color = base;
    for (const rect of rects) {
      if (x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h) color = rect.color;
    }
    return color;
  }).flat();
}

async function drawFrames(page, layouts) {
  return page.evaluate(
    ({ size, layouts }) =>
      layouts.map(({ base, rects }) => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = size;
        const context = canvas.getContext("2d");
        context.fillStyle = base;
        context.fillRect(0, 0, size, size);
        for (const rect of rects) {
          context.fillStyle = rect.color;
          context.fillRect(rect.x, rect.y, rect.w, rect.h);
        }
        return canvas.toDataURL().split(",")[1];
      }),
    { size, layouts },
  );
}

function toFiles(images) {
  return images.map((data, index) => ({
    name: `frame-${index + 1}.png`,
    mimeType: "image/png",
    buffer: Buffer.from(data, "base64"),
  }));
}

async function blockExternal(page) {
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
}

async function openFiles(page, files) {
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.locator(".upload-area").click(),
  ]);
  await chooser.setFiles(files);
  await page.locator(".step1-bottom-actions .btn-primary").click();
}

async function openEditor(page, index = 0) {
  await page.locator(".thumbnail-cell").nth(index).click();
  const editor = page.locator("#editCanvas");
  await expect(editor).toBeVisible();
  return editor;
}

async function openChromaKeyDialog(page) {
  await page.locator(".editor-overlay .tool-btn-dropdown").last().click();
  await page.getByRole("button", { name: "色键清理", exact: true }).click({ timeout: 3000 });
  const dialog = page.getByRole("dialog", { name: "色键清理" });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** 从画布取背景色，同时记录取样点供智能批量使用。 */
async function pickKeyFromCanvas(dialog) {
  const picker = dialog.getByRole("button", { name: "从画布取背景色" });
  await picker.click();
  await expect(picker).toHaveAttribute("aria-pressed", "true");
  const preview = dialog.getByLabel("色键清理预览");
  const bounds = await preview.boundingBox();
  await dialog.page().mouse.click(
    bounds.x + ((samplePoint.x + 0.5) * bounds.width) / size,
    bounds.y + ((samplePoint.y + 0.5) * bounds.height) / size,
  );
  await expect(picker).toHaveAttribute("aria-pressed", "false");
}

async function closeEditor(page) {
  await page.locator(".editor-bottom-bar .btn-primary").click();
  await expect(page.locator(".editor-overlay")).toHaveCount(0);
}

async function saveProject(page) {
  const [saved] = await Promise.all([
    page.waitForEvent("download"),
    page.locator(".save-project-trigger").click(),
  ]);
  return readFile(await saved.path());
}

async function exportPngPixels(page) {
  await page.locator(".step2-bottom-actions .btn-primary").click();
  await page.locator(".step2-bottom-actions .btn-primary").click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator(".export-actions-divider .btn-primary").click(),
  ]);
  const zip = await JSZip.loadAsync(await readFile(await download.path()));
  const entries = Object.values(zip.files)
    .filter((entry) => !entry.dir && entry.name.endsWith(".png"))
    .sort((left, right) => left.name.localeCompare(right.name));
  const images = await Promise.all(entries.map(async (entry) => [...(await entry.async("uint8array"))]));
  return page.evaluate(
    (items) =>
      Promise.all(
        items.map(async (bytes) => {
          const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: "image/png" }));
          const canvas = document.createElement("canvas");
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          const context = canvas.getContext("2d");
          context.drawImage(bitmap, 0, 0);
          bitmap.close();
          return [...context.getImageData(0, 0, canvas.width, canvas.height).data];
        }),
      ),
    images,
  );
}

async function readManifest(page) {
  const saved = await saveProject(page);
  const archive = await JSZip.loadAsync(saved);
  return { saved, manifest: JSON.parse(await archive.file("manifest.json").async("string")) };
}

test("取样类色键清理在智能批量里按样本点重新取背景色，目标帧找不到时跳过", async ({ page }) => {
  const layouts = [
    { base: "#00ff00", rects: [{ ...subject, color: "#2040c0" }] },
    { base: "#00e600", rects: [{ ...subject, color: "#2040c0" }] },
    { base: "#2040c0", rects: [] },
  ];
  const originals = [
    framePixels(green, [subject]),
    framePixels(shiftedGreen, [subject]),
    framePixels(blue, []),
  ];
  const expected = [
    framePixels(clear, [subject]),
    framePixels(clear, [subject]),
    originals[2],
  ];

  await blockExternal(page);
  await page.goto(`${origin}/pages/video-to-frames/video-to-frames`);
  await openFiles(page, toFiles(await drawFrames(page, layouts)));
  const editor = await openEditor(page);
  expect(await canvasPixels(editor)).toEqual(originals[0]);

  const dialog = await openChromaKeyDialog(page);
  // 收窄清理带宽：源帧键色到第二帧背景的色度距离约 13.4，带宽 6 时照搬键色不会清理，
  // 只有按样本点重新取到第二帧自己的背景色才会清空。
  await dialog.getByLabel("清理强度").fill("10");
  await dialog.getByLabel("边缘柔化").fill("0");
  await dialog.getByLabel("去溢色强度").fill("0");
  await pickKeyFromCanvas(dialog);
  await expect(dialog.getByLabel("背景色")).toHaveValue("#00ff00");
  await dialog.getByRole("button", { name: "应用色键清理" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await canvasPixels(editor)).toEqual(expected[0]);

  await page.getByText("📋 批量应用", { exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "批量应用", exact: true });
  await expect(confirm.getByText("将 1 个操作应用到 3 帧？")).toBeVisible();
  // 带取样点的色键清理属于取样类可智能操作：智能模式可用，且没有剩余的非智能操作。
  const smart = confirm.getByLabel("智能模式", { exact: true });
  await expect(smart).toBeVisible();
  await expect(confirm.getByLabel("一起应用剩余 0 个编辑操作")).toBeHidden();
  await smart.check();
  await confirm.getByRole("button", { name: "确定" }).click();

  // 第三帧在取样点附近找不到接近的背景色，该帧跳过。
  const report = page.getByRole("dialog", { name: "智能模式报告" });
  await expect(report).toContainText("有 1 帧部分编辑操作寻找位置失败");
  await expect(report).not.toContainText("非智能操作");
  await report.getByRole("button", { name: "确定" }).click();
  await expect(page.getByText("↩ 撤回批量应用", { exact: true })).toBeVisible();

  await closeEditor(page);
  const { saved, manifest } = await readManifest(page);
  const [sourceOp] = manifest.frames.map((frame) => frame.operations[0]);
  expect(sourceOp.type).toBe("chromaKeyClean");
  expect(sourceOp.samples).toEqual([{ nx: samplePoint.x / size, ny: samplePoint.y / size }]);
  expect(sourceOp.keyColor).toEqual([0, 255, 0]);
  // 智能批量会把目标帧烘焙成位图，这里只确认被跳过的第三帧没有写入色键清理。
  expect(manifest.frames[2].operations.filter(({ type }) => type === "chromaKeyClean")).toEqual([]);

  await page.reload();
  await openFiles(page, [{ name: "smart-chroma.fp.html", mimeType: "text/html", buffer: saved }]);
  expect(await exportPngPixels(page)).toEqual(expected);
});

test("手动改背景色后丢弃取样点，纯色键日志不再提供智能模式", async ({ page }) => {
  const layouts = [
    { base: "#00ff00", rects: [{ ...subject, color: "#2040c0" }] },
    { base: "#00ff00", rects: [{ ...subject, color: "#2040c0" }] },
  ];

  await blockExternal(page);
  await page.goto(`${origin}/pages/video-to-frames/video-to-frames`);
  await openFiles(page, toFiles(await drawFrames(page, layouts)));
  const editor = await openEditor(page);

  const dialog = await openChromaKeyDialog(page);
  await pickKeyFromCanvas(dialog);
  await dialog.getByLabel("背景色").fill("#00fe00");
  await dialog.getByRole("button", { name: "应用色键清理" }).click();
  await expect(dialog).toHaveCount(0);

  await page.getByText("📋 批量应用", { exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "批量应用", exact: true });
  await expect(confirm.getByLabel("智能模式", { exact: true })).toBeHidden();
  await confirm.getByRole("button", { name: "确定" }).click();
  await expect(page.getByText("↩ 撤回批量应用", { exact: true })).toBeVisible();

  await closeEditor(page);
  const { manifest } = await readManifest(page);
  expect(manifest.frames[0].operations[0].samples).toBeUndefined();
});
