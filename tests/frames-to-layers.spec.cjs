const { test, expect } = require("playwright/test");
const { readFile } = require("node:fs/promises");
const JSZip = require("jszip");

async function choose(page, files) {
  const [picker] = await Promise.all([page.waitForEvent("filechooser"), page.locator(".upload-area").click()]);
  await picker.setFiles(files);
}

async function organizer(page) {
  await page.locator(".step1-bottom-actions .btn-primary").click();
  await page.locator(".step2-bottom-actions .btn-primary").click();
  await expect(page.locator(".organize-split")).toBeVisible();
}

async function saveProject(page) {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator(".save-project-trigger").click(),
  ]);
  const bytes = await readFile(await download.path());
  const zip = await JSZip.loadAsync(bytes);
  return { bytes, zip, manifest: JSON.parse(await zip.file("manifest.json").async("string")) };
}

async function firstExport(page) {
  await page.locator(".step2-bottom-actions .btn-primary").click();
  await page.locator(".export-format-chips").getByText("ZIP", { exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent("download"), page.locator(".export-actions-divider > .btn-primary").click(),
  ]);
  const zip = await JSZip.loadAsync(await readFile(await download.path()));
  const files = zip.file(/\.png$/);
  const png = await files[0].async("base64");
  const colors = await page.evaluate(async (png) => {
    const img = new Image();
    img.src = "data:image/png;base64," + png;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0);
    return [1, 5, 9].map((x) => [...ctx.getImageData(x, 2, 1, 1).data]);
  }, png);
  return { files: files.length, colors };
}

test.beforeEach(async ({ page }) => {
  const origin = "http://127.0.0.1:" + process.env.PORT;
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  await page.goto(origin);
  const data = await page.evaluate(() => ["#e02236", "#10b046", "#3054ee"].map((color, index) => {
    const canvas = document.createElement("canvas");
    canvas.width = 12;
    canvas.height = 8;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = color;
    ctx.fillRect(index * 4, 1, 4, 4);
    return canvas.toDataURL().split(",")[1];
  }));
  await choose(page, data.map((value, index) => ({
    name: "frame-" + index + ".png", mimeType: "image/png", buffer: Buffer.from(value, "base64"),
  })));
  await organizer(page);
});

const workset = (page) => page.locator(".selected-count-inline span");
const convert = (page) => page.getByRole("button", { name: "转为图层", exact: true });
const undo = (page) => page.getByRole("button", { name: "撤回图层修改", exact: true });
const redo = (page) => page.getByRole("button", { name: "重做图层修改", exact: true });

test("conversion preserves source order, moves just the selected source frames out of the workset, and survives reopening", async ({ page }) => {
  await page.locator(".organizer-tools-fold > summary").click();
  await expect(convert(page)).toBeDisabled();
  const thumbs = page.locator(".thumbnail-cell");
  await thumbs.first().click();
  await thumbs.nth(1).click({ modifiers: ["Shift"] });
  await page.locator(".organizer-tools-fold > summary").click();
  await convert(page).click();
  await expect(page.locator(".fp-organize-message")).toHaveText("已转为 2 个图层");
  await expect(workset(page)).toContainText("1 / 3");
  await expect(thumbs).toHaveCount(3);
  await expect(page.locator(".cell-highlighted.cell-dimmed")).toHaveCount(2);
  await page.locator(".organizer-tools-fold > summary").click();
  await expect(undo(page)).toBeVisible();
  await page.locator(".organizer-tools-fold > summary").click();
  const { bytes, zip, manifest } = await saveProject(page);
  expect(manifest.layers.registry.map(({ id }) => id)).toEqual(["L0", "L1", "L2"]);
  expect(manifest.frames.map(({ selected }) => selected)).toEqual([false, false, true]);
  const refs = manifest.frames[2].operations.map(({ type, layerId, ref }) => [type, layerId, ref]);
  expect(refs).toEqual([["placeImage", "L1", "b1"], ["placeImage", "L2", "b2"]]);
  expect(zip.file(/resources\/b[12]\.png$/)).toHaveLength(2);
  expect(manifest.batchStack.at(-1).globalLayerOp.frameFlags).toHaveLength(2);

  await page.reload();
  await choose(page, { name: "converted.fp.html", mimeType: "text/html", buffer: bytes });
  await organizer(page);
  await expect(workset(page)).toContainText("1 / 3");
  expect(await firstExport(page)).toEqual({
    files: 1, colors: [[224, 34, 54, 255], [16, 176, 70, 255], [48, 84, 238, 255]],
  });
});

test("undo and redo restore both workset flags and layer structure", async ({ page }) => {
  await page.locator(".thumbnail-cell").nth(1).click();
  await page.locator(".organizer-tools-fold > summary").click();
  await convert(page).click();
  await expect(workset(page)).toContainText("2 / 3");
  await page.locator(".organizer-tools-fold > summary").click();
  await undo(page).click();
  await expect(workset(page)).toContainText("3 / 3");
  await page.locator(".organizer-tools-fold > summary").click();
  await expect(redo(page)).toBeVisible();
  await page.locator(".organizer-tools-fold > summary").click();
  const restored = (await saveProject(page)).manifest;
  expect(restored.layers.registry.map(({ id }) => id)).toEqual(["L0"]);
  expect(restored.frames.every(({ operations, selected }) => selected && operations.length === 0)).toBe(true);
  await page.locator(".organizer-tools-fold > summary").click();
  await redo(page).click();
  await expect(workset(page)).toContainText("2 / 3");
  const repeated = (await saveProject(page)).manifest;
  expect(repeated.layers.registry.map(({ id }) => id)).toEqual(["L0", "L1"]);
  expect(repeated.frames.map(({ selected }) => selected)).toEqual([true, false, true]);
});

test("conversion refuses to remove the last workset frame without changing layers", async ({ page }) => {
  const cells = page.locator(".thumbnail-cell");
  await cells.last().locator(".check-icon").click();
  await cells.first().click();
  await cells.nth(1).click({ modifiers: ["Shift"] });
  await page.locator(".organizer-tools-fold > summary").click();
  await convert(page).click();
  await expect(page.locator(".fp-organize-message")).toHaveText("转化后工作集将为空，请至少保留一帧");
  await expect(undo(page)).toBeHidden();
  await expect(workset(page)).toContainText("2 / 3");
  await expect(page.locator(".cell-highlighted")).toHaveCount(2);
  const { manifest } = await saveProject(page);
  expect(manifest.frames.every(({ operations }) => !operations?.length)).toBe(true);
  expect(manifest.frames.map(({ selected }) => selected)).toEqual([true, true, false]);
});

test("reopened project can undo the persisted conversion and recover its pre-conversion workset", async ({ page }) => {
  await page.locator(".thumbnail-cell").first().click();
  await page.locator(".organizer-tools-fold > summary").click();
  await convert(page).click();
  await expect(workset(page)).toContainText("2 / 3");
  const { bytes } = await saveProject(page);
  await page.reload();
  await choose(page, { name: "resume-conversion.fp.html", mimeType: "text/html", buffer: bytes });
  await organizer(page);
  await page.locator(".organizer-tools-fold > summary").click();
  await expect(undo(page)).toBeEnabled();
  await page.locator(".organizer-tools-fold > summary").click();
  await page.locator(".organizer-tools-fold > summary").click();
  await undo(page).click();
  await expect(workset(page)).toContainText("3 / 3");
  const { manifest } = await saveProject(page);
  expect(manifest.layers.registry.map(({ id }) => id)).toEqual(["L0"]);
  expect(manifest.frames.every(({ selected, operations }) => selected && operations.length === 0)).toBe(true);
});
