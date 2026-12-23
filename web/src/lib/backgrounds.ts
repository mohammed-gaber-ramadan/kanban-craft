// Board backgrounds (PRD FR-BRD-03, design document §4.3, ADR-0018).
//
// Every preset is original and generated locally: solid colours, CSS gradients
// and small inline SVG patterns. No photos, no external image services, no
// third-party artwork. The identifiers are stored per board and validated on
// the server (tc-core `BOARD_BACKGROUNDS`) and by a database check constraint;
// a test keeps the three lists identical.
//
// `tone` says whether the background is light or dark, which decides how much
// it is dimmed in the dark theme (see `.board-surface` in index.css).

import type { CSSProperties } from "react";

export type BackgroundCategory = "solid" | "gradient" | "abstract" | "classic";
export type BackgroundTone = "light" | "dark";

export interface BackgroundPreset {
  id: string;
  category: BackgroundCategory;
  tone: BackgroundTone;
  /** A value for the CSS `background` shorthand. */
  css: string;
  /** A representative solid colour (header dot, fallbacks). */
  swatch: string;
}

export const BACKGROUND_CATEGORIES: readonly BackgroundCategory[] = ["solid", "gradient", "abstract", "classic"];

/** The background new boards get and "Reset to default" chooses. */
export const DEFAULT_BACKGROUND = "nordic-blue";

const svg = (body: string, w: number, h: number, extra = "") =>
  `url("data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' width='${w}' height='${h}' viewBox='0 0 ${w} ${h}'${extra}>${body}</svg>`,
  )}")`;

const solid = (id: string, color: string, tone: BackgroundTone = "dark"): BackgroundPreset => ({
  id,
  category: "solid",
  tone,
  css: color,
  swatch: color,
});

const gradient = (id: string, stops: string, swatch: string, tone: BackgroundTone = "dark"): BackgroundPreset => ({
  id,
  category: "gradient",
  tone,
  css: `linear-gradient(${stops})`,
  swatch,
});

const classic = (id: string, color: string): BackgroundPreset => ({
  id,
  category: "classic",
  tone: "dark",
  css: `linear-gradient(135deg, ${color}, color-mix(in oklab, ${color} 62%, white))`,
  swatch: color,
});

