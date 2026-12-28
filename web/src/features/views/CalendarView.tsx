// Scheduled cards on a month or week calendar (weeks start on Monday). Cards
// appear on their due day (and their start day when different) and open
// checklist items on the day of their deadline; overdue and completed ones are
// marked with colour, icon and text. People who may edit drag a card to another day to reschedule it (its time of day, start date
// offset and reminder are kept), or drag an unscheduled card onto a day.
import "@/lib/i18n-extra";
import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { useTranslation } from "react-i18next";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import {
  CheckIcon,
  CheckSquareIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  PlayIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, type BoardDetail, type Card, type WorkItem } from "@/lib/api";
import { pro } from "@/lib/api-productivity";
import { clock, dayDate, dayKey, dayOf, daysBetween, shiftDays, startDay } from "@/lib/calendar";
import { dueState, formatLocale, fromLocalParts, localParts, wall } from "@/lib/dates";
import { PriorityIcon, priorityOf } from "@/lib/priority";
import { labelColor } from "@/lib/labels";
import { errorMessage } from "@/app/errors";
import { keys } from "@/app/queries";
import { cn } from "@/lib/utils";

interface Props {
  workspaceId: string;
  board: BoardDetail;
  canEdit: boolean;
  onOpenCard: (cardId: string) => void;
  onRefresh: () => void;
}

type Mode = "month" | "week";
interface Entry {
  card: Card;
  kind: "due" | "start";
}

const addDays = (d: Date, n: number) =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
/** Start of the week holding d (Monday, or Sunday with the Enhanced calendar). */
const weekStartOf = (d: Date, sunday: boolean) => addDays(d, sunday ? -d.getDay() : -((d.getDay() + 6) % 7));

/** The same moment-of-day on another calendar day. */
function onDay(
  iso: string | null | undefined,
  day: string,
  fallbackHour = 17,
): Date {
  return new Date(fromLocalParts(day, iso ? localParts(iso).time : clock(fallbackHour, 0))!);
}

