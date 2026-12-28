// Scheduled cards on a horizontal timeline (v0.3.0) with day, week and month
// scales, grouped by list or by member. People who may edit drag a bar to move
// a card's dates, drag its end to change the due date, or use the arrow keys
// on a focused bar (Shift moves only the end). Cards without dates are counted.
// "Show dependencies" draws what waits for what (TimelineDependencies.tsx).
import "@/lib/i18n-extra";
import { useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { ChevronLeftIcon, ChevronRightIcon, WaypointsIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select";
import { api, type BoardDetail, type Card } from "@/lib/api";
import { dayDate, shiftDays, startDay } from "@/lib/calendar";
import { formatLocale, wall } from "@/lib/dates";
import { PriorityIcon, priorityOf } from "@/lib/priority";
import { errorMessage } from "@/app/errors";
import { keys } from "@/app/queries";
import { cn } from "@/lib/utils";
import { useText } from "@/features/v3/text";
import { DependencyLines, DependencyList, useDependencies, type Bar } from "./TimelineDependencies";

type Scale = "day" | "week" | "month";
type Group = "list" | "member";

interface Props {
  workspaceId: string;
  board: BoardDetail;
  canEdit: boolean;
  onOpenCard: (cardId: string) => void;
  onRefresh: () => void;
}

const LINES_KEY = "kc-timeline-dependencies";
const DAY = 86_400_000;
const SCALES: Record<Scale, { width: number; count: number }> = {
  day: { width: 44, count: 28 },
  week: { width: 90, count: 16 },
  month: { width: 120, count: 12 },
};
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes());

/** The span a card covers (start or the day before due, to due or a day after start). */
function span(card: Card): { from: Date; to: Date } | null {
  const s = card.start_at ? (card.start_has_time ? wall(card.start_at) : startOfDay(dayDate(startDay(card.start_at)))) : null;
  const d = card.due_at ? wall(card.due_at) : null;
  if (!s && !d) return null;
  const from = s ?? addDays(d!, -1);
  const to = d ?? addDays(s!, 1);
  return { from, to: to > from ? to : addDays(from, 1) };
}

export default function TimelineView({ workspaceId, board, canEdit, onOpenCard, onRefresh }: Props) {
  const { t, tt, i18n } = useText();
  const groupId = useId();
  const qc = useQueryClient();
  const locale = formatLocale(i18n.language);
  const [scale, setScale] = useState<Scale>("week");
  const [group, setGroup] = useState<Group>("list");
  const [anchor, setAnchor] = useState(() => startOfDay(wall()));
  const [drag, setDrag] = useState<{ id: string; mode: "move" | "end"; x0: number; dx: number } | null>(null);
  const dragRef = useRef(drag);
  dragRef.current = drag;

  // Lines between cards: only with the extension, and only when asked for.
  const canLink = !!board.extensions?.["dependencies"];
  const [lines, setLines] = useState(() => {
    try {
      return localStorage.getItem(LINES_KEY) === "1";
    } catch {
      return false;
    }
  });
  const showLines = canLink && lines;
  const { edges, hidden } = useDependencies(workspaceId, board, showLines);
  const [picked, setPicked] = useState<string | null>(null);
  const [near, setNear] = useState<string | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const toggleLines = () => {
    setLines(!lines);
    setPicked(null);
    try {
      localStorage.setItem(LINES_KEY, lines ? "0" : "1");
    } catch {
      /* not remembered without storage */
    }
  };

  const { width, count } = SCALES[scale];
  const rangeStart = useMemo(() => {
    if (scale === "month") return new Date(anchor.getFullYear(), anchor.getMonth() - 1, 1);
    const monday = addDays(anchor, -((anchor.getDay() + 6) % 7));
    return startOfDay(addDays(monday, scale === "week" ? -14 : -7));
  }, [anchor, scale]);
  const columns = useMemo(
    () =>
      Array.from({ length: count }, (_, i) =>
        scale === "month" ? new Date(rangeStart.getFullYear(), rangeStart.getMonth() + i, 1) : addDays(rangeStart, scale === "week" ? i * 7 : i),
      ),
    [rangeStart, count, scale],
  );
  const pxPerDay = scale === "day" ? width : scale === "week" ? width / 7 : width / 30.44;
  const xOf = (d: Date) => {
    if (scale !== "month") return ((d.getTime() - rangeStart.getTime()) / DAY) * pxPerDay;
    const months = (d.getFullYear() - rangeStart.getFullYear()) * 12 + d.getMonth() - rangeStart.getMonth();
    const dim = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    return (months + (d.getDate() - 1 + d.getHours() / 24) / dim) * width;
  };
  const total = count * width;

  const lists = useMemo(() => [...board.lists].sort((a, b) => (a.position < b.position ? -1 : 1)), [board.lists]);
  const people = useMemo(() => board.people ?? [], [board.people]);
  const groups = useMemo(() => {
    const dated = board.cards.filter((c) => span(c));
    const byStart = (a: Card, b: Card) => span(a)!.from.getTime() - span(b)!.from.getTime();
    if (group === "list")
      return lists.map((l) => ({ key: l.id, title: l.title, cards: dated.filter((c) => c.list_id === l.id).sort(byStart) })).filter((g) => g.cards.length);
    const out = people
      .map((p) => ({ key: p.id, title: p.display_name, cards: dated.filter((c) => c.assignees?.includes(p.id)).sort(byStart) }))
      .filter((g) => g.cards.length);
    const none = dated.filter((c) => !c.assignees?.length).sort(byStart);
    if (none.length) out.push({ key: "none", title: t("toolbar.unassigned"), cards: none });
    return out;
  }, [board.cards, group, lists, people, t]);
  const undated = board.cards.filter((c) => !span(c)).length;

  /** A card's bar in pixels, following a drag. */
  const place = (card: Card): { left: number; w: number } => {
    const s = span(card)!;
    const d = drag?.id === card.id ? drag : null;
    const dx = d ? d.dx * (document.documentElement.dir === "rtl" ? -1 : 1) : 0;
    return { left: xOf(s.from) + (d?.mode === "move" ? dx : 0), w: Math.max(14, xOf(s.to) - xOf(s.from) + (d?.mode === "end" ? dx : 0)) };
  };
  const byId = useMemo(() => new Map(board.cards.map((c) => [c.id, c])), [board.cards]);
  const barOf = (id: string): Bar => {
    const card = byId.get(id);
    if (!card || !span(card)) return null;
    const { left, w } = place(card);
    return { left, right: left + w };
  };
  const pick = (id: string | null) => {
    setPicked(id);
    if (id) area.current?.querySelector(`[data-row="${id}"] [data-testid="timeline-bar"]`)?.scrollIntoView({ block: "nearest", inline: "center" });
  };

  async function reschedule(card: Card, moveDays: number, endDays: number) {
    if (!moveDays && !endDays) return;
    const start = card.start_at ? shiftDays(card.start_at, moveDays) : null;
    const due = card.due_at ? shiftDays(card.due_at, moveDays + endDays) : null;
    if (start && due && Date.parse(start) > Date.parse(due)) return;
    try {
      await api.setDates(workspaceId, board.id, card.id, {
        start_at: start,
        due_at: due,
        due_complete: !!card.due_complete,
        reminder_minutes: card.reminder_minutes ?? null,
      });
      toast.success(tt("timeline.moved", "“{{card}}” rescheduled.", { card: card.title }));
      onRefresh();
      void qc.invalidateQueries({ queryKey: keys.board(workspaceId, board.id) });
    } catch (err) {
      toast.error(errorMessage(t, err));
    }
  }

  const onPointerDown = (e: PointerEvent, card: Card, mode: "move" | "end") => {
    if (!canEdit || e.button !== 0) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDrag({ id: card.id, mode, x0: e.clientX, dx: 0 });
  };
  const onPointerMove = (e: PointerEvent) => {
    const d = dragRef.current;
    if (d) setDrag({ ...d, dx: e.clientX - d.x0 });
  };
  const onPointerUp = (card: Card) => {
    const d = dragRef.current;
    setDrag(null);
    if (!d || d.id !== card.id) return;
    const days = Math.round((document.documentElement.dir === "rtl" ? -d.dx : d.dx) / pxPerDay);
    if (Math.abs(d.dx) < 4) onOpenCard(card.id);
    else void reschedule(card, d.mode === "move" ? days : 0, d.mode === "end" ? days : 0);
  };
  const onKey = (e: KeyboardEvent, card: Card) => {
    if (e.key === "Enter") onOpenCard(card.id);
    if (!canEdit || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    e.preventDefault();
    const step = (e.key === "ArrowRight") !== (document.documentElement.dir === "rtl") ? 1 : -1;
    void reschedule(card, e.shiftKey ? 0 : step, e.shiftKey ? step : 0);
  };

  const label = (c: Date) =>
    scale === "month"
      ? c.toLocaleDateString(locale, { month: "short", year: "2-digit" })
      : scale === "week"
        ? c.toLocaleDateString(locale, { day: "numeric", month: "short" })
        : c.toLocaleDateString(locale, { weekday: "narrow", day: "numeric" });
  const today = xOf(wall());
  const shift = (n: number) =>
    setAnchor((a) => (scale === "month" ? new Date(a.getFullYear(), a.getMonth() + n * 3, 1) : addDays(a, n * (scale === "week" ? 28 : 7))));

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-x-hidden overflow-y-auto p-3 sm:p-6" data-testid="timeline-view">
      <div className="flex flex-wrap items-center gap-2 rounded-xl bg-background/95 p-2 shadow-sm">
        <Button variant="outline" size="icon-sm" onClick={() => shift(-1)} aria-label={tt("timeline.earlier", "Earlier")}>
          <ChevronLeftIcon className="rtl:rotate-180" aria-hidden="true" />
        </Button>
        <Button variant="outline" size="sm" onClick={() => setAnchor(startOfDay(wall()))} data-testid="timeline-today">
          {t("calendar.today")}
        </Button>
        <Button variant="outline" size="icon-sm" onClick={() => shift(1)} aria-label={tt("timeline.later", "Later")}>
          <ChevronRightIcon className="rtl:rotate-180" aria-hidden="true" />
        </Button>
        <div role="group" aria-label={tt("timeline.scale", "Scale")} className="flex rounded-lg bg-muted p-0.5">
          {(["day", "week", "month"] as Scale[]).map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={scale === s}
              onClick={() => setScale(s)}
              className={cn("h-7 rounded-md px-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring", scale === s ? "bg-background font-medium shadow-sm" : "text-muted-foreground")}
              data-testid={`timeline-${s}`}
            >
              {tt(`timeline.${s}`, s === "day" ? "Days" : s === "week" ? "Weeks" : "Months")}
            </button>
          ))}
        </div>
        {canLink && (
          <Button variant="outline" size="sm" className="aria-pressed:border-primary/50 aria-pressed:bg-primary/10 pointer-coarse:h-11" aria-pressed={lines} onClick={toggleLines} data-testid="timeline-show-deps">
            <WaypointsIcon aria-hidden="true" />
            {tt("timeline.showDeps", "Show dependencies")}
          </Button>
        )}
        <div className="ms-auto flex items-center gap-2 text-sm">
          <label htmlFor={groupId}>{tt("timeline.groupBy", "Group by")}</label>
          <SelectField
            id={groupId}
            size="sm"
            className="w-32"
            value={group}
            onValueChange={(v) => setGroup(v as Group)}
            options={[
              { value: "list", label: tt("timeline.byList", "List") },
              { value: "member", label: tt("timeline.byMember", "Member") },
            ]}
            data-testid="timeline-group"
          />
        </div>
      </div>
      <p className="sr-only">{tt("timeline.help", "Each bar runs from a card’s start date to its due date. On a focused bar, the arrow keys move it by a day; with Shift they change only the due date.")}</p>
      <div className="min-h-56 flex-1 overflow-auto rounded-xl border bg-background shadow-sm" data-testid="timeline-grid">
        <div ref={area} className="relative" style={{ width: total + 192, minWidth: "100%" }}>
          <div className="sticky top-0 z-10 flex border-b bg-muted/80 text-xs font-semibold text-muted-foreground backdrop-blur" aria-hidden="true">
            <div className="sticky start-0 w-48 shrink-0 border-e bg-muted px-3 py-2">{group === "list" ? tt("timeline.byList", "List") : tt("timeline.byMember", "Member")}</div>
            {columns.map((c) => (
              <div key={c.getTime()} className="shrink-0 border-e px-1.5 py-2 whitespace-nowrap" style={{ width }}>
                {label(c)}
              </div>
            ))}
          </div>
          {groups.length === 0 && <p className="p-6 text-sm text-muted-foreground">{tt("timeline.empty", "No card has a start or due date yet.")}</p>}
          {groups.map((g) => (
            <section key={g.key} aria-label={g.title} data-testid="timeline-group-row">
              <h3 className="sticky start-0 w-48 border-b bg-lane px-3 py-1.5 text-xs font-semibold" dir="auto">
                {g.title} <span className="font-normal text-muted-foreground">({g.cards.length})</span>
              </h3>
              <ul>
                {g.cards.map((card) => {
                  const s = span(card)!;
                  const d = drag?.id === card.id ? drag : null;
                  const { left, w } = place(card);
                  const inView = left + w > 0 && left < total;
                  const desc = `${card.title}: ${s.from.toLocaleDateString(locale)} – ${s.to.toLocaleDateString(locale)}`;
                  return (
                    <li key={card.id} className="relative flex h-9 items-center border-b" data-row={card.id}>
                      <span className="sticky start-0 z-[2] w-48 shrink-0 truncate border-e bg-background px-3 text-xs" dir="auto" aria-hidden="true">
                        {card.title}
                      </span>
                      <div className="relative h-full" style={{ width: total }}>
                        {inView && (
                          <button
                            type="button"
                            className={cn(
                              "absolute top-1.5 z-[1] flex h-6 items-center gap-1 overflow-hidden rounded-md px-1.5 text-xs font-medium text-primary-foreground shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
                              card.due_complete ? "bg-moss" : "bg-primary",
                              canEdit ? "cursor-grab touch-none" : "cursor-pointer",
                              d && "opacity-80 shadow-lifted",
                              showLines && picked === card.id && "ring-2 ring-ring ring-offset-1",
                            )}
                            style={{ insetInlineStart: Math.max(0, left), width: Math.min(w, total - Math.max(0, left)) }}
                            onPointerDown={(e) => onPointerDown(e, card, "move")}
                            onPointerMove={onPointerMove}
                            onPointerUp={() => onPointerUp(card)}
                            onClick={(e) => {
                              if (!canEdit && e.detail > 0) onOpenCard(card.id);
                            }}
                            onKeyDown={(e) => onKey(e, card)}
                            {...(showLines && {
                              onPointerEnter: () => setNear(card.id),
                              onPointerLeave: () => setNear(null),
                              onFocus: () => setNear(card.id),
                              onBlur: () => setNear(null),
                            })}
                            aria-label={desc}
                            data-testid="timeline-bar"
                            data-card-title={card.title}
                          >
                            {priorityOf(card.priority) > 0 && <PriorityIcon priority={card.priority ?? 0} className="size-3 shrink-0" />}
                            <span className="truncate" dir="auto">
                              {card.title}
                            </span>
                            {canEdit && (
                              <span
                                className="absolute inset-y-0 end-0 w-2 cursor-ew-resize bg-black/15"
                                onPointerDown={(e) => onPointerDown(e, card, "end")}
                                aria-hidden="true"
                                data-testid="timeline-bar-end"
                              />
                            )}
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          {showLines && <DependencyLines edges={edges} barOf={barOf} area={area} width={total} active={near ?? picked} layout={groups} />}
          {today >= 0 && today <= total && (
            <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-destructive/70" style={{ insetInlineStart: 192 + today }} aria-hidden="true" />
          )}
        </div>
      </div>
      {showLines && <DependencyList edges={edges} hidden={hidden} barOf={barOf} width={total} picked={picked} onPick={pick} />}
      {undated > 0 && <p className="w-fit rounded-md bg-card/95 px-2 py-1 text-xs text-muted-foreground shadow-sm">{tt("timeline.undated", "{{n}} card(s) without dates are not shown.", { n: undated })}</p>}
    </div>
  );
}
