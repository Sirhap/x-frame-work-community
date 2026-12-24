const { test, expect } = require("playwright/test");
const { readFile } = require("node:fs/promises");
const JSZip = require("jszip");

const fixture = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 12"><defs><linearGradient id="tone"><stop offset="0" stop-color="#f02010"/><stop offset="1" stop-color="#f02010"/></linearGradient></defs><rect x="3" y="2" width="10" height="7" style="fill:url(#tone);fill-opacity:0.5"/></svg>';
const svgFile = (value = fixture, mimeType = "image/svg+xml") => ({
  name: "vector.svg", mimeType, buffer: Buffer.from(value),
});

async function choose(page, files) {
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.locator(".upload-area").click()]);
  await chooser.setFiles(files);
}

async function goExport(page) {
  await page.locator(".step1-bottom-actions .btn-primary").click();
  await page.locator(".step2-bottom-actions .btn-primary").click();
  await page.locator(".step2-bottom-actions .btn-primary").click();
  await expect(page.locator(".export-preview-canvas")).toBeVisible();
}

async function readPixels(page, bytes, type = "image/png") {
  return page.evaluate(async ({ encoded, type }) => {
    const decoded = Uint8Array.from(atob(encoded), (byte) => byte.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([decoded], { type }));
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      return {
        size: [canvas.width, canvas.height],
        inside: [...ctx.getImageData(4, 4, 1, 1).data],
        outside: [...ctx.getImageData(0, 0, 1, 1).data],
      };
    } finally {
      URL.revokeObjectURL(url);
    }
  }, { encoded: bytes.toString("base64"), type });
}

test.beforeEach(async ({ page }) => {
  const origin = "http://127.0.0.1:" + process.env.PORT;
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  await page.goto(origin);
});

test("SVG from generic MIME resolves a viewBox and survives the real PNG ZIP export", async ({ page }) => {
  await choose(page, svgFile(fixture, "application/octet-stream"));
  const preview = page.locator(".step1-confirm-preview-box").getByRole("img", { name: "vector.svg" });
  await expect(preview).toBeVisible();
  const canvas = preview.locator("canvas");
  await expect(canvas).toHaveJSProperty("width", 24);
  await expect(canvas).toHaveJSProperty("height", 12);
  expect(await canvas.evaluate((el) => el.getContext("2d").getImageData(4, 4, 1, 1).data[3])).toBe(128);
  await goExport(page);
  await page.locator(".export-format-chips").getByText("ZIP", { exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent("download"), page.locator(".export-actions-divider .btn-primary").click(),
  ]);
  const zip = await JSZip.loadAsync(await readFile(await download.path()));
  const png = await zip.file("frames/001.png").async("nodebuffer");
  const pixels = await readPixels(page, png);
  expect(pixels.size).toEqual([24, 12]);
  expect(pixels.outside).toEqual([0, 0, 0, 0]);
  expect(pixels.inside[3]).toBe(128);
  pixels.inside.slice(0, 3).forEach((value, i) => expect(Math.abs(value - [240, 32, 16][i])).toBeLessThan(3));
});

for (const [name, sample, message] of [
  ["external resource", fixture.replace("url(#tone)", "url(https://example.invalid/paint.svg)"), "外部资源"],
  ["invalid document", "<svg><rect></svg>", "不是有效的静态 SVG"],
  ["document type", "<!DOCTYPE svg>" + fixture, "不接受外部文档类型"],
  ["oversized dimension", fixture.replace("0 0 24 12", "0 0 6000 12"), "4096"],
]) {
  test(`rejects ${name} before changing the workspace`, async ({ page }) => {
    const outgoing = [];
    page.on("request", (request) => {
      if (request.url().includes("example.invalid")) outgoing.push(request.url());
    });
    const dialog = page.waitForEvent("dialog");
    await choose(page, svgFile(sample));
    const notice = await dialog;
    expect(notice.message()).toContain(message);
    await notice.dismiss();
    await expect(page.locator(".upload-area")).toBeVisible();
    await expect(page.locator(".step1-confirm-preview-box")).toHaveCount(0);
    expect(outgoing).toEqual([]);
  });
}

async function twoSvgFrames(page) {
  await choose(page, [
    svgFile(),
    { ...svgFile(fixture.replaceAll("#f02010", "#80c030")), name: "next.svg" },
  ]);
  await goExport(page);
  await page.locator(".export-format-chips").getByText("SVG", { exact: true }).click();
}

async function exportSvg(page, name) {
  await page.locator(".export-filename-row input").fill(name);
  const [download] = await Promise.all([
    page.waitForEvent("download"), page.locator(".export-actions-divider > .btn-primary").click(),
  ]);
  return { fileName: download.suggestedFilename(), bytes: await readFile(await download.path()) };
}

