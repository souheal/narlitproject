import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./qa",
  use: {
    baseURL: "http://127.0.0.1:39586",
    channel: process.env.PLAYWRIGHT_CHANNEL,
  },
  webServer: [
    { command: "node qa/server.mjs", url: "http://127.0.0.1:8000/api/v1/subscription/plans" },
    { command: "node node_modules/next/dist/bin/next start -H 127.0.0.1 -p 39586", url: "http://127.0.0.1:39586" },
  ],
});
