// Saving dates from the Timeline. New dates show at once and stay in place
// until the board has them too, so a bar never jumps back; several changes are
// saved in the order they were made, and each can be undone.
import "@/lib/i18n-extra";
import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, type Card } from "@/lib/api";
import type { BoardDependencies } from "@/lib/api-v3";
import { addDays, dayDate } from "@/lib/calendar";
import { shortDate } from "@/lib/dates";
import { daysToFit, followers, type Planned } from "@/lib/dependencies";
import { datesFor, daySpan, type Dated, type DragMode, type Span } from "@/lib/timeline";
import { toast } from "@/lib/toast";
import { errorMessage } from "@/app/errors";
import { keys } from "@/app/queries";
import { useText } from "@/features/v3/text";

type Changes = Map<string, Dated>;

/** What the person decides when cards wait for each other. */
export type Question =
  | { kind: "early"; card: string; blocker: string; due: string; start: string }
  | { kind: "later"; card: string; end: string; cards: { id: string; title: string; from: Span; to: Span }[] };
export type Answer = "fit" | "keep" | "cancel";

const pick = (c: Dated): Dated => ({ start_at: c.start_at ?? null, start_has_time: !!c.start_at && !!c.start_has_time, due_at: c.due_at ?? null });
const time = (at?: string | null) => (at ? Date.parse(at) : 0);
const same = (a: Dated, b: Dated) => time(a.start_at) === time(b.start_at) && time(a.due_at) === time(b.due_at);

export const spanText = (s: Span) => (s.from === s.to ? shortDate(dayDate(s.from)) : `${shortDate(dayDate(s.from))} – ${shortDate(dayDate(s.to))}`);

interface Options {
  workspaceId: string;
  boardId: string;
  /** Every card of the board, also the ones a filter hides. */
  cards: Card[];
  /** What waits for what, with the Dependencies extension. */
  data: BoardDependencies | undefined;
  onRefresh: () => void;
}

