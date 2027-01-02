import { defineConfig, devices } from "@playwright/test";
import { BASE_URL, PART } from "./e2e/env";

const part = PART > 1 ? `-${PART}` : "";

/**
 * End-to-end tests against the real native server and a dedicated, freshly reset
 * PostgreSQL database (kanban_craft_e2e). Projects run in order: the desktop
 * journey creates the first administrator; later projects reuse that account.
 */
const config = defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 7_000 },
  reporter: [["list"], ["json", { outputFile: `../test-results/playwright-results${part}.json` }]],
  outputDir: `../test-results/playwright${part}`,
  use: {
    baseURL: BASE_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: process.env.TC_E2E_MANAGED_SERVER === "1" ? undefined : {
    command: "node e2e/start-server.mjs",
    url: `${BASE_URL}/readyz`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: "ignore",
    stderr: "pipe",
  },
  projects: [
    { name: "desktop", testMatch: /journey\.spec\.ts/, grep: PART > 2 ? /first run/ : undefined, use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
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
    {
      name: "card-details",
      testMatch: /card-details\.spec\.ts/,
      dependencies: ["refinements"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
    },
    {
      name: "phase-1g",
      testMatch: /phase-1g\.spec\.ts/,
      dependencies: ["card-details"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 860 } },
    },
    {
      name: "claude-desktop",
      testMatch: /claude-desktop\.spec\.ts/,
      dependencies: ["phase-1g"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 860 } },
    },
    {
      name: "chatgpt",
      testMatch: /chatgpt\.spec\.ts/,
      dependencies: ["claude-desktop"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 860 } },
    },
    {
      name: "export",
      testMatch: /export\.spec\.ts/,
      dependencies: ["chatgpt"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 860 } },
    },
    {
      name: "help",
      testMatch: /[\\/]help\.spec\.ts/,
      dependencies: ["export"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 860 } },
    },
    {
      name: "account",
      testMatch: /account\.spec\.ts/,
      dependencies: ["help"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 860 } },
    },
    {
      name: "smarter",
      testMatch: /smarter\.spec\.ts/,
      dependencies: ["account"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 860 } },
    },
    {
      name: "planning",
      testMatch: /planning\.spec\.ts/,
      dependencies: ["account"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 860 } },
    },
    {
      name: "imports",
      testMatch: /imports\.spec\.ts/,
      dependencies: ["account"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 860 } },
    },
    {
      name: "assistant",
      testMatch: /assistant\.spec\.ts/,
      dependencies: ["account"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 860 } },
    },
    {
      name: "agent",
      testMatch: /agent\.spec\.ts/,
      dependencies: ["account"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 860 } },
    },
    {
      name: "organization-claude",
      testMatch: /organization-claude\.spec\.ts/,
      dependencies: ["account"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 860 } },
    },
    {
      name: "across",
      testMatch: /across\.spec\.ts/,
      dependencies: ["account"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 860 } },
    },
    {
      name: "backups",
      testMatch: /backups\.spec\.ts/,
      dependencies: ["account"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 860 } },
    },
    {
      name: "widths",
      testMatch: /widths\.spec\.ts/,
      dependencies: ["account"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 860 } },
    },
    // README screenshots from sample data on a fresh database; opt-in only:
    //   TC_README_SHOTS=1 npx playwright test --project=readme
    ...(process.env.TC_README_SHOTS === "1"
      ? [{ name: "readme", testMatch: /readme\.spec\.ts/, use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } }]
      : []),
    // The Help Center's pictures, from the same sample data; opt-in, see the file.
    ...(process.env.TC_HELP_SHOTS === "1"
      ? [{ name: "help-pictures", testMatch: /help-pictures\.spec\.ts/, use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1.5 } }]
      : []),
    // Crafty and Backups, which need the stand-ins; opt-in, see the file.
    ...(process.env.TC_CRAFTY_SHOTS === "1"
      ? [{ name: "crafty-pictures", testMatch: /crafty-pictures\.spec\.ts/, use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 820 }, deviceScaleFactor: 1.5 } }]
      : []),
    // How long a card takes to open; opt-in, see the file.
    ...(process.env.TC_CARD_SPEED === "1"
      ? [{ name: "card-speed", testMatch: /card-speed\.spec\.ts/, use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } }]
      : []),
  ],
});

// The same tests in another engine: TC_BROWSER=firefox or webkit. These are the
// engines as Playwright builds them, not Safari itself and not real phones.
const engine = process.env.TC_BROWSER;
if (engine === "firefox" || engine === "webkit") {
  config.timeout = 240_000; // both start and draw more slowly here
  for (const p of config.projects ?? []) {
    const use = p.use ?? {};
    if (use.isMobile) {
      // Firefox has no phone emulation: a small touch screen instead.
      p.use =
        engine === "webkit"
          ? { ...devices["iPhone 14"], browserName: engine }
          : { browserName: engine, viewport: use.viewport, hasTouch: true };
    } else {
      p.use = { ...devices[engine === "webkit" ? "Desktop Safari" : "Desktop Firefox"], viewport: use.viewport, deviceScaleFactor: 1, browserName: engine };
    }
  }
} else if (config.use && process.env.TC_E2E_CHROMIUM_CHANNEL) {
  config.use.channel = process.env.TC_E2E_CHROMIUM_CHANNEL;
}

export default config;
