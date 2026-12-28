// What a person can choose for the look of dates and numbers, and their avatar.

/** The same colours as the server's AVATAR_COLORS; how each looks is in index.css. */
export const AVATAR_COLORS = ["blue", "teal", "green", "olive", "amber", "orange", "red", "pink", "purple", "slate"] as const;

/** The same as the server's FORMAT_LOCALES (both checked in formats.test.ts). */
export const FORMAT_LOCALES = (
  "bg-BG ca-ES cs-CZ da-DK de-AT de-CH de-DE el-GR en-AU en-CA en-GB en-IE en-IN en-NZ en-US en-ZA es-AR es-ES es-MX et-EE " +
  "fi-FI fr-BE fr-CA fr-CH fr-FR hr-HR hu-HU id-ID it-IT ja-JP ko-KR lt-LT lv-LV nb-NO nl-BE nl-NL pl-PL pt-BR pt-PT ro-RO " +
  "ru-RU sk-SK sl-SI sv-SE tr-TR uk-UA vi-VN zh-CN zh-TW"
).split(" ");

export interface Choice {
  value: string;
  label: string;
}

/** "English (United Kingdom)", in the language of the app. */
export function localeChoices(language: string): Choice[] {
  const names = new Intl.DisplayNames([language], { type: "language", languageDisplay: "standard" });
  return FORMAT_LOCALES.map((value) => ({ value, label: names.of(value) ?? value })).sort((a, b) => a.label.localeCompare(b.label, language));
}

function offset(zone: string, at: number): string {
  try {
    const part = new Intl.DateTimeFormat("en", { timeZone: zone, timeZoneName: "shortOffset" }).formatToParts(at).find((p) => p.type === "timeZoneName");
    return (part?.value ?? "").replace("GMT", "UTC");
  } catch {
    return "";
  }
}

/** "Africa/Cairo" as "Africa/Cairo (UTC+2)": the difference right now, which can change with the season. */
export function zoneLabel(zone: string, at = Date.now()): string {
  const now = offset(zone, at);
  const name = zone.replaceAll("_", " ");
  return now ? `${name} (${now})` : name;
}

/** Every time zone this browser knows, and the one chosen before if it isn't among them. */
export function zoneChoices(chosen?: string | null): Choice[] {
  const zones = new Set(Intl.supportedValuesOf("timeZone"));
  zones.add("UTC");
  if (chosen) zones.add(chosen);
  const at = Date.now();
  return [...zones].sort().map((value) => ({ value, label: zoneLabel(value, at) }));
}