export function useTimelineDates({ workspaceId, boardId, cards, data, onRefresh }: Options) {
  const { t, tt } = useText();
  const qc = useQueryClient();
  const [shown, setShown] = useState<Changes>(() => new Map());
  const [question, setQuestion] = useState<Question | null>(null);
  const answer = useRef<((a: Answer) => void) | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const latest = useRef({ cards, data, shown });
  latest.current = { cards, data, shown: latest.current.shown };

  const put = useCallback((next: Changes) => {
    latest.current.shown = next;
    setShown(next);
  }, []);
  const drop = useCallback(
    (gone: (id: string, dates: Dated) => boolean) => {
      const left = new Map([...latest.current.shown].filter(([id, d]) => !gone(id, d)));
      if (left.size !== latest.current.shown.size) put(left);
    },
    [put],
  );
  // The board has caught up.
  useEffect(() => {
    const saved = new Map(cards.map((c) => [c.id, c]));
    drop((id, d) => !saved.has(id) || same(saved.get(id)!, d));
  }, [cards, drop]);

  const now = (): Planned[] => latest.current.cards.map((c) => ({ ...c, ...latest.current.shown.get(c.id) }));

  function save(changes: Changes, before: Changes, message: string, undo = true) {
    put(new Map([...latest.current.shown, ...changes]));
    queue.current = queue.current.then(async () => {
      let saved = 0;
      try {
        for (const [id, d] of changes) {
          const card = latest.current.cards.find((c) => c.id === id);
          await api.setDates(workspaceId, boardId, id, {
            start_at: d.start_at ?? null,
            start_has_time: !!d.start_has_time,
            due_at: d.due_at ?? null,
            due_complete: !!card?.due_complete,
            reminder_minutes: card?.reminder_minutes ?? null,
          });
          saved++;
        }
        toast.success(message, undo ? { duration: 8000, action: { label: tt("common.undo", "Undo"), onClick: () => save(before, changes, tt("timeline.undone", "The dates are as they were."), false) } } : undefined);
      } catch (err) {
        // What wasn't saved goes back to where it was.
        const failed = [...changes.keys()].slice(saved);
        drop((id, d) => failed.includes(id) && changes.get(id) === d);
        toast.error(errorMessage(t, err));
      }
      onRefresh();
      void qc.invalidateQueries({ queryKey: keys.board(workspaceId, boardId) });
      // Normally gone as soon as the board is read again; never for long.
      window.setTimeout(() => drop((id, d) => changes.get(id) === d), 5000);
    });
  }

  const ask = (q: Question) =>
    new Promise<Answer>((resolve) => {
      answer.current = resolve;
      setQuestion(q);
    });
  const reply = (a: Answer) => {
    setQuestion(null);
    answer.current?.(a);
    answer.current = null;
  };

  /** Gives a card the days its bar was moved to. */
  async function move(id: string, span: Span, mode: DragMode) {
    const card = now().find((c) => c.id === id);
    if (!card) return;
    const before = pick(card);
    let dates = datesFor(before, span);
    const edges = latest.current.data?.edges ?? [];
    const preview = () => put(new Map(latest.current.shown).set(id, dates));
    const back = () => {
      const old = new Map(latest.current.shown);
      if (old.get(id) === dates) old.set(id, before);
      put(old);
      drop((x, d) => x === id && d === before && same(latest.current.cards.find((c) => c.id === id) ?? {}, before));
    };
    preview();

    if (!card.due_complete && edges.length) {
      // It would now begin (or end) before a card it waits for is done.
      const others = new Map<string, Planned>([...(latest.current.data?.elsewhere ?? []).filter((c) => !c.archived), ...now()].map((c) => [c.id, c]));
      const early = edges
        .filter((e) => e.card_id === id && others.has(e.blocker_id))
        .map((e) => others.get(e.blocker_id)!)
        .map((blocker) => ({ blocker, days: daysToFit(dates, blocker), was: daysToFit(before, blocker) }))
        .filter((x) => x.days > x.was)
        .sort((a, b) => b.days - a.days)[0];
      if (early) {
        const from = addDays(span.from, early.days);
        const fit = { from, to: mode === "start" && from <= span.to ? span.to : addDays(span.to, early.days) };
        const a = await ask({ kind: "early", card: card.title, blocker: early.blocker.title, due: shortDate(early.blocker.due_at!), start: shortDate(dayDate(fit.from)) });
        if (a === "cancel") return back();
        if (a === "fit") {
          dates = datesFor(before, fit);
          preview();
        }
      }
    }
    if (same(before, dates) && !!before.start_has_time === dates.start_has_time) return back();

    const changes: Changes = new Map([[id, dates]]);
    const old: Changes = new Map([[id, before]]);
    const all = now().map((c) => (c.id === id ? { ...c, ...before } : c));
    const behind = followers(all, edges, { ...card, ...dates });
    if (behind.size) {
      const list = [...behind].map(([other, d]) => {
        const c = all.find((x) => x.id === other)!;
        return { id: other, title: c.title, from: daySpan(c)!, to: daySpan(d)!, dates: d, old: pick(c) };
      });
      const a = await ask({ kind: "later", card: card.title, end: shortDate(dates.due_at), cards: list });
      if (a === "cancel") return back();
      if (a === "fit")
        for (const c of list) {
          changes.set(c.id, c.dates);
          old.set(c.id, c.old);
        }
    }
    const about = { card: card.title, dates: spanText(daySpan(dates)!) };
    save(
      changes,
      old,
      changes.size > 1
        ? tt("timeline.savedMany", "“{{card}}” is now {{dates}}. Cards that wait for it and moved too: {{n}}.", { ...about, n: changes.size - 1 })
        : tt("timeline.saved", "“{{card}}” is now {{dates}}.", about),
    );
  }

  return { shown, move, question, reply };
}
