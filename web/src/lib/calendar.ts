// Day arithmetic for the date and time picker. Days are "YYYY-MM-DD" in the
// person's own time zone; only `localInstant` turns one into an exact moment.
import { fromLocalParts, localParts, wall } from "./dates";

const two = (n: number) => String(n).padStart(2, "0");

/** The day a Date's own fields say; for a stored moment, `dayOf`. */
export const dayKey = (d: Date) => `${String(d.getFullYear()).padStart(4, "0")}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

/** The day a moment falls on by the person's clock (now, when none is given). */
export const dayOf = (at: string | number | Date = Date.now()) => dayKey(wall(at));

/**
 * The day a card starts. A start without a time is stored as midnight where it
 * was chosen (ADR-0028) and stands for that day everywhere, so for people in
 * another time zone it is read back as the day it was, not the evening before.
 */
export function startDay(at: string, hasTime?: boolean | null): string {
  const d = wall(at);
  return hasTime || (d.getHours() === 0 && d.getMinutes() === 0) ? dayKey(d) : new Date(Date.parse(at) + 13 * 3_600_000).toISOString().slice(0, 10);
}

function parts(day: string): [number, number, number] {
  const [y, m, d] = day.split("-").map(Number);
  return [y!, m! - 1, d!];
}

/** Noon, so that a change of the clocks never moves it to another day. */
export function dayDate(day: string): Date {
  const [y, m, d] = parts(day);
  return new Date(y, m, d, 12);
}

export function addDays(day: string, n: number): string {
  const [y, m, d] = parts(day);
  return dayKey(new Date(y, m, d + n, 12));
}

/** The same day of another month, or that month's last day. */
export function addMonths(day: string, n: number): string {
  const [y, m, d] = parts(day);
  const last = new Date(y, m + n + 1, 0, 12).getDate();
  return dayKey(new Date(y, m + n, Math.min(d, last), 12));
}

/** Six weeks of days around the month of `day`, starting on Monday or Sunday. */
export function monthDays(day: string, sunday = false): string[] {
  const [y, m] = parts(day);
  const weekday = new Date(y, m, 1, 12).getDay();
  const lead = sunday ? weekday : (weekday + 6) % 7;
  return Array.from({ length: 42 }, (_, i) => dayKey(new Date(y, m, 1 - lead + i, 12)));
}

/**
 * The exact moment of a local day and time, or null when there is none: a date
 * that doesn't exist, or a time skipped when the clocks go forward. JavaScript
 * would move such a time silently; people must choose another one instead.
 */
export function localInstant(date: string, time: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}/.test(time)) return null;
  const iso = fromLocalParts(date, time);
  const back = localParts(iso);
  return iso && back.date === date && back.time === time.slice(0, 5) ? iso : null;
}

/** Moves a moment by whole local days, keeping its time of day when the clocks change. */
export function shiftDays(iso: string, days: number): string {
  const { date, time } = localParts(iso);
  const seconds = ((Date.parse(iso) % 60_000) + 60_000) % 60_000;
  return new Date(Date.parse(fromLocalParts(addDays(date, days), time)!) + seconds).toISOString();
}

/** Whole local days from one moment's day to another's. */
export const daysBetween = (from: string, to: string) => Math.round((dayDate(dayOf(to)).getTime() - dayDate(dayOf(from)).getTime()) / 86_400_000);

/** The time a due date gets where only a day is chosen: the end of a working day. */
export const WORKDAY_END = "17:00";

// ------------------------------------------------------ typed days and times

/** Days the picker accepts: real dates from 1970 on. */
export const VALID_DAY = /^(19[7-9]\d|[2-9]\d{3})-\d{2}-\d{2}$/;

function realDay(y: number, m: number, d: number): string | null {
  const day = `${y}-${two(m)}-${two(d)}`;
  return VALID_DAY.test(day) && dayKey(dayDate(day)) === day ? day : null;
}

/** "Jun 15, 2030": the month as a word, so day and month can't be mixed up. */
export const showDay = (day: string, locale: string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(dayDate(day));

export const monthNames = (locale: string, month: "long" | "short" = "long") =>
  Array.from({ length: 12 }, (_, m) => new Intl.DateTimeFormat(locale, { month }).format(new Date(2027, m, 1, 12)));

/** Whether a language writes the day before the month in numbers. */
export function dayFirst(locale: string): boolean {
  const parts = new Intl.DateTimeFormat(locale, { dateStyle: "short" }).formatToParts(dayDate("2027-06-15")).map((p) => p.type);
  return parts.indexOf("day") < parts.indexOf("month");
}

/**
 * A day as people type it: 2030-06-15, "15 Jun 2030", "June 15" (this year), or
 * numbers in the order their language writes them. Null when it can't be read.
 */
export function parseDay(text: string, locale: string, today = dayOf()): string | null {
  const [a, b, c, more] = (text.match(/\d+/g) ?? []).map(Number);
  if (a === undefined || more !== undefined) return null;
  const year = (n: number | undefined) => (n === undefined ? Number(today.slice(0, 4)) : n < 100 ? 2000 + n : n);
  const words = text.toLowerCase().match(/\p{L}{3,}/gu);
  if (words) {
    const names = [...monthNames(locale), ...monthNames("en")].map((n) => n.toLowerCase());
    const at = names.findIndex((n) => words.some((w) => n.startsWith(w)));
    if (at < 0 || c !== undefined) return null;
    const month = (at % 12) + 1;
    return a > 31 ? (b === undefined ? null : realDay(a, month, b)) : realDay(year(b), month, a);
  }
  if (b === undefined || !/^\s*\d+(\s*[-/. ]\s*\d+){1,2}\s*\.?\s*$/.test(text)) return null;
  if (a > 999) return c === undefined ? null : realDay(a, b, c);
  return dayFirst(locale) ? realDay(year(c), b, a) : realDay(year(c), a, b);
}

/** Whether people of this language write "4:45 PM" rather than "16:45". */
export const uses12h = (locale: string) => !!new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions().hour12;

export const clock = (hour: number, minute: number) => `${two(hour)}:${two(minute)}`;

/** A time as people type it: "16:45", "4:45 pm", "1645", "4pm", "9". `HH:MM` or null. */
export function parseTime(text: string): string | null {
  const m = /^(\d{1,2})(?:\s*[:.h]\s*(\d{2})|(\d{2}))?\s*(?:([ap])\.?\s?m?\.?)?$/i.exec(text.trim());
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2] ?? m[3] ?? 0);
  if (m[4]) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (m[4].toLowerCase() === "p" ? 12 : 0);
  }
  return hour > 23 || minute > 59 ? null : clock(hour, minute);
}
