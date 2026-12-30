// Repeat rules in words.
import { dayDate, showDay } from "@/lib/calendar";
import { dayOfMonth, weekdayOf, type RepeatRule } from "@/lib/repeat";
import type { TT } from "./text";

/** 1 = Monday … 7 = Sunday; 4 January 2027 is a Monday. */
export const weekdayName = (n: number, locale: string, weekday: "long" | "short" | "narrow" = "long") => new Date(2027, 0, 3 + n, 12).toLocaleDateString(locale, { weekday });

export function nthDay(nth: number, weekday: number, tt: TT, locale: string): string {
  const day = weekdayName(weekday, locale);
  switch (nth) {
    case 1:
      return tt("repeat.first", "the first {{day}}", { day });
    case 2:
      return tt("repeat.second", "the second {{day}}", { day });
    case 3:
      return tt("repeat.third", "the third {{day}}", { day });
    case 4:
      return tt("repeat.fourth", "the fourth {{day}}", { day });
    default:
      return tt("repeat.last", "the last {{day}}", { day });
  }
}

/** "Every 2 weeks on Mon, Wed, until 31 Dec 2027". `from` is the card's day, for rules that don't name one. */
export function ruleText(rule: RepeatRule, from: string, tt: TT, locale: string): string {
  const n = rule.every;
  let text: string;
  if (rule.unit === "day") text = n === 1 ? tt("card.repeatDay", "Every day") : tt("repeat.days", "Every {{n}} days", { n });
  else if (rule.unit === "week") {
    const days = rule.weekdays?.length ? rule.weekdays : [weekdayOf(from)];
    if (n === 1 && days.join() === "1,2,3,4,5") text = tt("repeat.weekdays", "Every weekday (Monday to Friday)");
    else {
      const on = days.map((d) => weekdayName(d, locale, days.length > 1 ? "short" : "long")).join(", ");
      text = n === 1 ? tt("repeat.weekOn", "Every week on {{days}}", { days: on }) : tt("repeat.weeksOn", "Every {{n}} weeks on {{days}}", { n, days: on });
    }
  } else if (rule.unit === "month") {
    const on = rule.nth && rule.weekday ? nthDay(rule.nth, rule.weekday, tt, locale) : tt("repeat.dayN", "day {{n}}", { n: rule.month_day ?? dayOfMonth(from) });
    text = n === 1 ? tt("repeat.monthOn", "Every month on {{day}}", { day: on }) : tt("repeat.monthsOn", "Every {{n}} months on {{day}}", { n, day: on });
  } else {
    const day = dayDate(from).toLocaleDateString(locale, { day: "numeric", month: "long" });
    text = n === 1 ? tt("repeat.yearOn", "Every year on {{day}}", { day }) : tt("repeat.yearsOn", "Every {{n}} years on {{day}}", { n, day });
  }
  if (rule.until) return tt("repeat.withUntil", "{{rule}}, until {{date}}", { rule: text, date: showDay(rule.until, locale) });
  if (rule.count) return tt("repeat.withCount", "{{rule}}, {{count}} cards with this one", { rule: text, count: rule.count, one: "{{rule}}, this is the last card" });
  return text;
}
