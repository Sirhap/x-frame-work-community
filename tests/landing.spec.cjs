const { test, expect } = require("playwright/test");
for (const path of ["/landing/", "/landing/en.html"]) {
  test(
    "Preview the sequence and open the editor from " + path,
    async ({ page }) => {
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto("http://127.0.0.1:" + process.env.PORT + path);
      await expect(page.locator(".keyframe")).toHaveCount(6);
      await page.locator("#transparency").click();
      await expect(page.locator("#transparency-grid")).toHaveAttribute(
        "visibility",
        "visible",
      );
      await page.locator(".keyframe").first().click();
      await expect(page.locator("#source-frame")).toHaveAttribute(
        "href",
        /blade-1\./,
      );
      await page.locator("#play").click();
      await expect(page.locator("#source-frame")).not.toHaveAttribute(
        "href",
        /blade-1\./,
      );
      await page.locator(".actions .primary").click();
      await expect(page.locator(".upload-area")).toBeVisible();
      expect(errors).toEqual([]);
    },
  );
}
