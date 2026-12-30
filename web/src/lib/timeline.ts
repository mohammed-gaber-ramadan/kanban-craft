// The days a card covers on the Timeline, and the dates it gets when its bar is
// moved or stretched. A bar covers whole days, from the first to the last one
// it shows, so what is saved is always what the person sees.
import { addDays, clock, dayDate, dayOf, localInstant, startDay, WORKDAY_END } from "./calendar";
import { fromLocalParts, localParts } from "./dates";

export interface Dated {
  start_at?: string | null;
  start_has_time?: boolean | null;
  due_at?: string | null;
}

/** The first and last day of a bar. */
export interface Span {
  from: string;
  to: string;
}

export type DragMode = "move" | "start" | "end";

/** Null without dates. A card with only one date covers that one day. */
export function daySpan(card: Dated): Span | null {
  const start = card.start_at ? startDay(card.start_at, card.start_has_time) : null;
  const due = card.due_at ? dayOf(card.due_at) : null;
  const from = start ?? due;
  if (!from) return null;
  const to = due ?? from;
  return { from, to: to < from ? from : to };
}

/** Whole days from one day to another. */
export const daysApart = (from: string, to: string) => Math.round((dayDate(to).getTime() - dayDate(from).getTime()) / 86_400_000);

/** A bar after dragging it by some days. Its start never passes its end. */
export function dragged(span: Span, mode: DragMode, days: number): Span {
  if (mode === "move") return { from: addDays(span.from, days), to: addDays(span.to, days) };
  if (mode === "start") {
    const from = addDays(span.from, days);
    return { from: from > span.to ? span.to : from, to: span.to };
  }
  const to = addDays(span.to, days);
  return { from: span.from, to: to < span.from ? span.from : to };
}

export const sameSpan = (a: Span, b: Span) => a.from === b.from && a.to === b.to;

/** The moment a clock reads on a day; a time the clocks skip becomes the nearest later one. */
const at = (day: string, time: string) => localInstant(day, time) ?? fromLocalParts(day, time)!;

/**
 * Both dates of a card whose bar covers `span`. Times that were set stay; a
 * start that is new is the whole day, a due date that is new is the end of the
 * working day. The start always comes before the due date.
 */
export function datesFor(card: Dated, span: Span): { start_at: string; start_has_time: boolean; due_at: string } {
  let due = at(span.to, card.due_at ? localParts(card.due_at).time : WORKDAY_END);
  if (card.start_at && card.start_has_time) {
    const start = at(span.from, localParts(card.start_at).time);
    if (Date.parse(start) < Date.parse(due)) return { start_at: start, start_has_time: true, due_at: due };
  }
  const start = at(span.from, "00:00");
  if (Date.parse(due) <= Date.parse(start)) due = at(span.to, clock(23, 59));
  return { start_at: start, start_has_time: false, due_at: due };
}
