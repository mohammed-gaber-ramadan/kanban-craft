// What waits for what on the Timeline (v0.6.0, Dependencies extension): thin
// lines from the end of a card to the start of the one that waits for it, and
// the same facts in words, which also cover the cards that have no bar here.
// Nothing is moved because of a line, and the Kanban board never shows any.
import "@/lib/i18n-extra";
import { useId, useLayoutEffect, useMemo, useState, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDownIcon, CircleAlertIcon } from "lucide-react";
import type { BoardDetail } from "@/lib/api";
import { v3, type BoardDependencies } from "@/lib/api-v3";
import { dateConflict } from "@/lib/dependencies";
import { cn } from "@/lib/utils";
import { keys } from "@/app/queries";
import { useText } from "@/features/v3/text";

/** One end of a line, wherever the card is. */
export interface End {
  id: string;
  title: string;
  start_at?: string | null;
  start_has_time?: boolean | null;
  due_at?: string | null;
  due_complete?: boolean;
  /** Set for a card of another board: "Board / List". */
  place?: string;
}

export interface Edge {
  waiting: End;
  blocker: End;
  conflict: "start" | "due" | null;
}

/** Where a card's bar is, in pixels from the start of the shown dates. */
export type Bar = { left: number; right: number } | null;

/** The lines as facts. An end that a filter hides has no name here, so that line is only counted. */
export function readEdges(data: BoardDependencies, board: Pick<BoardDetail, "id" | "cards">): { edges: Edge[]; hidden: number } {
  const ends = new Map<string, End>();
  for (const c of data.elsewhere) ends.set(c.id, { ...c, place: c.board_id === board.id ? c.list_title : `${c.board_title} / ${c.list_title}` });
  for (const c of board.cards) ends.set(c.id, c);
  const edges: Edge[] = [];
  let hidden = 0;
  for (const e of data.edges) {
    const waiting = ends.get(e.card_id);
    const blocker = ends.get(e.blocker_id);
    if (waiting && blocker) edges.push({ waiting, blocker, conflict: waiting.due_complete ? null : dateConflict(waiting, blocker) });
    else hidden++;
  }
  return { edges, hidden };
}

export function useDependencies(workspaceId: string, board: BoardDetail, on: boolean) {
  const query = useQuery({
    // Under the board, so it is read again whenever the board is.
    queryKey: [...keys.board(workspaceId, board.id), "dependencies"],
    queryFn: () => v3.dependencies(workspaceId, board.id),
    enabled: on,
    staleTime: 5_000,
  });
  return useMemo(() => (on && query.data ? readEdges(query.data, board) : { edges: [], hidden: 0 }), [on, query.data, board]);
}

/** From the end of one bar to the start of another, around the bars when dates overlap. */
export function route(x1: number, y1: number, x2: number, y2: number): string {
  const gap = 9;
  if (x2 - x1 >= gap * 2) return `M${x1} ${y1}H${x2 - gap}V${y2}H${x2 - 1}`;
  // Back between the two rows, then in from the left like every other line.
  const between = y1 + (y2 > y1 ? 18 : -18);
  return `M${x1} ${y1}H${x1 + gap}V${between}H${x2 - gap}V${y2}H${x2 - 1}`;
}

interface LinesProps {
  edges: Edge[];
  barOf: (id: string) => Bar;
  /** The scrolled area; its rows are marked `data-row="<card id>"`. */
  area: RefObject<HTMLDivElement | null>;
  width: number;
  /** Lines of this card stand out. */
  active: string | null;
  /** Changes when rows are added, moved or regrouped. */
  layout: unknown;
}

export function DependencyLines({ edges, barOf, area, width, active, layout }: LinesProps) {
  const marker = useId();
  const [rows, setRows] = useState<{ at: Map<string, number>; height: number }>({ at: new Map(), height: 0 });
  useLayoutEffect(() => {
    const box = area.current;
    if (!box) return;
    const at = new Map<string, number>();
    const top = box.getBoundingClientRect().top;
    // Grouped by member a card can have several rows; its first one has the lines.
    for (const el of box.querySelectorAll<HTMLElement>("[data-row]")) {
      const id = el.dataset.row!;
      if (at.has(id)) continue;
      const r = el.getBoundingClientRect();
      at.set(id, Math.round(r.top - top + r.height / 2));
    }
    setRows({ at, height: box.scrollHeight });
  }, [area, layout, edges]);

  const clamp = (x: number) => Math.max(0, Math.min(width, x));
  const lines = edges.flatMap((e) => {
    const from = barOf(e.blocker.id);
    const to = barOf(e.waiting.id);
    const y1 = rows.at.get(e.blocker.id);
    const y2 = rows.at.get(e.waiting.id);
    if (!from || !to || y1 === undefined || y2 === undefined) return [];
    // Both off the same side: there would be nothing but a line along the edge.
    if ((from.right <= 0 && to.left <= 0) || (from.right >= width && to.left >= width)) return [];
    return [{ e, d: route(clamp(from.right), y1, clamp(to.left), y2), on: active === e.blocker.id || active === e.waiting.id }];
  });
  // The lines that matter most are drawn last, over the others.
  lines.sort((a, b) => Number(a.on) - Number(b.on) || Number(!!a.e.conflict) - Number(!!b.e.conflict));
  const rtl = document.documentElement.dir === "rtl";
  return (
    <svg
      className="pointer-events-none absolute top-0 z-0 overflow-hidden"
      style={{ insetInlineStart: 192, transform: rtl ? "scaleX(-1)" : undefined }}
      width={width}
      height={rows.height}
      aria-hidden="true"
      data-testid="timeline-lines"
    >
      <defs>
        {(["plain", "conflict"] as const).map((k) => (
          <marker key={k} id={`${marker}-${k}`} viewBox="0 0 6 6" refX="5" refY="3" markerWidth="6" markerHeight="6" markerUnits="userSpaceOnUse" orient="auto">
            <path d="M0 0L6 3L0 6Z" className={k === "conflict" ? "fill-destructive" : "fill-muted-foreground"} />
          </marker>
        ))}
      </defs>
      {lines.map(({ e, d, on }) => (
        <path
          key={`${e.blocker.id}>${e.waiting.id}`}
          d={d}
          fill="none"
          strokeLinejoin="round"
          strokeWidth={on ? 2.25 : 1.25}
          strokeDasharray={e.blocker.due_complete ? "3 3" : undefined}
          className={cn("transition-opacity motion-reduce:transition-none", e.conflict ? "stroke-destructive" : "stroke-muted-foreground", active ? (on ? "opacity-100" : "opacity-15") : e.blocker.due_complete ? "opacity-50" : "opacity-80")}
          markerEnd={`url(#${marker}-${e.conflict ? "conflict" : "plain"})`}
          data-testid="timeline-line"
          data-conflict={e.conflict ?? undefined}
          data-active={on || undefined}
        />
      ))}
    </svg>
  );
}

