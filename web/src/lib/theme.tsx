import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export type ThemePreference = "system" | "light" | "dark";
type Resolved = "light" | "dark";
/** The five application themes (colour tokens in index.css). */
export const APP_THEMES = ["classic", "ocean", "forest", "slate", "aurora"] as const;
export type AppTheme = (typeof APP_THEMES)[number];

interface ThemeContextValue {
  preference: ThemePreference;
  resolved: Resolved;
  setPreference: (p: ThemePreference) => void;
  appTheme: AppTheme;
  setAppTheme: (t: AppTheme) => void;
}

const STORAGE_KEY = "tc-theme";
const APP_THEME_KEY = "tc-app-theme";
const ThemeContext = createContext<ThemeContextValue | null>(null);

function readPreference(): ThemePreference {
  const v = typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_KEY) : null;
  return v === "light" || v === "dark" ? v : "system";
}

function readAppTheme(): AppTheme {
  const v = typeof localStorage !== "undefined" ? localStorage.getItem(APP_THEME_KEY) : null;
  return (APP_THEMES as readonly string[]).includes(v ?? "") ? (v as AppTheme) : "classic";
}

function systemDark() {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches === true;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setPref] = useState<ThemePreference>(readPreference);
  const [appTheme, setTheme] = useState<AppTheme>(readAppTheme);
  const [system, setSystem] = useState<Resolved>(systemDark() ? "dark" : "light");

  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mq) return;
    const onChange = () => setSystem(mq.matches ? "dark" : "light");
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const resolved: Resolved = preference === "system" ? system : preference;

  useEffect(() => {
    document.documentElement.classList.toggle("dark", resolved === "dark");
  }, [resolved]);

  useEffect(() => {
    if (appTheme === "classic") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = appTheme;
  }, [appTheme]);

  // Another tab changed a display preference: follow it.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) setPref(readPreference());
      if (e.key === APP_THEME_KEY) setTheme(readAppTheme());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const setPreference = useCallback((p: ThemePreference) => {
    if (p === "system") localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, p);
    setPref(p);
  }, []);

  const setAppTheme = useCallback((t: AppTheme) => {
    if (t === "classic") localStorage.removeItem(APP_THEME_KEY);
    else localStorage.setItem(APP_THEME_KEY, t);
    setTheme(t);
  }, []);

  const value = useMemo(
    () => ({ preference, resolved, setPreference, appTheme, setAppTheme }),
    [preference, resolved, setPreference, appTheme, setAppTheme],
  );
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used inside ThemeProvider");
  return ctx;
}
