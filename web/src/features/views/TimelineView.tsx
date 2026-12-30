// Scheduled cards on a horizontal timeline (v0.3.0) with day, week and month
// scales, grouped by list or by member. People who may edit drag a bar to move
// a card, or either end of it to change its start or due date. Bars go from day
// to day, and exactly the days they show are saved (timelineDates.ts). On a
// focused bar the arrow keys do the same: alone they move it, with Shift its
// end, with Ctrl its start. Lines show how cards are linked (TimelineDependencies.tsx).
import "@/lib/i18n-extra";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { ChevronLeftIcon, ChevronRightIcon, Link2Icon, Maximize2Icon, Minimize2Icon, WaypointsIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select";
import type { BoardDetail, Card } from "@/lib/api";
import { addDays, addMonths, dayDate, dayKey, dayOf } from "@/lib/calendar";
import { formatLocale, wall } from "@/lib/dates";
import { useMedia } from "@/lib/media";
import { PriorityIcon, priorityOf } from "@/lib/priority";
import { daysApart, daySpan, dragged, sameSpan, type DragMode, type Span } from "@/lib/timeline";
import { cn } from "@/lib/utils";
import { useText } from "@/features/v3/text";
import { useFullScreen } from "./fullScreen";
import { DependencyLines, DependencyList, readEdges, useDependencies, type Bar } from "./TimelineDependencies";
import { spanText, useTimelineDates } from "./timelineDates";
import { TimelineQuestion } from "./TimelineQuestion";

type Scale = "day" | "week" | "month";
type Group = "list" | "member";

interface Props {
  workspaceId: string;
  board: BoardDetail;
  /** Every card of the board, also the ones the filters hide. */
  allCards: Card[];
  canEdit: boolean;
  onOpenCard: (cardId: string) => void;
  onRefresh: () => void;
}

const LINES_KEY = "kc-timeline-dependencies";
const SCALES: Record<Scale, { width: number; count: number }> = {
  day: { width: 48, count: 35 },
  week: { width: 112, count: 20 },
  month: { width: 132, count: 14 },
};
/** Narrower bars have their title beside them. */
const TITLE_FITS = 104;

const mirrored = () => document.documentElement.dir === "rtl";
const monthOf = (day: string) => `${day.slice(0, 7)}-01`;

export default function TimelineView({ workspaceId, board, allCards, canEdit, onOpenCard, onRefresh }: Props) {
  const { t, tt, i18n } = useText();
  const groupId = useId();
  const locale = formatLocale(i18n.language);
  const names = useMedia("(min-width: 40rem)") ? 208 : 128;
  const [scale, setScale] = useState<Scale>("week");
  const [group, setGroup] = useState<Group>("list");
  const [anchor, setAnchor] = useState(() => dayOf());

  // Lines between linked cards, until someone turns them off on this device.
  const [lines, setLines] = useState(() => {
    try {
      return localStorage.getItem(LINES_KEY) !== "0";
    } catch {
      return true;
    }
  });
  const data = useDependencies(workspaceId, board.id);
  const { shown, move, question, reply } = useTimelineDates({ workspaceId, boardId: board.id, cards: allCards, data, onRefresh });
  const [drag, setDrag] = useState<{ id: string; mode: DragMode; span: Span } | null>(null);
  const cards = useMemo(
    (): Card[] =>
      board.cards.map((c) => {
        const d = shown.get(c.id);
        return d ? { ...c, ...d, start_has_time: !!d.start_has_time } : c;
      }),
    [board.cards, shown],
  );
  const byId = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards]);
  const { edges, hidden } = useMemo(() => (data ? readEdges(data, { id: board.id, cards }) : { edges: [], hidden: 0 }), [data, board.id, cards]);
  const linked = useMemo(() => new Set(edges.flatMap((e) => [e.from.id, e.to.id])), [edges]);
  const [picked, setPicked] = useState<string | null>(null);
  const [near, setNear] = useState<string | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const toggleLines = () => {
    setLines(!lines);
    setPicked(null);
    try {
      localStorage.setItem(LINES_KEY, lines ? "0" : "1");
    } catch {
      /* not remembered without storage */
    }
  };

  // ---------------------------------------------------------------- days ↔ pixels

  const { width } = SCALES[scale];
  // As many as fit on a wide screen, also when it becomes wider.
  const [room, setRoom] = useState(0);
  useEffect(() => {
    const box = scroller.current!;
    const see = new ResizeObserver(() => setRoom(box.clientWidth));
    see.observe(box);
    return () => see.disconnect();
  }, []);
  const count = Math.max(SCALES[scale].count, Math.ceil((room - names) / width));
  const first = useMemo(() => {
    if (scale === "month") return addMonths(monthOf(anchor), -1);
    return addDays(anchor, -((dayDate(anchor).getDay() + 6) % 7) - (scale === "week" ? 14 : 7));
  }, [anchor, scale]);
  const columns = useMemo(() => Array.from({ length: count }, (_, i) => (scale === "month" ? addMonths(first, i) : addDays(first, scale === "week" ? i * 7 : i))), [first, count, scale]);
  const pxPerDay = scale === "week" ? width / 7 : width;
  const total = count * width;
  /** Where a day begins. */
  const xOf = (day: string) => {
    if (scale !== "month") return daysApart(first, day) * pxPerDay;
    const d = dayDate(day);
    const f = dayDate(first);
    const months = (d.getFullYear() - f.getFullYear()) * 12 + d.getMonth() - f.getMonth();
    return (months + (d.getDate() - 1) / new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()) * width;
  };
  /** The day that begins nearest to a place. */
  const dayNear = (x: number) => {
    if (scale !== "month") return addDays(first, Math.round(x / pxPerDay));
    const month = addMonths(first, Math.floor(x / width));
    const days = daysApart(month, addMonths(month, 1));
    return addDays(month, Math.round((x / width - Math.floor(x / width)) * days));
  };

  const spanOf = (card: Card): Span | null => (drag?.id === card.id ? drag.span : daySpan(card));
  const place = (s: Span) => {
    const left = xOf(s.from);
    return { left, right: Math.max(left + 12, xOf(addDays(s.to, 1))) };
  };
  const barOf = (id: string): Bar => {
    const card = byId.get(id);
    const s = card && spanOf(card);
    return s ? place(s) : null;
  };

  // ---------------------------------------------------------------- rows

  const lists = useMemo(() => [...board.lists].sort((a, b) => (a.position < b.position ? -1 : 1)), [board.lists]);
  const people = useMemo(() => board.people ?? [], [board.people]);
  // Rows are in the order of their start as first seen here, so that a card
  // stays under the pointer when its dates change.
  const order = useRef(new Map<string, string>());
  const groups = useMemo(() => {
    const dated = cards.filter((c) => daySpan(c));
    for (const c of dated) if (!order.current.has(c.id)) order.current.set(c.id, daySpan(c)!.from);
    const at = (c: Card) => order.current.get(c.id)!;
    const byStart = (a: Card, b: Card) => (at(a) === at(b) ? 0 : at(a) < at(b) ? -1 : 1);
    if (group === "list")
      return lists.map((l) => ({ key: l.id, title: l.title, cards: dated.filter((c) => c.list_id === l.id).sort(byStart) })).filter((g) => g.cards.length);
    const out = people
      .map((p) => ({ key: p.id, title: p.display_name, cards: dated.filter((c) => c.assignees?.includes(p.id)).sort(byStart) }))
      .filter((g) => g.cards.length);
    const none = dated.filter((c) => !c.assignees?.length).sort(byStart);
    if (none.length) out.push({ key: "none", title: t("toolbar.unassigned"), cards: none });
    return out;
  }, [cards, group, lists, people, t]);
  const undated = cards.filter((c) => !daySpan(c)).length;

  /** Shows the first dates; on a narrow screen, on from there to the chosen day. */
  const settle = () => {
    const box = scroller.current;
    if (!box) return;
    const room = box.clientWidth - names;
    const x = xOf(anchor);
    const left = x > room * 0.6 ? x - room * 0.2 : 0;
    box.scrollTo({ left: mirrored() ? -left : left });
  };
  const settleNow = useRef(settle);
  settleNow.current = settle;
  useEffect(() => settleNow.current(), [first]);

  const pick = (id: string | null) => {
    setPicked(id);
    if (id) area.current?.querySelector(`[data-row="${id}"] [data-testid="timeline-bar"]`)?.scrollIntoView({ block: "nearest", inline: "center" });
  };

  // ---------------------------------------------------------------- moving

  const held = useRef<{ card: Card; mode: DragMode; x0: number; clientX: number; span: Span; next: Span; moved: boolean; frame: number } | null>(null);
  const skipClick = useRef(false);
  /** Changed with the keyboard, saved after a short pause. */
  const typing = useRef<{ id: string; mode: DragMode; from: Span; span: Span; timer: number } | null>(null);

  /** A place on the screen, counted from the first shown day; follows scrolling. */
  const placeOf = (clientX: number) => {
    const r = area.current!.getBoundingClientRect();
    return (mirrored() ? r.right - clientX : clientX - r.left) - names;
  };

  function follow() {
    const h = held.current;
    if (!h) return;
    const dx = placeOf(h.clientX) - h.x0;
    if (!h.moved && Math.abs(dx) < 4) return;
    h.moved = true;
    const days = h.mode === "end" ? daysApart(addDays(h.span.to, 1), dayNear(xOf(addDays(h.span.to, 1)) + dx)) : daysApart(h.span.from, dayNear(xOf(h.span.from) + dx));
    h.next = dragged(h.span, h.mode, days);
    setDrag((d) => (d?.id === h.card.id && sameSpan(d.span, h.next) ? d : { id: h.card.id, mode: h.mode, span: h.next }));
  }
  const followNow = useRef(follow);
  followNow.current = follow;

  /** Scrolls on while something is held at the edge of the shown dates. */
  function scrollAtEdge() {
    const h = held.current;
    const box = scroller.current;
    if (!h || !box) return;
    const r = box.getBoundingClientRect();
    const [min, max] = mirrored() ? [r.left, r.right - names] : [r.left + names, r.right];
    const by = h.clientX > max - 32 ? 10 : h.clientX < min + 32 ? -10 : 0;
    if (by && h.moved) {
      const was = box.scrollLeft;
      box.scrollLeft += by;
      if (box.scrollLeft !== was) followNow.current();
    }
    h.frame = window.requestAnimationFrame(scrollAtEdge);
  }

  function letGo(save: boolean, pressed = false) {
    const h = held.current;
    if (!h) return;
    held.current = null;
    window.cancelAnimationFrame(h.frame);
    // The click that comes with letting go doesn't open the card.
    skipClick.current = h.moved;
    const clicked = () => window.setTimeout(() => (skipClick.current = false));
    if (pressed) window.addEventListener("pointerup", clicked, { once: true });
    else clicked();
    setDrag(null);
    if (save && h.moved && !sameSpan(h.next, h.span)) void move(h.card.id, h.next, h.mode);
  }
  const letGoNow = useRef(letGo);
  letGoNow.current = letGo;

  function saveTyped() {
    const k = typing.current;
    if (!k) return;
    typing.current = null;
    window.clearTimeout(k.timer);
    setDrag(null);
    if (!sameSpan(k.from, k.span)) void move(k.id, k.span, k.mode);
  }
  const saveTypedNow = useRef(saveTyped);
  saveTypedNow.current = saveTyped;

  useEffect(() => {
    const cancel = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || !held.current) return;
      e.preventDefault();
      // The mouse button is still down.
      letGoNow.current(false, true);
    };
    window.addEventListener("keydown", cancel);
    return () => {
      window.removeEventListener("keydown", cancel);
      letGoNow.current(false);
      saveTypedNow.current();
    };
  }, []);

  const root = useRef<HTMLDivElement>(null);
  const { full, toggle: toggleFull } = useFullScreen(
    root,
    () => !!held.current || !!typing.current,
    () => letGo(false, true),
  );
  const fullLabel = full ? tt("timeline.exitFull", "Exit full screen") : tt("timeline.full", "Full screen");

  const hold = (card: Card, mode: DragMode) => ({
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (!canEdit || e.button !== 0 || held.current) return;
      saveTyped();
      e.currentTarget.setPointerCapture(e.pointerId);
      const span = daySpan(card)!;
      held.current = { card, mode, x0: placeOf(e.clientX), clientX: e.clientX, span, next: span, moved: false, frame: window.requestAnimationFrame(scrollAtEdge) };
    },
    onPointerMove: (e: PointerEvent) => {
      if (!held.current) return;
      held.current.clientX = e.clientX;
      follow();
    },
    onPointerUp: () => letGo(true),
    onPointerCancel: () => letGo(false),
    onLostPointerCapture: () => letGo(false),
  });
  const open = (card: Card) => {
    if (!skipClick.current) onOpenCard(card.id);
  };

  const onKey = (e: KeyboardEvent, card: Card) => {
    const k = typing.current;
    if (e.key === "Escape" && k) {
      e.preventDefault();
      window.clearTimeout(k.timer);
      typing.current = null;
      setDrag(null);
      return;
    }
    if (e.key === "Enter") return saveTyped();
    if (!canEdit || held.current || e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    e.preventDefault();
    if (k && k.id !== card.id) saveTyped();
    const from = typing.current?.from ?? daySpan(card)!;
    const mode: DragMode = e.shiftKey ? "end" : e.ctrlKey || e.metaKey ? "start" : "move";
    const span = dragged(typing.current?.span ?? from, mode, (e.key === "ArrowRight") !== mirrored() ? 1 : -1);
    window.clearTimeout(typing.current?.timer);
    typing.current = { id: card.id, mode, from, span, timer: window.setTimeout(() => saveTypedNow.current(), 700) };
    setDrag({ id: card.id, mode, span });
  };

  // ---------------------------------------------------------------- drawing

  const label = (day: string) =>
    dayDate(day).toLocaleDateString(locale, scale === "month" ? { month: "short", year: "2-digit" } : scale === "week" ? { day: "numeric", month: "short" } : { weekday: "short", day: "numeric" });
  const clock = wall();
  const today = xOf(dayKey(clock)) + (scale === "month" ? 0 : (clock.getHours() / 24) * pxPerDay);
  const shift = (n: number) => setAnchor((a) => (scale === "month" ? addMonths(a, n * 3) : addDays(a, n * (scale === "week" ? 28 : 7))));
  const dayCount = (s: Span) => tt("timeline.days", "{{count}} days", { one: "{{count}} day", count: daysApart(s.from, s.to) + 1 });
  const describe = (card: Card, s: Span) =>
    !card.due_at
      ? tt("timeline.startsOnly", "{{card}}: starts {{date}}, no due date", { card: card.title, date: spanText(s) })
      : !card.start_at
        ? tt("timeline.dueOnly", "{{card}}: due {{date}}, no start date", { card: card.title, date: spanText(s) })
        : `${card.title}: ${spanText(s)}`;

  function bar(card: Card) {
    const s = spanOf(card)!;
    const moving = drag?.id === card.id ? drag : null;
    const { left, right } = place(s);
    // What is held stays there, also beyond the shown dates.
    if (!moving && (right <= 0 || left >= total)) return null;
    const from = Math.max(0, Math.min(total - 12, left));
    const w = Math.max(12, Math.min(total, right) - from);
    const still = moving?.mode === "move" ? place(daySpan(card)!) : { left: from, right: from + w };
    const inside = still.right - still.left >= TITLE_FITS;
    const oneDate = !card.start_at || !card.due_at;
    const icon = priorityOf(card.priority) > 0 && <PriorityIcon priority={card.priority ?? 0} className="size-3 shrink-0" />;
    const handle = (mode: "start" | "end") => (
      <span
        className={cn(
          "absolute inset-y-0 z-[2] flex w-3 cursor-ew-resize touch-none items-center justify-center pointer-coarse:w-6",
          mode === "start" ? (inside ? "-start-1 pointer-coarse:-start-3" : "-start-3 pointer-coarse:-start-6") : inside ? "-end-1 pointer-coarse:-end-3" : "-end-3 pointer-coarse:-end-6",
        )}
        {...hold(card, mode)}
        aria-hidden="true"
        data-testid={`timeline-bar-${mode}`}
      >
        <span
          className={cn(
            "h-3.5 w-1 rounded-full transition-opacity motion-reduce:transition-none",
            inside && !oneDate ? "bg-primary-foreground/70" : "bg-primary/60",
            moving?.mode === mode ? "opacity-100" : "opacity-50 group-hover/bar:opacity-100",
          )}
        />
      </span>
    );
    return (
      <div className="group/bar absolute top-1.5 z-[1] h-7 select-none" style={{ insetInlineStart: from, width: w }}>
        <button
          type="button"
          className={cn(
            "flex size-full items-center gap-1 overflow-hidden rounded-md text-xs font-medium shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
            inside ? "px-2.5" : "justify-center",
            oneDate
              ? cn("border-2 border-dashed bg-background text-foreground", card.due_complete ? "border-moss" : "border-primary")
              : cn("text-primary-foreground", card.due_complete ? "bg-moss" : "bg-primary"),
            canEdit ? "cursor-grab touch-none active:cursor-grabbing" : "cursor-pointer",
            moving && "shadow-lifted ring-2 ring-ring/60",
            lines && picked === card.id && "ring-2 ring-ring ring-offset-1",
          )}
          {...hold(card, "move")}
          onClick={() => open(card)}
          onKeyDown={(e) => onKey(e, card)}
          onPointerEnter={() => setNear(card.id)}
          onPointerLeave={() => setNear(null)}
          onFocus={() => setNear(card.id)}
          onBlur={() => {
            setNear(null);
            if (typing.current?.id === card.id) saveTyped();
          }}
          aria-label={describe(card, s)}
          data-testid="timeline-bar"
          data-card-title={card.title}
          data-from={s.from}
          data-to={s.to}
        >
          {inside && (
            <>
              {icon}
              <span className="truncate" dir="auto">
                {card.title}
              </span>
            </>
          )}
        </button>
        {canEdit && (moving || left >= 0) && handle("start")}
        {canEdit && (moving || right <= total) && handle("end")}
        {!inside && (
          <span
            className={cn("absolute inset-y-0 start-full z-[1] ms-4 flex max-w-52 items-center gap-1 text-xs font-medium", canEdit ? "cursor-grab touch-none" : "cursor-pointer")}
            {...hold(card, "move")}
            onClick={() => open(card)}
            aria-hidden="true"
          >
            {icon}
            <span className="truncate rounded-sm bg-background/85 px-0.5" dir="auto">
              {card.title}
            </span>
          </span>
        )}
        {moving && (
          <span className="pointer-events-none absolute start-0 bottom-full z-20 mb-1 rounded-md bg-foreground px-2 py-1 text-xs font-medium whitespace-nowrap text-background shadow-lifted" data-testid="timeline-drag-label">
            {spanText(s)} · {dayCount(s)}
          </span>
        )}
      </div>
    );
  }

  const nameCell = "sticky start-0 flex shrink-0 items-center border-e";
  return (
    <div
      ref={root}
      className={cn(
        "flex min-h-0 flex-col overflow-x-hidden overflow-y-auto",
        // Under Ask Crafty (z-30, later on the page) and everything that opens. Beside Crafty when it is open.
        full ? "fixed inset-0 z-30 gap-2 overscroll-contain p-2 pe-[calc(0.5rem+var(--beside,0rem))] [background:inherit] sm:p-3 sm:pe-[calc(0.75rem+var(--beside,0rem))]" : "flex-1 gap-3 p-3 sm:p-6",
      )}
      data-testid="timeline-view"
      data-full={full || undefined}
    >
      <div className="flex flex-wrap items-center gap-2 rounded-xl bg-background/95 p-2 shadow-sm">
        {full && (
          <h2 className="max-w-full truncate px-1 font-semibold sm:max-w-72" dir="auto" data-testid="timeline-board">
            {board.title}
          </h2>
        )}
        <Button variant="outline" size="icon-sm" onClick={() => shift(-1)} aria-label={tt("timeline.earlier", "Earlier")}>
          <ChevronLeftIcon className="rtl:rotate-180" aria-hidden="true" />
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setAnchor(dayOf());
            if (anchor === dayOf()) settle();
          }}
          data-testid="timeline-today"
        >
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
              {s === "day" ? tt("timeline.day", "Days") : s === "week" ? tt("timeline.week", "Weeks") : tt("timeline.month", "Months")}
            </button>
          ))}
        </div>
        <Button variant="outline" size="sm" className="aria-pressed:border-primary/50 aria-pressed:bg-primary/10 pointer-coarse:h-11" aria-pressed={lines} onClick={toggleLines} data-testid="timeline-show-deps">
          <WaypointsIcon aria-hidden="true" />
          {tt("timeline.showLinks", "Show links")}
        </Button>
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
          <Button
            variant="outline"
            size="sm"
            className="pointer-coarse:h-11 max-sm:pointer-coarse:w-11"
            onClick={toggleFull}
            aria-label={fullLabel}
            title={fullLabel}
            aria-keyshortcuts={full ? "Escape" : undefined}
            data-testid="timeline-full"
          >
            {full ? <Minimize2Icon aria-hidden="true" /> : <Maximize2Icon aria-hidden="true" />}
            <span className="max-sm:hidden">{fullLabel}</span>
          </Button>
        </div>
      </div>
      <p className="sr-only">
        {tt("timeline.help", "Each bar runs from a card’s start date to its due date. On a focused bar, the arrow keys move it by a day; with Shift they change only the due date, with Ctrl only the start date.")}
      </p>
      <p className="sr-only" role="status">
        {drag && !held.current ? `${spanText(drag.span)}, ${dayCount(drag.span)}` : ""}
      </p>
      <div ref={scroller} className="flex min-h-56 flex-1 flex-col overflow-auto rounded-xl border bg-background shadow-sm" data-testid="timeline-grid">
        <div ref={area} className="relative flex flex-1 shrink-0 flex-col" style={{ width: total + names }}>
          <div className="absolute inset-y-0 flex" style={{ insetInlineStart: names }} aria-hidden="true">
            {columns.map((c) => (
              <span key={c} className={cn("shrink-0 border-e border-border/60", scale === "day" && dayDate(c).getDay() % 6 === 0 && "bg-muted/40")} style={{ width }} />
            ))}
          </div>
          <div className="sticky top-0 z-10 flex border-b bg-muted text-xs font-semibold text-muted-foreground" aria-hidden="true">
            <div className={cn(nameCell, "z-[2] bg-muted px-3 py-2")} style={{ width: names }}>
              {group === "list" ? tt("timeline.byList", "List") : tt("timeline.byMember", "Member")}
            </div>
            {columns.map((c) => (
              <div key={c} className="shrink-0 truncate border-e px-1.5 py-2 whitespace-nowrap" style={{ width }}>
                {label(c)}
              </div>
            ))}
          </div>
          {groups.length === 0 && <p className="sticky start-0 z-[1] w-fit p-6 text-sm text-muted-foreground">{tt("timeline.empty", "No card has a start or due date yet.")}</p>}
          {groups.map((g) => (
            <section key={g.key} aria-label={g.title} data-testid="timeline-group-row">
              <div className="relative flex border-b bg-lane/90">
                <h3 className={cn(nameCell, "z-[4] gap-1 bg-lane px-3 py-1.5 text-xs font-semibold")} style={{ width: names }} dir="auto">
                  <span className="truncate">{g.title}</span> <span className="font-normal text-muted-foreground">({g.cards.length})</span>
                </h3>
              </div>
              <ul>
                {g.cards.map((card) => (
                  <li key={card.id} className="relative flex h-10 border-b" data-row={card.id}>
                    <button
                      type="button"
                      className={cn(nameCell, "group/name z-[4] gap-1.5 bg-background px-3 text-start text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset")}
                      style={{ width: names }}
                      title={card.title}
                      onClick={() => onOpenCard(card.id)}
                      data-testid="timeline-name"
                    >
                      <span className="min-w-0 flex-1 truncate group-hover/name:underline" dir="auto">
                        {card.title}
                      </span>
                      {linked.has(card.id) && <Link2Icon className="size-3.5 shrink-0 text-muted-foreground" aria-label={tt("timeline.isLinked", "linked to other cards")} />}
                    </button>
                    <div className="relative h-full" style={{ width: total }}>
                      {bar(card)}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {/* The column of names goes down to the bottom. */}
          <div className="relative flex flex-1" aria-hidden="true">
            <div className={cn(nameCell, "z-[4] self-stretch bg-background")} style={{ width: names }} />
          </div>
          {lines && <DependencyLines edges={edges} barOf={barOf} area={area} start={names} width={total} active={near ?? picked} layout={groups} />}
          {today >= 0 && today <= total && <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-destructive/70" style={{ insetInlineStart: names + today }} aria-hidden="true" />}
        </div>
      </div>
      {/* On the full screen, Ask Crafty has its place beside these instead of over the cards. */}
      <div className={full ? "flex min-h-12 shrink-0 flex-col justify-end gap-2 pe-15 sm:flex-row sm:items-end sm:justify-start sm:pe-36 sm:[&>section]:min-w-0 sm:[&>section]:flex-1" : "contents"}>
        {lines && data && (
          <DependencyList edges={edges} hidden={hidden} barOf={barOf} width={total} picked={picked} onPick={pick} onOpenCard={onOpenCard} canEdit={canEdit} blocking={!!board.extensions?.["dependencies"]} compact={full} />
        )}
        {undated > 0 && <p className={cn("w-fit rounded-md bg-card/95 px-2 py-1 text-xs text-muted-foreground shadow-sm", full && "sm:mb-2")}>{tt("timeline.undated", "{{n}} card(s) without dates are not shown.", { n: undated })}</p>}
      </div>
      {question && <TimelineQuestion question={question} onAnswer={reply} />}
    </div>
  );
}
