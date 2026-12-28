// Text for the v0.3.0 screens. Every string has a key under "v3." in
// locales/en/extra.json (scripts/sync-v3-strings.mjs keeps them in step with
// the English given here, which is also the fallback).
import "@/lib/i18n-extra";
import { useTranslation } from "react-i18next";

export type TT = (key: string, text: string, opts?: Record<string, unknown>) => string;

export function useText() {
  const { t, i18n } = useTranslation();
  // `one` (given first) is the text for a count of one.
  const tt: TT = (key, text, { one, ...opts } = {}) => t(`v3.${key}`, { defaultValue: text, ...(one ? { defaultValue_one: one } : {}), ...opts }) as string;
  return { t, tt, i18n };
}

/** Minutes as "1 h 30 min". */
export function duration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return h ? (m ? `${h} h ${m} min` : `${h} h`) : `${m} min`;
}