test("exports a single self-contained bitmap animation with the correct atlas frame timing", async ({ page, context }) => {
  await twoSvgFrames(page);
  await page.getByRole("spinbutton", { name: /SVG 帧率/ }).fill("10");
  await page.getByRole("checkbox", { name: "循环播放" }).uncheck();
  const result = await exportSvg(page, "bitmap-test");
  expect(result.fileName).toBe("bitmap-test.svg");
  const svgText = result.bytes.toString();
  expect(svgText).toContain('viewBox="0 0 24 12"');
  expect(svgText.match(/<image\b/g)).toHaveLength(1);
  expect(svgText).toContain("data:image/png;base64,");
  const doc = await context.newPage();
  await doc.goto("data:image/svg+xml;base64," + result.bytes.toString("base64"));
  const info = await doc.evaluate(() => {
    const svg = document.documentElement;
    svg.pauseAnimations();
    const movement = svg.querySelector("animateTransform");
    const pos = () => {
      const t = movement.parentElement.transform.animVal.getItem(0)?.matrix;
      return t ? [t.e, t.f] : [0, 0];
    };
    svg.setCurrentTime(0.05);
    const beginning = pos();
    svg.setCurrentTime(0.15);
    return { beginning, next: pos(), duration: movement.getAttribute("dur"), repeat: movement.getAttribute("repeatCount") };
  });
  expect(info.beginning).toEqual([0, 0]);
  expect(info.next).not.toEqual(info.beginning);
  expect(info.duration).toBe("0.200000s");
  expect(info.repeat).toBe("1");
});

test("exports declarative vector animation with no embedded bitmap or script", async ({ page, context }) => {
  await twoSvgFrames(page);
  await page.getByRole("button", { name: "矢量动画" }).click();
  const result = await exportSvg(page, "vector-motion");
  expect(result.fileName).toBe("vector-motion.svg");
  const svgText = result.bytes.toString();
  expect(svgText).toContain("<path");
  expect(svgText).not.toMatch(/<image\b|<script\b|data:image/);
  const doc = await context.newPage();
  await doc.goto("data:image/svg+xml;base64," + result.bytes.toString("base64"));
  const visibility = await doc.evaluate(() => {
    const svg = document.documentElement;
    svg.pauseAnimations();
    const read = () => [...svg.querySelectorAll("g")].map((g) => getComputedStyle(g).visibility);
    svg.setCurrentTime(0.04);
    const first = read();
    svg.setCurrentTime(0.12);
    return { first, second: read() };
  });
  expect(visibility.first).toEqual(["visible", "hidden"]);
  expect(visibility.second).toEqual(["hidden", "visible"]);
});

test("vector still exports one editable SVG per frame with matching names and RGBA", async ({ page }) => {
  await twoSvgFrames(page);
  await page.getByRole("button", { name: "矢量图", exact: true }).click();
  await page.locator(".sheet-naming-input input").fill("take_{n:02}");
  await expect(page.locator(".sheet-naming-preview-text")).toContainText("take_01.svg");
  const result = await exportSvg(page, "vectors");
  expect(result.fileName).toBe("vectors.zip");
  const zip = await JSZip.loadAsync(result.bytes);
  expect(zip.file(/\.svg$/).map((entry) => entry.name)).toEqual(["take_01.svg", "take_02.svg"]);
  const first = await zip.file("take_01.svg").async("nodebuffer");
  expect(first.toString()).toContain("<path");
  expect(first.toString()).not.toMatch(/<image\b|<script\b/);
  const pixels = await readPixels(page, first, "image/svg+xml");
  expect(pixels.size).toEqual([24, 12]);
  expect(pixels.outside).toEqual([0, 0, 0, 0]);
  expect(pixels.inside[3]).toBe(128);
  pixels.inside.slice(0, 3).forEach((value, i) => expect(Math.abs(value - [240, 32, 16][i])).toBeLessThan(3));
});

test("canceling vector export prevents download and allows a retry", async ({ page }) => {
  await twoSvgFrames(page);
  await page.getByRole("button", { name: "矢量动画" }).click();
  let downloads = 0;
  page.on("download", () => { downloads++; });
  const button = page.locator(".export-actions-divider > .btn-primary");
  await button.evaluate((element) => {
    const host = element.parentElement;
    const cancel = new MutationObserver(() => {
      const control = host.querySelector('.exporting [data-role="cancel"]');
      if (!control) return;
      cancel.disconnect();
      control.click();
    });
    cancel.observe(host, { childList: true });
  });
  await button.click();
  await expect(button).toBeVisible();
  await expect(page.locator(".export-done")).toHaveCount(0);
  expect(downloads).toBe(0);
  expect((await exportSvg(page, "retry")).fileName).toBe("retry.svg");
  expect(downloads).toBe(1);
});

test("a saved project reopens the rasterized SVG frame and its SVG export settings", async ({ page }) => {
  await choose(page, svgFile());
  await goExport(page);
  await page.locator(".export-format-chips").getByText("SVG", { exact: true }).click();
  await page.getByRole("button", { name: "矢量图", exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator(".save-project-trigger").click(),
  ]);
  const bytes = await readFile(await download.path());
  const archive = await JSZip.loadAsync(bytes);
  const manifest = JSON.parse(await archive.file("manifest.json").async("string"));
  const png = await archive.file(manifest.frames[0].fileName).async("nodebuffer");
  expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  expect(manifest.step3).toMatchObject({ exportFormat: "svg", svgMode: "still" });
  await page.reload();
  await choose(page, { name: "reopen.fp.html", mimeType: "text/html", buffer: bytes });
  await goExport(page);
  await expect(page.getByRole("button", { name: "矢量图", exact: true })).toHaveAttribute("aria-pressed", "true");
  const reopened = await exportSvg(page, "from-reopen");
  expect(reopened.fileName).toBe("from-reopen.zip");
  const vector = await JSZip.loadAsync(reopened.bytes);
  expect(vector.file("001.svg")).not.toBeNull();
});
