// Rules of repeating cards: which day comes next. The server makes the new card
// (crates/tc-store/src/repeat.rs); this shows what will happen before it does.
// Both are tested with the same examples (repeat-cases.json).
import { addDays, dayDate, dayKey } from "./calendar";

export type RepeatUnit = "day" | "week" | "month" | "year";

export interface RepeatRule {
  unit: RepeatUnit;
  every: number;
  /** Weeks: 1 = Monday … 7 = Sunday. */
  weekdays?: number[];
  /** Months and years; a shorter month has its last day. */
  month_day?: number;
  /** Months: the first to fourth, or last (-1), `weekday`. */
  nth?: number;
  weekday?: number;
  /** The last day a new card may be for. */
  until?: string;
  /** How many cards there are from this one on, this one included. */
  count?: number;
  timezone?: string | null;
}

/** 1 = Monday … 7 = Sunday. */
export const weekdayOf = (day: string) => dayDate(day).getDay() || 7;
export const dayOfMonth = (day: string) => dayDate(day).getDate();
const lastDay = (day: string) => {
  const d = dayDate(day);
  return new Date(d.getFullYear(), d.getMonth() + 1, 0, 12).getDate();
};
/** Which such weekday of its month a day is: 1 to 5. */
export const nthOf = (day: string) => Math.ceil(dayOfMonth(day) / 7);
export const isLastSuch = (day: string) => dayOfMonth(day) + 7 > lastDay(day);

function monthLater(from: string, months: number, day: number): string {
  const d = dayDate(from);
  const first = new Date(d.getFullYear(), d.getMonth() + months, 1, 12);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0, 12).getDate();
  return dayKey(new Date(first.getFullYear(), first.getMonth(), Math.min(day, last), 12));
}

function nthWeekday(first: string, nth: number, weekday: number): string {
  const lead = (weekday - weekdayOf(first) + 7) % 7;
  return addDays(first, lead + 7 * (nth > 0 ? nth - 1 : Math.floor((lastDay(first) - 1 - lead) / 7)));
}

/** The day after `from` the rule falls on next. */
export function nextDay(rule: RepeatRule, from: string): string {
  const { unit, every } = rule;
  if (unit === "day") return addDays(from, every);
  if (unit === "week") {
    const today = weekdayOf(from);
    const later = rule.weekdays?.find((d) => d > today);
    if (later) return addDays(from, later - today);
    return addDays(from, every * 7 + (rule.weekdays?.length ? rule.weekdays[0]! - today : 0));
  }
  const on = (months: number) =>
    rule.nth && rule.weekday ? nthWeekday(monthLater(from, months, 1), rule.nth, rule.weekday) : monthLater(from, months, rule.month_day ?? dayOfMonth(from));
  const here = on(0);
  return here > from ? here : on(unit === "year" ? every * 12 : every);
}

/** The next days, up to `n`, as far as the rule goes. */
export function nextDays(rule: RepeatRule, from: string, n: number): string[] {
  const out: string[] = [];
  let day = from;
  while (out.length < Math.min(n, (rule.count ?? Infinity) - 1)) {
    day = nextDay(rule, day);
    if (rule.until && day > rule.until) break;
    out.push(day);
  }
  return out;
}

/** The parts that say which days, without where the rule was made. */
export const sameRule = (a: RepeatRule, b: RepeatRule) => {
  const key = (r: RepeatRule) => JSON.stringify([r.unit, r.every, r.weekdays ?? null, r.month_day ?? null, r.nth ?? null, r.weekday ?? null, r.until ?? null, r.count ?? null]);
  return key(a) === key(b);
};
