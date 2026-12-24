const { defineConfig } = require("playwright/test");
process.env.PORT ||= "44173";
module.exports = defineConfig({
  testDir: "./tests",
  workers: 2,
  use: { channel: process.env.BROWSER_CHANNEL || "chromium" },
  webServer: {
    command: "npm start",
    url: "http://127.0.0.1:" + process.env.PORT,
  },
});
