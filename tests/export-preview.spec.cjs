const { test, expect } = require("playwright/test");
const { readFile } = require("node:fs/promises");
const JSZip = require("jszip");

test.beforeEach(async ({ page }) => {
  const origin = "http://127.0.0.1:" + process.env.PORT;
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  await page.goto(origin);
  const samples = await page.evaluate(() =>
    ["#ca3456", "#06ac38", "#5690dd"].map((color) => {
      const c = document.createElement("canvas");
      c.width = 640;
      c.height = 320;
      const ctx = c.getContext("2d");
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 320, 320);
      ctx.fillStyle = "#142536";
      ctx.fillRect(320, 0, 320, 320);
      return c.toDataURL().split(",")[1];
    }),
  );
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.locator(".upload-area").click(),
  ]);
  await chooser.setFiles(
    samples.map((data, i) => ({
      name: "source-" + i + ".png",
      mimeType: "image/png",
      buffer: Buffer.from(data, "base64"),
    })),
  );
  await page.locator(".step1-bottom-actions .btn-primary").click();
  await page.locator(".step2-bottom-actions .btn-primary").click();
  await page.locator(".step2-bottom-actions .btn-primary").click();
  await expect(page.locator(".export-preview-canvas")).toBeVisible();
});

test("export preview fits a 2:1 image and tracks geometry changes", async ({ page }) => {
  const canvas = page.locator(".export-preview-canvas");
  const inner = page.locator(".export-preview-canvas-inner");
  const size = async () => canvas.evaluate((el) => [el.clientWidth, el.clientHeight]);
  expect(await canvas.evaluate((el) => [el.width, el.height])).toEqual([512, 256]);
  const available = await page.locator(".export-preview-canvas-wrap").evaluate((el) => el.clientWidth);
  const [desktopWidth, desktopHeight] = await size();
  expect(desktopWidth).toBeGreaterThan(300);
  expect(desktopWidth).toBeLessThanOrEqual(Math.min(512, available));
  expect(Math.abs(desktopWidth / 2 - desktopHeight)).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 390, height: 844 });
  const [w, h] = await size();
  expect(w).toBeLessThanOrEqual(366);
  expect(Math.abs(w / 2 - h)).toBeLessThanOrEqual(1);
  expect(await inner.evaluate((el) => [el.clientWidth, el.clientHeight])).toEqual([w, h]);
  const preset = page.locator(".resolution-chips");
  await preset.getByText("64×64", { exact: true }).click();
  await expect(page.locator(".export-preview-dim").first()).toHaveText("64 × 64");
  expect(await size()).toEqual([64, 64]);
  await preset.getByText("自定义", { exact: true }).click();
  await page.getByLabel("保持宽高比").uncheck();
  await page.getByLabel("自定义宽度").fill("-128");
  await page.getByLabel("自定义高度").fill("64");
  expect(await size()).toEqual([128, 64]);
  expect(await canvas.evaluate((c) => [...c.getContext("2d").getImageData(24, 28, 1, 1).data])).toEqual([
    20, 37, 54, 255,
  ]);
});

test("export filename fields match actual ZIP names and preserve edits between formats", async ({ page }) => {
  const prefix = page.locator(".export-filename-row input");
  const naming = page.locator(".sheet-naming-input input");
  expect(await prefix.inputValue()).toMatch(/^video-frames-\d{8}-\d{6}$/);
  expect(await naming.inputValue()).toBe("{n:03}");
  const pick = (label) => page.locator(".export-format-chips").getByText(label, { exact: true }).click();
  await pick("Sprite Sheet");
  expect(await naming.inputValue()).toBe("spritesheet_{n}");
  await naming.fill("walk_{n:02}");
  await prefix.fill("walk");
  await pick("ZIP");
  expect(await naming.inputValue()).toBe("walk_{n:02}");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator(".export-actions-divider .btn-primary").click(),
  ]);
  expect(download.suggestedFilename()).toBe("walk.zip");
  const zip = await JSZip.loadAsync(await readFile(await download.path()));
  expect(zip.file(/\.png$/).map((entry) => entry.name)).toEqual([
    "frames/walk_01.png",
    "frames/walk_02.png",
    "frames/walk_03.png",
  ]);
});

