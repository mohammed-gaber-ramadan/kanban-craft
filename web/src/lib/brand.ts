// Workspace branding (v0.3.0) as CSS variables: only the navigation, header
// and workspace marks use them (see index.css).
import type { CSSProperties } from "react";
import type { WorkspaceTheme } from "./api";

/** CSS variables and switches of a workspace's branding (v0.3.0). */
export function brandStyle(theme?: WorkspaceTheme): { style?: CSSProperties; attrs: Record<string, string> } {
  if (!theme?.brand && !theme?.accent) return { attrs: {} };
  const style = {
    "--ws-brand": theme.brand ?? theme.accent,
    "--ws-brand-on": theme.brand_on ?? theme.accent_on,
    "--ws-accent": theme.accent ?? theme.brand,
    "--ws-accent-on": theme.accent_on ?? theme.brand_on,
  } as CSSProperties;
  return { style, attrs: { "data-ws-brand": "" } };
}

