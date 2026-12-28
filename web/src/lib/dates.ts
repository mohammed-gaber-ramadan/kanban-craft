// Due-date states shown on cards with colour *and* text (PRD AC5.2), and the
// person's own formats. Dates are stored in UTC and shown by the clock of the
// time zone in their profile, or of this device when they chose none.

const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
let locale: string | undefined;
/** Only set when it differs from this device's own. */
let zone: string | undefined;

/** Uses the formats in someone's profile from now on (called where the app is drawn). */
export function setFormats(u?: { format_locale?: string | null; time_zone?: string | null } | null) {
  locale = u?.format_locale || undefined;
  zone = u?.time_zone && u.time_zone !== deviceZone() ? u.time_zone : undefined;
}

/** The person's time zone as the server understands it, e.g. "Africa/Cairo". */
export const userZone = () => zone ?? deviceZone();
export const zoneChosen = () => !!zone;

/** The language dates and numbers are written in; `language` is that of the app. */
export const formatLocale = (language?: string) => locale ?? (language === "en-XA" ? "en" : language);

/** A moment written out by the person's clock. */
export const written = (at: string | number, o: Intl.DateTimeFormatOptions, language?: string) =>
  new Intl.DateTimeFormat(formatLocale(language), { ...o, timeZone: zone }).format(new Date(at));

/** "2030-06-15T17:00:00": what the person's clock says at a moment (Swedish writes dates this way). */
const clockText = (at: Date) => at.toLocaleString("sv", { timeZone: zone }).replace(" ", "T");

/** A Date whose own fields (getDate, getHours…) say what the person's clock says. For layout only: it is another moment. */
export function wall(at: string | number | Date = Date.now()): Date {
  const d = new Date(at);
  return zone ? new Date(clockText(d)) : d;
}

export type DueState = "complete" | "overdue" | "soon" | "later";

/** Due within 24 hours counts as "soon". */
export function dueState(due: string | null | undefined, complete: boolean | undefined, now = Date.now()): DueState | null {
  if (!due) return null;
  if (complete) return "complete";
  const t = Date.parse(due);
  if (Number.isNaN(t)) return null;
  if (t < now) return "overdue";
  if (t - now <= 24 * 3600 * 1000) return "soon";
  return "later";
}

/** "5 Jan" (or with the year when not this year), in the person's locale. */
export function shortDate(iso: string | Date): string {
  const d = typeof iso === "string" ? wall(iso) : iso;
  const sameYear = d.getFullYear() === wall().getFullYear();
  return d.toLocaleDateString(locale, { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) });
}

/** Local `YYYY-MM-DD` and `HH:MM` parts of an ISO instant (for date/time inputs). */
export function localParts(iso: string | null): { date: string; time: string } {
  if (!iso) return { date: "", time: "" };
  const d = wall(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return { date: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, time: `${p(d.getHours())}:${p(d.getMinutes())}` };
}

/** Local date and time inputs back to an ISO instant (null when no date). */
export function fromLocalParts(date: string, time: string): string | null {
  if (!date) return null;
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = (time || "12:00").split(":").map(Number);
  const v = new Date(y!, (m ?? 1) - 1, d ?? 1, hh ?? 12, mm ?? 0);
  if (zone && !Number.isNaN(v.getTime())) {
    // The same clock reading in the chosen zone. Twice, as the first guess can
    // fall on the other side of a change of the clocks.
    const goal = Date.UTC(y!, (m ?? 1) - 1, d ?? 1, hh ?? 12, mm ?? 0);
    let t = goal;
    for (let i = 0; i < 2; i++) t = goal - (Date.parse(`${clockText(new Date(t))}Z`) - t);
    return new Date(t).toISOString();
  }
  return Number.isNaN(v.getTime()) ? null : v.toISOString();
}
