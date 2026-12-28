// Dates of cards that wait for each other (the Dependencies extension).
import { dayOf, startDay } from "./calendar";

/**
 * Whether a card is meant to be finished ("due") or begun ("start") before the
 * card it waits for is done. Nothing is ever moved because of it; it is only shown.
 */
export function dateConflict(
  waiting: { start_at?: string | null; start_has_time?: boolean | null; due_at?: string | null },
  blocker: { due_at?: string | null; due_complete?: boolean },
): "start" | "due" | null {
  if (!blocker.due_at || blocker.due_complete) return null;
  const done = Date.parse(blocker.due_at);
  if (waiting.due_at && Date.parse(waiting.due_at) < done) return "due";
  if (!waiting.start_at) return null;
  // A start without a time is a whole day: beginning on the day the other one ends is fine.
  const early = waiting.start_has_time ? Date.parse(waiting.start_at) < done : startDay(waiting.start_at) < dayOf(blocker.due_at);
  return early ? "start" : null;
}
