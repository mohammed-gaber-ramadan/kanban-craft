// Internationalisation (ADR-0013). English is the only shipped language; a
// generated pseudo-locale (accented, ~35% longer, right-to-left) exercises
// externalised strings and RTL layout in tests until Arabic arrives.
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import en from "@/locales/en/common.json";

export type AppLanguage = "en" | "pseudo";
const STORAGE_KEY = "tc-lang";

const ACCENTS: Record<string, string> = {
  a: "á", b: "ƀ", c: "ç", d: "đ", e: "é", f: "ƒ", g: "ĝ", h: "ĥ", i: "í", j: "ĵ", k: "ķ", l: "ľ", m: "ɱ",
  n: "ñ", o: "ó", p: "þ", q: "ǫ", r: "ŕ", s: "š", t: "ŧ", u: "ú", v: "ṽ", w: "ŵ", x: "ẋ", y: "ý", z: "ž",
  A: "Á", B: "Ɓ", C: "Ç", D: "Đ", E: "É", F: "Ƒ", G: "Ĝ", H: "Ĥ", I: "Í", J: "Ĵ", K: "Ķ", L: "Ľ", M: "Ṁ",
  N: "Ñ", O: "Ó", P: "Þ", Q: "Ǫ", R: "Ŕ", S: "Š", T: "Ŧ", U: "Ú", V: "Ṽ", W: "Ŵ", X: "Ẋ", Y: "Ý", Z: "Ž",
};

/** Pseudo-localises one string, leaving {{placeholders}} intact. */
export function pseudo(text: string): string {
  const parts = text.split(/(\{\{[^}]+\}\})/g);
  const body = parts
    .map((p) => (p.startsWith("{{") ? p : p.replace(/[a-zA-Z]/g, (ch) => ACCENTS[ch] ?? ch)))
    .join("");
  const padding = "·".repeat(Math.ceil(text.length * 0.35));
  return `⟦${body}${padding}⟧`;
}

type Tree = { [k: string]: string | Tree };
function mapTree(tree: Tree, fn: (s: string) => string): Tree {
  const out: Tree = {};
  for (const [k, v] of Object.entries(tree)) out[k] = typeof v === "string" ? fn(v) : mapTree(v, fn);
  return out;
}

export function initialLanguage(): AppLanguage {
  const fromQuery = new URLSearchParams(window.location.search).get("lang");
  const stored = fromQuery ?? localStorage.getItem(STORAGE_KEY);
  return stored === "pseudo" ? "pseudo" : "en";
}

export function directionOf(lang: AppLanguage): "ltr" | "rtl" {
  return lang === "pseudo" ? "rtl" : "ltr";
}

function applyDocumentLanguage(lang: AppLanguage) {
  document.documentElement.lang = lang === "pseudo" ? "en-XA" : "en";
  document.documentElement.dir = directionOf(lang);
}

export function setLanguage(lang: AppLanguage) {
  if (lang === "en") localStorage.removeItem(STORAGE_KEY);
  else localStorage.setItem(STORAGE_KEY, lang);
  applyDocumentLanguage(lang);
  void i18n.changeLanguage(i18nCode(lang));
}

/** i18next language code: the pseudo-locale uses the reserved "en-XA" tag. */
function i18nCode(lang: AppLanguage): string {
  return lang === "pseudo" ? "en-XA" : "en";
}

const lang = initialLanguage();
applyDocumentLanguage(lang);

void i18n.use(initReactI18next).init({
  resources: {
    en: { common: en },
    "en-XA": { common: mapTree(en as Tree, pseudo) },
  },
  lng: i18nCode(lang),
  fallbackLng: "en",
  defaultNS: "common",
  interpolation: { escapeValue: false },
  // Screens already on display re-render when on-demand strings arrive
  // (addStrings), so no raw key is ever left showing.
  react: { bindI18nStore: "added" },
});

/**
 * Adds strings that only lazily loaded screens need (card details, list menu,
 * team pages…), so they don't weigh on the first board load. Merged into the
 * same namespace, for English and the pseudo-locale.
 */
export function addStrings(tree: Record<string, unknown>) {
  i18n.addResourceBundle("en", "common", tree, true, false);
  i18n.addResourceBundle("en-XA", "common", mapTree(tree as Tree, pseudo), true, false);
}

/** Locale-aware formatting helpers (Intl), ready for Arabic numerals and dates. */
export function formatDate(iso: string, locale = i18n.language === "en-XA" ? "en" : i18n.language): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(iso));
}

export default i18n;

export function formatDateTime(iso: string, locale = i18n.language === "en-XA" ? "en" : i18n.language): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
}