test("export scrubber follows manual and button navigation", async ({ page }) => {
  const slider = page.locator(".export-preview-frame-slider");
  const thumb = slider.locator(".uni-slider-thumb");
  await page.locator(".export-preview-nav-btn").last().click();
  expect(await thumb.evaluate((el) => el.style.left)).toBe("50%");
  const box = await slider.locator(".uni-slider-tap-area").boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.98, box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator(".export-preview-frame-input input")).toHaveValue("3");
  expect(
    await page
      .locator(".export-preview-canvas")
      .evaluate((el) => [...el.getContext("2d").getImageData(20, 20, 1, 1).data]),
  ).toEqual([86, 144, 221, 255]);
  await slider.press("Home");
  await expect(page.locator(".export-preview-frame-input input")).toHaveValue("1");
  const play = page.locator(".export-preview-play-btn");
  await play.click();
  await expect(play).toHaveAttribute("aria-label", "暂停预览");
  await play.click();
  await expect(play).toHaveAttribute("aria-label", "播放预览");
});

test("dragging frame number and signed dimensions updates the live preview", async ({ page }) => {
  async function drag(input, delta) {
    await input.scrollIntoViewIfNeeded();
    const box = await input.boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + delta, y, { steps: 4 });
    await page.mouse.up();
  }
  const frame = page.getByLabel("预览帧号");
  await drag(frame, 8);
  await expect(frame).toHaveValue("3");
  await expect(page.locator(".export-preview-frame-slider")).toHaveAttribute("aria-valuenow", "3");
  await page.locator(".resolution-chips").getByText("自定义", { exact: true }).click();
  const dims = page.locator(".export-preview-dim").first();
  await expect(dims).toHaveText("256 × 128");
  await drag(page.getByLabel("自定义宽度"), 8);
  await expect(dims).toHaveText("264 × 132");
  await drag(page.getByRole("spinbutton", { name: "横向缩放 (%)" }), 9);
  await expect(page.getByRole("spinbutton", { name: "纵向缩放 (%)" })).toHaveValue("50");
  await page.getByRole("button", { name: "完整显示" }).click();
  await expect(page.getByRole("spinbutton", { name: "纵向缩放 (%)" })).toHaveValue("41");
  await page.locator(".export-checkbox-label").click();
  await expect(page.locator(".export-filename-row input")).toBeDisabled();
  const header = page.locator(".compare-panel-header");
  await header.click();
  await expect(page.locator(".fp-compare-body")).toBeVisible();
  await header.click();
  await expect(page.locator(".fp-compare-body")).toBeHidden();
});

test("preview speed and animation playback follow the selected format and stop at the final frame", async ({
  page,
}) => {
  const time = page.locator(".export-preview-dim").last();
  const frame = page.getByLabel("预览帧号");
  const speed = page.getByRole("slider", { name: "播放速度" });
  const play = page.locator(".export-preview-play-btn");
  const pick = (format) => page.locator(".export-format-chips").getByText(format, { exact: true }).click();
  await expect(speed).toHaveAttribute("aria-valuenow", "200");
  await speed.press("Home");
  await expect(time).toHaveText("时长 1.5s");
  await speed.press("End");
  await expect(time).toHaveText("时长 0.15s");
  await page.locator(".export-preview-nav-btn").first().click();
  await expect(frame).toHaveValue("1");
  const now = new Date("2026-12-13T01:00:00Z");
  await page.clock.install({ time: now });
  await page.clock.pauseAt(new Date(now.getTime() + 1000));
  await pick("GIF");
  await expect(time).toHaveText("循环 0.25s");
  await expect(play).toHaveAttribute("aria-label", "暂停预览");
  await page.getByRole("checkbox", { name: "循环播放" }).uncheck();
  await expect(time).toHaveText("时长 0.25s");
  await page.clock.runFor(82);
  await expect(frame).toHaveValue("1");
  await page.clock.runFor(1);
  await expect(frame).toHaveValue("2");
  await page.clock.runFor(166);
  await expect(frame).toHaveValue("3");
  await expect(play).toHaveAttribute("aria-label", "播放预览");
  await play.click();
  await expect(frame).toHaveValue("1");
  await pick("MP4");
  await expect(time).toHaveText("0.10s");
  await page.clock.runFor(33);
  await expect(frame).toHaveValue("2");
  await page.locator(".export-preview-nav-btn").last().click();
  await expect(play).toHaveAttribute("aria-label", "播放预览");
  await page.clock.runFor(90);
  await expect(frame).toHaveValue("3");
  await pick("ZIP");
  await expect(time).toHaveText("时长 0.15s");
  await expect(frame).toHaveValue("1");
});