export const BACKGROUNDS: readonly BackgroundPreset[] = [
  // A. Professional solid colours.
  solid("midnight-navy", "#1d2740"),
  solid("graphite", "#34373d"),
  solid("slate-blue", "#475a7a"),
  solid("ocean-teal", "#1d6a73"),
  solid("forest-green", "#2d5a44"),
  solid("deep-burgundy", "#672535"),
  solid("warm-sand", "#d8c6a5", "light"),
  solid("soft-ivory", "#efe9dc", "light"),

  // B. Modern gradients.
  gradient("ocean-horizon", "165deg, #0f3b5a 0%, #1f7489 55%, #6fbcbb 100%", "#1f7489"),
  gradient("nordic-blue", "140deg, #24426f 0%, #4f75ad 55%, #9bb6d8 100%", "#4f75ad"),
  gradient("emerald-depth", "150deg, #0b3a2c 0%, #1d684f 55%, #5aa386 100%", "#1d684f"),
  gradient("sunset-glow", "140deg, #5c2236 0%, #b04a3c 55%, #e29a5f 100%", "#b04a3c"),
  gradient("royal-indigo", "145deg, #1c1a55 0%, #39369a 55%, #7469d1 100%", "#39369a"),
  gradient("arctic-mist", "165deg, #e3ecf2 0%, #c6d7e4 55%, #a8c0d4 100%", "#c6d7e4", "light"),
  gradient("violet-dusk", "150deg, #2a1c46 0%, #573874 55%, #a8749a 100%", "#573874"),
  gradient("copper-horizon", "140deg, #35261f 0%, #85553a 55%, #cf9c6c 100%", "#85553a"),

  // C. Minimal abstract backgrounds.
  {
    id: "quiet-geometry",
    category: "abstract",
    tone: "dark",
    swatch: "#2a3853",
    css: `${svg(
      "<g fill='none' stroke='#fff' stroke-opacity='.075'><path d='M0 60 60 0l60 60-60 60z'/><path d='M60 0v120M0 60h120' stroke-opacity='.04'/></g>",
      120,
      120,
    )} 0 0/120px 120px, linear-gradient(160deg, #2c3b58, #1c2538)`,
  },
  {
    id: "soft-mesh",
    category: "abstract",
    tone: "dark",
    swatch: "#2a3350",
    css:
      "radial-gradient(at 15% 20%, #4f72b8 0, transparent 50%), radial-gradient(at 85% 15%, #7d63b8 0, transparent 46%), " +
      "radial-gradient(at 75% 85%, #2f8a8c 0, transparent 52%), radial-gradient(at 10% 90%, #a96a80 0, transparent 42%), #262e48",
  },
  {
    id: "contour-waves",
    category: "abstract",
    tone: "dark",
    swatch: "#18486a",
    css: `${svg(
      "<path d='M0 14C25 2 75 26 100 14' fill='none' stroke='#fff' stroke-opacity='.09' stroke-width='1.2'/>",
      100,
      24,
    )} 0 0/100px 24px, linear-gradient(170deg, #1b4f72, #12354f)`,
  },
  {
    id: "dot-grid",
    category: "abstract",
    tone: "dark",
    swatch: "#283040",
    css: "radial-gradient(rgb(255 255 255 / 0.15) 1.1px, transparent 1.6px) 0 0/22px 22px, linear-gradient(180deg, #2b3242, #212734)",
  },
  {
    id: "blueprint",
    category: "abstract",
    tone: "dark",
    swatch: "#1e3a5a",
    css:
      "linear-gradient(rgb(255 255 255 / 0.08) 1px, transparent 1px) 0 0/96px 96px, " +
      "linear-gradient(90deg, rgb(255 255 255 / 0.08) 1px, transparent 1px) 0 0/96px 96px, " +
      "linear-gradient(rgb(255 255 255 / 0.035) 1px, transparent 1px) 0 0/24px 24px, " +
      "linear-gradient(90deg, rgb(255 255 255 / 0.035) 1px, transparent 1px) 0 0/24px 24px, #1e3a5a",
  },
  {
    id: "flowing-lines",
    category: "abstract",
    tone: "dark",
    swatch: "#2f3460",
    css: `${svg(
      "<g fill='none' stroke='#fff' stroke-width='1.2'>" +
        "<path stroke-opacity='.10' d='M-20 220C80 140 160 300 260 200S420 120 500 170'/>" +
        "<path stroke-opacity='.08' d='M-20 245C80 165 160 325 260 225S420 145 500 195'/>" +
        "<path stroke-opacity='.06' d='M-20 270C80 190 160 350 260 250S420 170 500 220'/>" +
        "<path stroke-opacity='.07' d='M-20 70C100 20 180 140 280 80S430 30 500 60'/></g>",
      480,
      320,
      " preserveAspectRatio='xMidYMid slice'",
    )} center/cover no-repeat, linear-gradient(135deg, #382d59, #22355c)`,
  },
  {
    id: "layered-shapes",
    category: "abstract",
    tone: "light",
    swatch: "#e6e1d8",
    css: `${svg(
      "<circle cx='60' cy='40' r='190' fill='#c7d2e5' fill-opacity='.55'/>" +
        "<circle cx='560' cy='380' r='230' fill='#d8c8b1' fill-opacity='.5'/>" +
        "<circle cx='430' cy='30' r='120' fill='#cddbcc' fill-opacity='.55'/>",
      600,
      400,
      " preserveAspectRatio='xMidYMid slice'",
    )} center/cover no-repeat, #e8e3da`,
  },
  {
    id: "linen",
    category: "abstract",
    tone: "light",
    swatch: "#e9e4d9",
    css:
      "repeating-linear-gradient(45deg, rgb(0 0 0 / 0.03) 0 1px, transparent 1px 6px), " +
      "repeating-linear-gradient(-45deg, rgb(0 0 0 / 0.03) 0 1px, transparent 1px 6px), #e9e4d9",
  },

  // The Phase 1B palette, kept so boards that already use it look the same.
  classic("indigo", "#4453c7"),
  classic("moss", "#2e8b6e"),
  classic("amber", "#b7740a"),
  classic("plum", "#8a4fbf"),
  classic("teal", "#1f7a99"),
  classic("rose", "#c2416b"),
  classic("slate", "#566173"),
  classic("sky", "#2f7fd1"),
];

const BY_ID = new Map(BACKGROUNDS.map((b) => [b.id, b]));

/** The preset for an id; unknown or missing ids fall back to the default. */
export function backgroundOf(id: string | undefined | null): BackgroundPreset {
  return (id && BY_ID.get(id)) || BY_ID.get(DEFAULT_BACKGROUND)!;
}

export function isBackground(id: string): boolean {
  return BY_ID.has(id);
}

/**
 * Props for an element that shows a board background: the `board-surface`
 * class paints it and dims it in the dark theme according to its tone.
 */
export function surfaceProps(id: string | undefined | null) {
  const preset = backgroundOf(id);
  return {
    "data-tone": preset.tone,
    "data-background": preset.id,
    style: { "--board-bg": preset.css } as CSSProperties,
  };
}