interface ListProps {
  edges: Edge[];
  hidden: number;
  barOf: (id: string) => Bar;
  width: number;
  picked: string | null;
  onPick: (id: string | null) => void;
}

/** The same in words. Choosing a card points out its lines. */
export function DependencyList({ edges, hidden, barOf, width, picked, onPick }: ListProps) {
  const { tt } = useText();
  const [open, setOpen] = useState(false);
  const id = useId();
  const conflicts = edges.filter((e) => e.conflict).length;
  const sorted = [...edges].sort((a, b) => Number(!!b.conflict) - Number(!!a.conflict) || a.waiting.title.localeCompare(b.waiting.title));

  const note = (e: End): string | null => {
    if (e.place) return e.place;
    const bar = barOf(e.id);
    if (!bar) return tt("deps.noDates", "no dates");
    return bar.right <= 0 || bar.left >= width ? tt("deps.outside", "outside these dates") : null;
  };
  const name = (e: End) => (
    <>
      <span className={cn("font-medium wrap-anywhere", e.due_complete && "line-through")} dir="auto">
        {e.title}
      </span>
      {note(e) && <span className="text-xs text-muted-foreground"> ({note(e)})</span>}
      {e.due_complete && <span className="sr-only"> ({tt("rel.complete", "Complete")})</span>}
    </>
  );

  if (!edges.length)
    return (
      <p className="w-fit rounded-md bg-card/95 px-2 py-1 text-xs text-muted-foreground shadow-sm" data-testid="timeline-no-deps">
        {hidden ? tt("deps.allHidden", "The filters hide the cards that wait for each other.") : tt("deps.none", "No card here waits for another one. Link cards with Add → Link card on a card.")}
      </p>
    );
  return (
    <section className="shrink-0 rounded-xl border bg-background text-sm shadow-sm" aria-label={tt("deps.title", "Dependencies")} data-testid="timeline-deps">
      <button
        type="button"
        className="flex min-h-10 w-full items-center gap-2 rounded-xl px-3 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        data-testid="timeline-deps-toggle"
      >
        <span className="font-medium">{tt("deps.count", "Dependencies ({{n}})", { n: edges.length })}</span>
        {conflicts > 0 && (
          <span className="inline-flex items-center gap-1 text-xs font-medium text-destructive">
            <CircleAlertIcon className="size-3.5" aria-hidden="true" />
            {tt("deps.conflicts", "{{n}} with dates that don’t fit", { n: conflicts })}
          </span>
        )}
        <ChevronDownIcon className={cn("ms-auto size-4 transition-transform motion-reduce:transition-none", open && "rotate-180")} aria-hidden="true" />
      </button>
      {open && (
        <div id={id} className="max-h-48 overflow-y-auto border-t px-1.5 py-1">
          <ul>
            {sorted.map((e) => (
              <li key={`${e.blocker.id}>${e.waiting.id}`}>
                <button
                  type="button"
                  aria-pressed={picked === e.waiting.id}
                  className="w-full rounded-md px-2 py-1.5 text-start outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-primary/10 pointer-coarse:min-h-11"
                  onClick={() => onPick(picked === e.waiting.id ? null : e.waiting.id)}
                  data-testid="timeline-dep"
                >
                  {name(e.waiting)} <span className="text-muted-foreground">{tt("deps.waitsFor", "waits for")}</span> {name(e.blocker)}
                  {e.conflict && (
                    <span className="block text-xs text-red-800 dark:text-red-200">
                      {e.conflict === "due" ? tt("deps.conflictDue", "It is due before the card it waits for.") : tt("deps.conflictStart", "It starts before the card it waits for is due.")}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
          {hidden > 0 && <p className="px-2 py-1 text-xs text-muted-foreground">{tt("deps.hidden", "{{n}} more hidden by the filters.", { n: hidden })}</p>}
        </div>
      )}
    </section>
  );
}