test("large comparison layers share the main preview scale and lock alignment for equal sizes", async ({
  page,
}) => {
  await page.locator(".compare-panel-header").click();
  const importReference = async (width, height) => {
    const png = await page.evaluate(
      ([w, h]) => {
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        canvas.getContext("2d").fillRect(0, 0, w, h);
        return canvas.toDataURL().split(",")[1];
      },
      [width, height],
    );
    const [picker] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.locator(".compare-import-card").first().click(),
    ]);
    const name = width + ".png";
    await picker.setFiles({ name, mimeType: "image/png", buffer: Buffer.from(png, "base64") });
    await expect(page.getByText(name, { exact: true })).toBeVisible();
  };
  const align = page.getByRole("button", { name: "参考画面对齐" });
  const front = page.locator(".compare-overlay-canvas-front");
  await importReference(640, 320);
  await expect(align).toBeDisabled();
  await expect(front).toHaveAttribute("width", "512");
  await importReference(320, 160);
  await expect(align).toBeEnabled();
  const sampleAlpha = () =>
    front.evaluate((el) => {
      const ctx = el.getContext("2d");
      return [127, 128, 383, 384].map((x) => ctx.getImageData(x, 128, 1, 1).data[3]);
    });
  expect(await sampleAlpha()).toEqual([0, 255, 255, 0]);
  await importReference(1280, 640);
  const main = page.locator(".export-preview-canvas");
  await expect(main).toHaveAttribute("width", "512");
  await expect(main).toHaveAttribute("height", "256");
  const colors = await main.evaluate((el) =>
    [127, 128, 383, 384].map((x) => [...el.getContext("2d").getImageData(x, 128, 1, 1).data].slice(0, 3)),
  );
  expect(colors).toEqual([
    [204, 204, 204],
    [202, 52, 86],
    [20, 37, 54],
    [255, 255, 255],
  ]);
});

test("ZIP skips recompression only when disabled and still verifies every entry", async ({ page }) => {
  for (const [label, method] of [["关闭", 0], ["标准", 8]]) {
    await page.locator(".seg-control .seg-item").getByText(label, { exact: true }).click();
    const [file] = await Promise.all([
      page.waitForEvent("download"),
      page.locator(".export-actions-divider button.btn-standard").click(),
    ]);
    await page.getByText("重新导出", { exact: true }).click();
    const bytes = await readFile(await file.path());
    const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
    const frames = zip.file(/\.png$/);
    expect(frames).toHaveLength(3);
    for (const frame of frames) {
      // Check the compression method in the local file header, not just the requested option.
      const offset = bytes.indexOf(Buffer.from(frame.name)) - 30;
      expect(bytes.readUInt32LE(offset)).toBe(0x04034b50);
      expect(bytes.readUInt16LE(offset + 8)).toBe(method);
      const png = await frame.async("nodebuffer");
      expect(png.subarray(1, 4).toString()).toBe("PNG");
    }
  }
});
