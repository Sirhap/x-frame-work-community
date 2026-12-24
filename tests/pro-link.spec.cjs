const { test, expect } = require("playwright/test");
const path = require("node:path");

test("换色 Pro 在新标签页打开官网并保留当前填充预览", async ({ page, context }) => {
  const site = "https://xframe-work.sirhao.top/";
  const visits = [];
  await context.route(site + "**", async (route) => {
    visits.push(route.request().url());
    await route.fulfill({ contentType: "text/html", body: "X-Frame-Work" });
  });
  await page.goto("http://127.0.0.1:" + process.env.PORT);
  const chooser = page.waitForEvent("filechooser");
  await page.locator(".upload-area").click();
  await (await chooser).setFiles(path.join(__dirname, "../landing/blade-4.8df6378680a8c46f.webp"));
  await page.locator(".step1-bottom-actions .btn-primary").click();
  await page.locator(".thumbnail-cell").first().click();
  const link = page.getByRole("link", { name: /换色 Pro/ });
  await expect(link).toBeVisible();
  await page.locator(".tool-btn-split").filter({ hasText: "填充" }).click();
  await page.locator("#editCanvas").click();
  const preview = page.getByRole("button", { name: "应用效果" });
  await expect(preview).toBeVisible();
  expect(visits).toEqual([]);
  const popup = page.waitForEvent("popup");
  await link.click();
  const tab = await popup;
  await expect(tab).toHaveURL(site);
  expect(await tab.evaluate(() => [window.opener, document.referrer])).toEqual([null, ""]);
  expect(visits).toEqual([site]);
  await tab.close();
  await expect(preview).toBeVisible();
});
