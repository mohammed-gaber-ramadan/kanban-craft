import { describe, expect, it } from "vitest";
import validationRs from "../../../crates/tc-core/src/validation.rs?raw";
import migrationSql from "../../../migrations/20261222000003_board_backgrounds.sql?raw";
// Background names are shown in board settings, so they live with the on-demand strings.
import en from "@/locales/en/extra.json";
import { BACKGROUND_CATEGORIES, BACKGROUNDS, backgroundOf, DEFAULT_BACKGROUND, isBackground, surfaceProps } from "./backgrounds";

const ids = BACKGROUNDS.map((b) => b.id);

/** Relative luminance (WCAG) of a #rrggbb colour. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r!) + 0.7152 * lin(g!) + 0.0722 * lin(b!);
}

describe("board background catalogue", () => {
  it("offers at least 24 new presets across the three required categories, plus the classic palette", () => {
    for (const c of ["solid", "gradient", "abstract"] as const) {
      expect(BACKGROUNDS.filter((b) => b.category === c).length).toBeGreaterThanOrEqual(8);
    }
    expect(BACKGROUNDS.filter((b) => b.category !== "classic").length).toBeGreaterThanOrEqual(24);
    expect(BACKGROUNDS.filter((b) => b.category === "classic").map((b) => b.id)).toEqual([
      "indigo",
      "moss",
      "amber",
      "plum",
      "teal",
      "rose",
      "slate",
      "sky",
    ]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(BACKGROUNDS.map((b) => b.category))).toEqual(new Set(BACKGROUND_CATEGORIES));
  });

  it("styles are genuinely different: gradients are gradients, abstracts are patterns", () => {
    for (const b of BACKGROUNDS.filter((p) => p.category === "solid")) expect(b.css).toMatch(/^#[0-9a-f]{6}$/);
    for (const b of BACKGROUNDS.filter((p) => p.category === "gradient")) expect(b.css).toMatch(/^linear-gradient\(/);
    for (const b of BACKGROUNDS.filter((p) => p.category === "abstract")) {
      expect(b.css).toMatch(/radial-gradient|repeating-linear-gradient|url\("data:image\/svg\+xml|linear-gradient\(rgb/);
    }
  });

  it("uses only local, generated artwork (no external images)", () => {
    for (const b of BACKGROUNDS) {
      expect(b.css).not.toMatch(/https?:/);
      for (const url of b.css.match(/url\("([^"]*)"\)/g) ?? []) expect(url).toMatch(/^url\("data:image\/svg\+xml,/);
    }
  });

  it("matches the server's list and the database constraint exactly", () => {
    const block = validationRs.split("pub const BOARD_BACKGROUNDS")[1]!.split("];")[0]!;
    const server = [...block.matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
    expect(new Set(server)).toEqual(new Set(ids));
    const check = migrationSql.split("check (background in (")[1]!.split("))")[0]!;
    const database = [...check.replace(/--.*$/gm, "").matchAll(/'([a-z-]+)'/g)].map((m) => m[1]);
    expect(new Set(database)).toEqual(new Set(ids));
    expect(validationRs).toContain(`DEFAULT_BOARD_BACKGROUND: &str = "${DEFAULT_BACKGROUND}"`);
    expect(migrationSql).toContain(`set default '${DEFAULT_BACKGROUND}'`);
  });

  it("names every preset and category in the locale", () => {
    for (const id of ids) expect((en.board.bg as Record<string, string>)[id], id).toBeTruthy();
    for (const c of BACKGROUND_CATEGORIES) expect((en.board.bgCategory as Record<string, string>)[c]).toBeTruthy();
  });

  it("marks light and dark presets correctly, so the dark theme dims them enough", () => {
    for (const b of BACKGROUNDS) {
      const l = luminance(b.swatch);
      if (b.tone === "light") expect(l, b.id).toBeGreaterThan(0.45);
      else expect(l, b.id).toBeLessThan(0.3);
    }
  });

  it("falls back to the default for unknown or missing values", () => {
    expect(isBackground("indigo")).toBe(true);
    expect(isBackground("neon")).toBe(false);
    expect(backgroundOf("neon").id).toBe(DEFAULT_BACKGROUND);
    expect(backgroundOf(undefined).id).toBe(DEFAULT_BACKGROUND);
    expect(backgroundOf("indigo").category).toBe("classic");
    const props = surfaceProps("linen");
    expect(props["data-tone"]).toBe("light");
    expect(props["data-background"]).toBe("linen");
    expect((props.style as Record<string, string>)["--board-bg"]).toContain("repeating-linear-gradient");
  });
});
