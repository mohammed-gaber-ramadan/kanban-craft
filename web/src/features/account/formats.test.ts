import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { AVATAR_COLORS, FORMAT_LOCALES, localeChoices, zoneChoices, zoneLabel } from "./formats";

const rust = readFileSync(resolve(__dirname, "../../../../crates/tc-core/src/validation.rs"), "utf8");
const listOf = (name: string) => [...rust.match(new RegExp(`pub const ${name}[^=]*= &\\[([^\\]]*)\\]`))![1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]);

describe("what a profile can hold", () => {
  it("offers exactly what the server accepts", () => {
    expect(listOf("AVATAR_COLORS")).toEqual([...AVATAR_COLORS]);
    expect(listOf("FORMAT_LOCALES")).toEqual(FORMAT_LOCALES);
  });

  it("has a colour with readable white letters for each avatar colour", () => {
    const css = readFileSync(resolve(__dirname, "../../index.css"), "utf8");
    const light = (hex: string) =>
      [1, 3, 5]
        .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
        .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i]!, 0);
    for (const color of AVATAR_COLORS) {
      const hex = css.match(new RegExp(`\\[data-avatar="${color}"\\] \\{ background-color: (#[0-9a-f]{6})`))?.[1];
      expect(hex, color).toBeDefined();
      expect(1.05 / (light(hex!) + 0.05), color).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("names formats in words, in order", () => {
    const list = localeChoices("en");
    expect(list).toHaveLength(FORMAT_LOCALES.length);
    expect(list.find((x) => x.value === "en-GB")!.label).toBe("English (United Kingdom)");
    expect(list.map((x) => x.label)).toEqual([...list.map((x) => x.label)].sort((a, b) => a.localeCompare(b, "en")));
  });

  it("names time zones with their difference at that moment, summer or winter", () => {
    expect(zoneLabel("America/New_York", Date.UTC(2030, 0, 15))).toBe("America/New York (UTC-5)");
    expect(zoneLabel("America/New_York", Date.UTC(2030, 6, 15))).toBe("America/New York (UTC-4)");
    expect(zoneLabel("Not/AZone")).toBe("Not/AZone");
  });

  it("keeps a chosen zone in the list even when the browser calls it something else", () => {
    expect(zoneChoices().map((z) => z.value)).toContain("UTC");
    expect(zoneChoices("Asia/Kolkata").map((z) => z.value)).toContain("Asia/Kolkata");
  });
});
