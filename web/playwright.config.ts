import { defineConfig, devices } from "@playwright/test";
import { BASE_URL } from "./e2e/env";

/**
 * End-to-end tests against the real native server and a dedicated, freshly reset
 * PostgreSQL database (kanban_craft_e2e). Projects run in order: the desktop
 * journey creates the first administrator; later projects reuse that account.
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 7_000 },
  reporter: [["list"], ["json", { outputFile: "../test-results/playwright-results.json" }]],
  outputDir: "../test-results/playwright",
  use: {
    baseURL: BASE_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "node e2e/start-server.mjs",
    url: `${BASE_URL}/readyz`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: "ignore",
    stderr: "pipe",
  },
  projects: [
    { name: "desktop", testMatch: /journey\.spec\.ts/, use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    {
      name: "essentials",
      testMatch: /essentials\.spec\.ts/,
      dependencies: ["desktop"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
    },
    {
      name: "mobile",
      testMatch: /mobile\.spec\.ts/,
      dependencies: ["essentials"],
      use: { ...devices["Pixel 7"], browserName: "chromium" },
    },
    {
      name: "quality",
      testMatch: /quality\.spec\.ts/,
      dependencies: ["mobile"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
    },
    {
      name: "team",
      testMatch: /team\.spec\.ts/,
      dependencies: ["quality"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 860 } },
    },
    {
      name: "collab",
      testMatch: /collab\.spec\.ts/,
      dependencies: ["team"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 860 } },
    },
    {
      name: "productivity",
      testMatch: /productivity\.spec\.ts/,
      dependencies: ["collab"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 860 } },
    },
    {
      name: "v030",
      testMatch: /v030\.spec\.ts/,
      dependencies: ["productivity"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 860 } },
    },
    {
      name: "refinements",
      testMatch: /refinements\.spec\.ts/,
      dependencies: ["v030"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 860 } },
    },
    // README screenshots from sample data on a fresh database; opt-in only:
    //   TC_README_SHOTS=1 npx playwright test --project=readme
    ...(process.env.TC_README_SHOTS === "1"
      ? [{ name: "readme", testMatch: /readme\.spec\.ts/, use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } }]
      : []),
  ],
});
