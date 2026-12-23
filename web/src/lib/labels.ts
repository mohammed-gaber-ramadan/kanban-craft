// Label colours (original palette): ten hues, each light and full. The ids match
// tc-core `LABEL_COLORS` and migration 5 (a test compares them). Text colours
// are chosen for at least 4.5:1 contrast; every label also carries its colour
// name for screen readers and tooltips, and the optional colour-blind mode adds
// a distinct pattern per hue (index.css).

export interface LabelColor {
  id: string;
  hue: string;
  bg: string;
  fg: string;
}

const C = (id: string, bg: string, fg: string): LabelColor => ({ id, hue: id.replace(/-light$/, ""), bg, fg });

export const LABEL_COLORS: LabelColor[] = [
  C("green-light", "#cdefd9", "#14532d"),
  C("green", "#23774a", "#ffffff"),
  C("yellow-light", "#fbefc2", "#5c4400"),
  C("yellow", "#e2b203", "#2b2100"),
  C("orange-light", "#fcddc3", "#6b3200"),
  C("orange", "#e8742b", "#241000"),
  C("red-light", "#f9d3d0", "#7a1712"),
  C("red", "#b8322a", "#ffffff"),
  C("purple-light", "#e5dbfa", "#3e2370"),
  C("purple", "#7550b8", "#ffffff"),
  C("blue-light", "#d3e3fb", "#12355e"),
  C("blue", "#2b64c4", "#ffffff"),
  C("sky-light", "#cbeff7", "#0b4252"),
  C("sky", "#2a9db8", "#04222b"),
  C("lime-light", "#e2f4c4", "#34500c"),
  C("lime", "#7fb02a", "#1a2706"),
  C("pink-light", "#f8d5ea", "#6e1647"),
  C("pink", "#b83a80", "#ffffff"),
  C("gray-light", "#e3e5ea", "#2b313c"),
  C("gray", "#5f6672", "#ffffff"),
];

const BY_ID = new Map(LABEL_COLORS.map((c) => [c.id, c]));

export function labelColor(id: string): LabelColor {
  return BY_ID.get(id) ?? LABEL_COLORS[LABEL_COLORS.length - 2]!;
}

/** sRGB relative luminance → WCAG contrast ratio of two hex colours. */
export function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const n = parseInt(hex.slice(1), 16);
    const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
}

const CB_KEY = "tc-colorblind-labels";

export function colorblindMode(): boolean {
  try {
    return localStorage.getItem(CB_KEY) === "1";
  } catch {
    return false;
  }
}

export function setColorblindMode(on: boolean) {
  try {
    localStorage.setItem(CB_KEY, on ? "1" : "0");
  } catch {
    /* storage unavailable */
  }
  document.documentElement.classList.toggle("cb-labels", on);
}
