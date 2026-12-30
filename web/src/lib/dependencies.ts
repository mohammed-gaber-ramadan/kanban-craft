// Dates of cards that wait for each other (the Dependencies extension).
import { dayOf, shiftDays, startDay } from "./calendar";
import { daysApart, daySpan, type Dated } from "./timeline";

type Blocker = Pick<Dated, "due_at"> & { due_complete?: boolean };

/** Whether a card is meant to be finished ("due") or begun ("start") before the card it waits for is done. */
export function dateConflict(waiting: Dated, blocker: Blocker): "start" | "due" | null {
  if (!blocker.due_at || blocker.due_complete) return null;
  const done = Date.parse(blocker.due_at);
  if (waiting.due_at && Date.parse(waiting.due_at) < done) return "due";
  if (!waiting.start_at) return null;
  // A start without a time is a whole day: beginning on the day the other one ends is fine.
  const early = waiting.start_has_time ? Date.parse(waiting.start_at) < done : startDay(waiting.start_at) < dayOf(blocker.due_at);
  return early ? "start" : null;
}

/** The dates a card has, all moved by some days. */
export const shifted = (card: Dated, days: number): Dated => ({
  start_at: card.start_at ? shiftDays(card.start_at, days) : null,
  start_has_time: !!card.start_at && !!card.start_has_time,
  due_at: card.due_at ? shiftDays(card.due_at, days) : null,
});

/** How many days later a card has to be to come after the one it waits for; 0 when it does. */
export function daysToFit(waiting: Dated, blocker: Blocker): number {
  if (!dateConflict(waiting, blocker)) return 0;
  const first = Math.max(0, daysApart(daySpan(waiting)!.from, dayOf(blocker.due_at!)));
  // One day more when the times on that day still don't fit.
  return dateConflict(shifted(waiting, first), blocker) ? first + 1 : first;
}

export interface Planned extends Dated {
  id: string;
  title: string;
  due_complete?: boolean;
}

/**
 * The cards that have to move because `moved` now ends later: those that wait
 * for it, those that wait for them, and so on. Finished cards and cards that
 * still fit stay where they are. Keyed by card, with their new dates.
 */
export function followers(cards: Planned[], edges: { card_id: string; blocker_id: string }[], moved: Planned): Map<string, Dated> {
  const now = new Map(cards.map((c) => [c.id, c]));
  const before = now.get(moved.id)?.due_at;
  const out = new Map<string, Dated>();
  if (!moved.due_at || moved.due_complete || (before && Date.parse(before) >= Date.parse(moved.due_at))) return out;
  now.set(moved.id, moved);
  const queue = [moved.id];
  // Cards can't wait for each other in a circle; the limit is only for safety.
  for (let steps = 0; queue.length && steps < 5_000; steps++) {
    const blocker = now.get(queue.shift()!)!;
    for (const e of edges) {
      const card = e.blocker_id === blocker.id && e.card_id !== moved.id ? now.get(e.card_id) : undefined;
      const days = card && !card.due_complete ? daysToFit(card, blocker) : 0;
      if (!card || !days) continue;
      const dates = shifted(card, days);
      now.set(card.id, { ...card, ...dates });
      out.set(card.id, dates);
      queue.push(card.id);
    }
  }
  return out;
}
