import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests",
  use: { viewport: { width: 1240, height: 950 }, channel: "chrome" },
});
