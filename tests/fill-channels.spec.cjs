const { readFile } = require("node:fs/promises");
const { expect, test } = require("playwright/test");

const JSZip = require("jszip");

test("default flood fill respects locked channels through transparent fill and project replay", async ({
  page,
}) => {
  const origin = `http://127.0.0.1:${process.env.PORT}`;
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  await page.goto(origin);
  const fixture = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 24;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#204060";
    ctx.fillRect(0, 0, 32, 24);
    ctx.fillStyle = "#cc3333";
    ctx.fillRect(12, 0, 4, 24);
    return canvas.toDataURL().split(",")[1];
  });
  async function open(file) {
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.locator(".upload-area").click(),
    ]);
    await chooser.setFiles(file);
    await page.locator(".step1-bottom-actions .btn-primary").click();
  }
  await open({ name: "channels.png", mimeType: "image/png", buffer: Buffer.from(fixture, "base64") });
  await page.locator(".thumbnail-cell").first().click();
  const canvas = page.locator("#editCanvas");
  await expect(canvas).toBeVisible();
  const rgb = page.locator(".editor-overlay .color-row .channel-mask-checkbox");
  const alpha = page.locator(".editor-overlay .alpha-slider-row .channel-mask-checkbox");
  const pixel = (x) => canvas.evaluate((el, x) => [...el.getContext("2d").getImageData(x, 12, 1, 1).data], x);
  const fill = async (x) => {
    const bounds = await canvas.boundingBox();
    await page.mouse.click(bounds.x + (bounds.width * x) / 32, bounds.y + bounds.height / 2);
  };
  await page.locator(".editor-overlay .tool-btn-split").filter({ hasText: "填充" }).click();
  const apply = page.getByRole("button", { name: "应用效果" });
  await fill(6);
  await page.locator(".editor-overlay .alpha-input input").fill("128");
  await rgb.click();
  await alpha.click();
  await expect(apply).toBeDisabled();
  expect(await pixel(6)).toEqual([32, 64, 96, 255]);
  await expect(page.locator(".editor-actions-bar .btn-secondary").first()).toHaveClass(
    /btn-disabled-secondary/,
  );
  await alpha.click();
  await apply.click();
  expect(await pixel(6)).toEqual([32, 64, 96, 128]);
  await fill(22);
  await rgb.click();
  await alpha.click();
  await page.locator(".fill-blend-mode-row .eraser-restore-seg-btn").filter({ hasText: "加色" }).click();
  await apply.click();
  expect(await pixel(22)).toEqual([32, 255, 96, 255]);
  await page.getByTitle("使用透明色填充", { exact: true }).click();
  await fill(22);
  await apply.click();
  expect(await pixel(22)).toEqual([0, 0, 0, 255]);
  await page.locator(".editor-bottom-bar .btn-primary").click();
  const [saved] = await Promise.all([
    page.waitForEvent("download"),
    page.locator(".save-project-trigger").click(),
  ]);
  const bytes = await readFile(await saved.path());
  const archive = await JSZip.loadAsync(bytes);
  const manifest = JSON.parse(await archive.file("manifest.json").async("string"));
  expect(manifest.frames[0].operations.map((op) => [op.blendMode, op.channelMask])).toEqual([
    ["replace", { rgb: false, alpha: true }],
    ["add", { rgb: true, alpha: false }],
    ["replace", { rgb: true, alpha: false }],
  ]);
  await page.reload();
  await open({ name: "channels.fp.html", mimeType: "text/html", buffer: bytes });
  await page.locator(".step2-bottom-actions .btn-primary").click();
  await page.locator(".step2-bottom-actions .btn-primary").click();
  await page.locator(".export-format-chips").getByText("ZIP", { exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator(".export-actions-divider .btn-primary").click(),
  ]);
  const result = await JSZip.loadAsync(await readFile(await download.path()));
  const png = result.file(/\.png$/i)[0];
  const actual = await page.evaluate(
    async (data) => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(data)], { type: "image/png" }));
      const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      return [...ctx.getImageData(0, 0, 32, 24).data];
    },
    [...(await png.async("uint8array"))],
  );
  const row = [
    ...Array(12).fill([32, 64, 96, 128]),
    ...Array(4).fill([204, 51, 51, 255]),
    ...Array(16).fill([0, 0, 0, 255]),
  ].flat();
  expect(Buffer.from(actual).equals(Buffer.from(Array(24).fill(row).flat()))).toBe(true);
});
