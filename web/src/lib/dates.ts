// Due-date states shown on cards with colour *and* text (PRD AC5.2).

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
export function shortDate(iso: string, locale?: string): string {
  const d = new Date(iso);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(locale, { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) });
}

/** Local `YYYY-MM-DD` and `HH:MM` parts of an ISO instant (for date/time inputs). */
export function localParts(iso: string | null): { date: string; time: string } {
  if (!iso) return { date: "", time: "" };
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return { date: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, time: `${p(d.getHours())}:${p(d.getMinutes())}` };
}

/** Local date and time inputs back to an ISO instant (null when no date). */
export function fromLocalParts(date: string, time: string): string | null {
  if (!date) return null;
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = (time || "12:00").split(":").map(Number);
  const v = new Date(y!, (m ?? 1) - 1, d ?? 1, hh ?? 12, mm ?? 0);
  return Number.isNaN(v.getTime()) ? null : v.toISOString();
}

/** This browser's time zone as the server understands it, e.g. "Africa/Cairo". */
export const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