export default function CalendarView({
  workspaceId,
  board,
  canEdit,
  onOpenCard,
  onRefresh,
}: Props) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [mode, setMode] = useState<Mode>(() =>
    window.matchMedia?.("(max-width: 640px)").matches ? "week" : "month",
  );
  const [anchor, setAnchor] = useState(() => wall());
  const [dragOver, setDragOver] = useState<string | null>(null);
  const locale = formatLocale(i18n.language);
  const todayKey = dayOf();
  // Enhanced calendar (extension) settings.
  const enhanced = board.extensions?.["enhanced-calendar"];
  const sunday = enhanced?.week_start === "sunday";
  const weekends = enhanced?.show_weekends !== false;
  const showDone = enhanced?.show_completed !== false;
  const colorBy = (enhanced?.color_by as string | undefined) ?? "none";
  const cols = weekends ? 7 : 5;
  const labelById = useMemo(() => new Map((board.labels ?? []).map((l) => [l.id, l])), [board.labels]);

  const days = useMemo(() => {
    if (mode === "week") {
      const start = weekStartOf(anchor, sunday);
      return Array.from({ length: 7 }, (_, i) => addDays(start, i)).filter((d) => weekends || (d.getDay() !== 0 && d.getDay() !== 6));
    }
    const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
    const last = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0);
    const start = weekStartOf(first, sunday);
    const count =
      Math.ceil(((last.getTime() - start.getTime()) / 86_400_000 + 1) / 7) * 7;
    return Array.from({ length: count }, (_, i) => addDays(start, i)).filter((d) => weekends || (d.getDay() !== 0 && d.getDay() !== 6));
  }, [mode, anchor, sunday, weekends]);

  // Checklist deadlines up to the last day shown (of the cards shown).
  const until = fromLocalParts(dayKey(addDays(days[days.length - 1]!, 1)), "00:00")!;
  const items = useQuery({
    queryKey: ["board-items", workspaceId, board.id, until],
    queryFn: () => pro.boardItems(workspaceId, board.id, until),
    placeholderData: keepPreviousData,
  }).data;
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["board-items", workspaceId, board.id] });
  }, [qc, workspaceId, board.id, board.cards]);
  const itemsByDay = useMemo(() => {
    const cards = new Set(board.cards.map((c) => c.id));
    const map = new Map<string, WorkItem[]>();
    for (const i of items ?? []) {
      if (!i.due_at || !cards.has(i.card_id)) continue;
      const k = dayOf(i.due_at);
      map.set(k, [...(map.get(k) ?? []), i]);
    }
    return map;
  }, [items, board.cards]);

  const { byDay, unscheduled } = useMemo(() => {
    const map = new Map<string, Entry[]>();
    const push = (k: string, e: Entry) =>
      map.set(k, [...(map.get(k) ?? []), e]);
    const none: Card[] = [];
    for (const card of board.cards) {
      if (!showDone && card.due_complete) continue;
      if (!card.due_at && !card.start_at) {
        none.push(card);
        continue;
      }
      const due = card.due_at ? dayOf(card.due_at) : null;
      const start = card.start_at ? startDay(card.start_at, card.start_has_time) : null;
      if (due) push(due, { card, kind: "due" });
      if (start && start !== due) push(start, { card, kind: "start" });
    }
    for (const list of map.values())
      list.sort(
        (a, b) =>
          priorityOf(b.card.priority) - priorityOf(a.card.priority) ||
          a.card.title.localeCompare(b.card.title),
      );
    return { byDay: map, unscheduled: none };
  }, [board.cards, showDone]);

  const title =
    mode === "month"
      ? anchor.toLocaleDateString(locale, { month: "long", year: "numeric" })
      : `${days[0]!.toLocaleDateString(locale, { day: "numeric", month: "short" })} – ${days[days.length - 1]!.toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric" })}`;
  const weekdays = days
    .slice(0, cols)
    .map((d) => d.toLocaleDateString(locale, { weekday: "short" }));

  function shift(step: number) {
    setAnchor((a) =>
      mode === "week"
        ? addDays(a, 7 * step)
        : new Date(a.getFullYear(), a.getMonth() + step, 1),
    );
  }

  async function reschedule(
    cardId: string,
    kind: Entry["kind"] | "none",
    day: string,
  ) {
    const card = board.cards.find((c) => c.id === cardId);
    if (!card) return;
    const old = kind === "start" ? card.start_at : card.due_at;
    const from = old && (kind === "start" ? startDay(old, card.start_has_time) : dayOf(old));
    if (from === day) return;
    let start = card.start_at ? new Date(card.start_at) : null;
    let due = card.due_at ? new Date(card.due_at) : null;
    if (kind === "start" && start) {
      // A start without a time stays the midnight it was, just on another day.
      start = card.start_has_time ? onDay(card.start_at, day, 9) : new Date(fromLocalParts(day, "00:00")!);
    } else {
      const next = onDay(card.due_at, day);
      if (due && start)
        start = new Date(
          shiftDays(
            start.toISOString(),
            daysBetween(due.toISOString(), next.toISOString()),
          ),
        );
      due = next;
    }
    try {
      await api.setDates(workspaceId, board.id, card.id, {
        start_at: start?.toISOString() ?? null,
        due_at: due?.toISOString() ?? null,
        due_complete: !!card.due_complete,
        reminder_minutes: card.reminder_minutes ?? null,
      });
      toast.success(
        t("calendar.rescheduled", {
          card: card.title,
          date: dayDate(day).toLocaleDateString(locale, {
            day: "numeric",
            month: "long",
          }),
        }),
      );
      onRefresh();
      void qc.invalidateQueries({
        queryKey: keys.board(workspaceId, board.id),
      });
    } catch (err) {
      toast.error(errorMessage(t, err));
    }
  }

  // What is being dragged. Not read back from the drag itself: WebKit can leave
  // out data of a type it doesn't know.
  const dragged = useRef<{ id: string; kind: Entry["kind"] | "none" } | null>(null);
  const onDragStart = (
    e: DragEvent,
    card: Card,
    kind: Entry["kind"] | "none",
  ) => {
    e.dataTransfer.setData(
      "application/x-kanban-card",
      JSON.stringify({ id: card.id, kind }),
    );
    e.dataTransfer.effectAllowed = "move";
    dragged.current = { id: card.id, kind };
  };
  const onDrop = (e: DragEvent, day: string) => {
    e.preventDefault();
    setDragOver(null);
    const card = dragged.current;
    dragged.current = null;
    if (card) void reschedule(card.id, card.kind, day);
  };

  // Colour the start edge by priority or first label (Enhanced calendar).
  const PRIORITY_COLORS = ["", "#2a9db8", "#b7740a", "#e8742b", "#b8322a"];
  const stripe = (card: Card) => {
    if (colorBy === "priority" && priorityOf(card.priority) > 0) return { borderInlineStartColor: PRIORITY_COLORS[priorityOf(card.priority)] };
    if (colorBy === "label" && card.labels?.length) {
      const l = labelById.get(card.labels[0]!);
      if (l) return { borderInlineStartColor: labelColor(l.color).bg };
    }
    return undefined;
  };
  const chip = (card: Card, kind: Entry["kind"] | "none") => {
    const state = dueState(card.due_at, card.due_complete);
    const overdue = kind === "due" && state === "overdue";
    const done = !!card.due_complete;
    return (
      <button
        type="button"
        draggable={canEdit}
        onDragStart={(e) => onDragStart(e, card, kind)}
        onDragEnd={() => (dragged.current = null)}
        onClick={() => onOpenCard(card.id)}
        style={stripe(card)}
        className={cn(
          "flex w-full min-w-0 items-center gap-1 rounded border-s-[3px] bg-card px-1.5 py-1 text-start text-xs shadow-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
          overdue
            ? "border-destructive"
            : done
              ? "border-moss"
              : kind === "start"
                ? "border-muted-foreground/40"
                : "border-primary",
          canEdit && "cursor-grab",
        )}
        data-testid="calendar-card"
        data-card-title={card.title}
        data-kind={kind}
        title={card.title}
      >
        {kind === "start" && (
          <PlayIcon
            className="size-3 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
        )}
        {overdue && (
          <CircleAlertIcon
            className="size-3 shrink-0 text-destructive"
            aria-hidden="true"
          />
        )}
        {done && kind !== "start" && (
          <CheckIcon className="size-3 shrink-0 text-moss" aria-hidden="true" />
        )}
        {priorityOf(card.priority) > 0 && (
          <PriorityIcon priority={card.priority ?? 0} className="size-3" />
        )}
        <span
          className={cn(
            "truncate",
            done && kind !== "start" && "text-muted-foreground line-through",
          )}
          dir="auto"
        >
          {card.title}
        </span>
        <span className="sr-only">
          {kind === "start"
            ? t("calendar.starts")
            : overdue
              ? t("due.overdue")
              : done
                ? t("due.complete")
                : t("calendar.due")}
        </span>
      </button>
    );
  };

  const itemChip = (i: WorkItem) => {
    const overdue = Date.parse(i.due_at!) < Date.now();
    return (
      <button
        type="button"
        onClick={() => onOpenCard(i.card_id)}
        className={cn(
          "flex w-full min-w-0 items-center gap-1 rounded border-s-[3px] bg-muted/60 px-1.5 py-1 text-start text-xs outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
          overdue ? "border-destructive" : "border-muted-foreground/40",
        )}
        data-testid="calendar-item"
        title={`${i.text} (${i.card_title})`}
      >
        <CheckSquareIcon className={cn("size-3 shrink-0", overdue ? "text-destructive" : "text-muted-foreground")} aria-hidden="true" />
        <span className="truncate" dir="auto">
          {i.text}
        </span>
        <span className="sr-only">
          {t("v3.calendar.itemOn", { defaultValue: "Checklist item on {{card}}", card: i.card_title })}. {overdue ? t("due.overdue") : t("calendar.due")}
        </span>
      </button>
    );
  };

  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3 sm:p-6"
      data-testid="calendar-view"
    >
      <div className="flex flex-wrap items-center gap-2 rounded-xl bg-background/95 p-2 shadow-sm">
        <Button
          variant="outline"
          size="icon-sm"
          onClick={() => shift(-1)}
          aria-label={
            mode === "month" ? t("calendar.prevMonth") : t("calendar.prevWeek")
          }
          data-testid="calendar-prev"
        >
          <ChevronLeftIcon className="rtl:rotate-180" aria-hidden="true" />
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => setAnchor(wall())}
          data-testid="calendar-today"
        >
          {t("calendar.today")}
        </Button>
        <Button
          variant="outline"
          size="icon-sm"
          onClick={() => shift(1)}
          aria-label={
            mode === "month" ? t("calendar.nextMonth") : t("calendar.nextWeek")
          }
          data-testid="calendar-next"
        >
          <ChevronRightIcon className="rtl:rotate-180" aria-hidden="true" />
        </Button>
        <h2
          className="px-1 text-base font-semibold"
          aria-live="polite"
          data-testid="calendar-title"
        >
          {title}
        </h2>
        <div
          role="group"
          aria-label={t("calendar.period")}
          className="ms-auto flex rounded-lg bg-muted p-0.5"
        >
          {(["month", "week"] as Mode[]).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              onClick={() => setMode(m)}
              className={cn(
                "h-7 rounded-md px-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
                mode === m
                  ? "bg-background font-medium shadow-sm"
                  : "text-muted-foreground",
              )}
              data-testid={`calendar-${m}`}
            >
              {t(`calendar.${m}`)}
            </button>
          ))}
        </div>
      </div>
      <div className="grid min-h-0 gap-3 lg:grid-cols-[1fr_15rem]">
        <div className="overflow-hidden rounded-xl border bg-background shadow-sm">
          <div
            className={cn(
              "hidden border-b bg-muted/60 text-xs font-semibold text-muted-foreground sm:grid",
              cols === 7 ? "grid-cols-[repeat(7,minmax(0,1fr))]" : "grid-cols-[repeat(5,minmax(0,1fr))]",
            )}
            aria-hidden="true"
          >
            {weekdays.map((w) => (
              <div key={w} className="px-2 py-1.5">
                {w}
              </div>
            ))}
          </div>
          <ol
            className={cn(
              "grid grid-cols-1",
              cols === 7 ? "sm:grid-cols-[repeat(7,minmax(0,1fr))]" : "sm:grid-cols-[repeat(5,minmax(0,1fr))]",
            )}
            data-testid="calendar-grid"
          >
            {days.map((d) => {
              const key = dayKey(d);
              // Cards first, then checklist items; a full day of the month offers the rest.
              const entries = [
                ...(byDay.get(key) ?? []).map((e) => ({ id: `${e.card.id}-${e.kind}`, show: () => chip(e.card, e.kind) })),
                ...(itemsByDay.get(key) ?? []).map((i) => ({ id: i.id, show: () => itemChip(i) })),
              ];
              const outside =
                mode === "month" && d.getMonth() !== anchor.getMonth();
              return (
                <li
                  key={key}
                  className={cn(
                    "min-h-24 min-w-0 overflow-hidden border-e border-b p-1.5 sm:min-h-28",
                    outside && "bg-muted/30 text-muted-foreground",
                    dragOver === key &&
                      "bg-primary/10 ring-2 ring-primary ring-inset",
                  )}
                  aria-label={d.toLocaleDateString(locale, {
                    weekday: "long",
                    day: "numeric",
                    month: "long",
                  })}
                  onDragOver={(e) => {
                    if (!canEdit) return;
                    e.preventDefault();
                    setDragOver(key);
                  }}
                  onDragLeave={() => setDragOver((k) => (k === key ? null : k))}
                  onDrop={(e) => canEdit && onDrop(e, key)}
                  data-testid="calendar-day"
                  data-day={key}
                >
                  <span
                    className={cn(
                      "mb-1 inline-grid size-6 place-items-center rounded-full text-xs",
                      key === todayKey &&
                        "bg-primary font-semibold text-primary-foreground",
                    )}
                    aria-current={key === todayKey ? "date" : undefined}
                  >
                    {d.getDate()}
                  </span>
                  <span className="ms-1 text-xs text-muted-foreground sm:hidden">
                    {d.toLocaleDateString(locale, { weekday: "long" })}
                  </span>
                  <ul className="grid min-w-0 grid-cols-1 gap-1">
                    {entries.slice(0, mode === "month" ? 4 : 50).map((e) => (
                      <li key={e.id}>{e.show()}</li>
                    ))}
                    {mode === "month" && entries.length > 4 && (
                      <li>
                        <button
                          type="button"
                          className="text-xs font-medium text-primary underline-offset-2 hover:underline"
                          onClick={() => {
                            setAnchor(d);
                            setMode("week");
                          }}
                        >
                          {t("calendar.more", { count: entries.length - 4 })}
                        </button>
                      </li>
                    )}
                  </ul>
                </li>
              );
            })}
          </ol>
        </div>
        <aside
          className="rounded-xl border bg-background p-3 shadow-sm"
          aria-labelledby="unscheduled-h"
          data-testid="calendar-unscheduled"
        >
          <h3 id="unscheduled-h" className="text-sm font-semibold">
            {t("calendar.unscheduled", { count: unscheduled.length })}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {canEdit ? t("calendar.dragHint") : t("calendar.readOnlyHint")}
          </p>
          {unscheduled.length === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">
              {t("calendar.allScheduled")}
            </p>
          ) : (
            <ul className="mt-3 grid max-h-[60vh] gap-1 overflow-y-auto">
              {unscheduled.map((c) => (
                <li key={c.id}>{chip(c, "none")}</li>
              ))}
            </ul>
          )}
        </aside>
      </div>
    </div>
  );
}
