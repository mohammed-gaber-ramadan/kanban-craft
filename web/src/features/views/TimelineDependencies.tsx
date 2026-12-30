// How cards are linked on the Timeline (v0.6.0): thin lines between their bars,
// and the same facts in words, which also cover the cards that have no bar here.
// An arrow goes from the end of a card to the start of the one that waits for
// it (Dependencies extension); other links are plain lines. The Kanban board
// never shows any.
import "@/lib/i18n-extra";
import { useId, useLayoutEffect, useState, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDownIcon, CircleAlertIcon } from "lucide-react";
import type { BoardDetail } from "@/lib/api";
import { v3, type BoardDependencies } from "@/lib/api-v3";
import { dateConflict } from "@/lib/dependencies";
import { cn } from "@/lib/utils";
import { keys } from "@/app/queries";
import { useText, type TT } from "@/features/v3/text";

/** One end of a line, wherever the card is. */
export interface End {
  id: string;
  title: string;
  start_at?: string | null;
  start_has_time?: boolean | null;
  due_at?: string | null;
  due_complete?: boolean;
  board_id?: string;
  /** Set for a card of another board: "Board / List". */
  place?: string;
}

/** `waits`: `to` waits for `from`. Otherwise `from` is related to, a duplicate of, or was an item of `to`. */
export interface Edge {
  kind: "waits" | "related" | "duplicate" | "item";
  from: End;
  to: End;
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
  const add = (kind: Edge["kind"], a: string, b: string) => {
    const from = ends.get(a);
    const to = ends.get(b);
    if (!from || !to) hidden++;
    else edges.push({ kind, from, to, conflict: kind === "waits" && !to.due_complete ? dateConflict(to, from) : null });
  };
  for (const e of data.edges) add("waits", e.blocker_id, e.card_id);
  for (const l of data.links ?? []) add(l.kind, l.card_id, l.other_id);
  return { edges, hidden };
}

export function useDependencies(workspaceId: string, boardId: string, on = true): BoardDependencies | undefined {
  return useQuery({
    // Under the board, so it is read again whenever the board is.
    queryKey: [...keys.board(workspaceId, boardId), "dependencies"],
    queryFn: () => v3.dependencies(workspaceId, boardId),
    enabled: on,
    staleTime: 5_000,
  }).data;
}

export const edgeKey = (e: Edge) => `${e.kind}:${e.from.id}>${e.to.id}`;

/** What a link says between the names of its two cards. */
export function edgeWords(kind: Edge["kind"], tt: TT): string {
  switch (kind) {
    case "waits":
      return tt("deps.waitsFor", "waits for");
    case "related":
      return tt("rel.isRelated", "is related to");
    case "duplicate":
      return tt("rel.isDuplicate", "is a duplicate of");
    case "item":
      return tt("deps.wasItem", "was a checklist item of");
  }
}

const GAP = 9;

/** From the end of one bar to the start of another, around the bars when dates overlap. */
export function route(x1: number, y1: number, x2: number, y2: number): string {
  if (x2 - x1 >= GAP * 2) return `M${x1} ${y1}H${x2 - GAP}V${y2}H${x2 - 1}`;
  // Back between the two rows, then in from the left like every other line.
  const between = y1 + (y2 > y1 ? 20 : -20);
  return `M${x1} ${y1}H${x1 + GAP}V${between}H${x2 - GAP}V${y2}H${x2 - 1}`;
}

/** Between two bars where neither comes first: a bracket on their left when their dates overlap. */
export function plainRoute(a: { left: number; right: number }, y1: number, b: { left: number; right: number }, y2: number): string {
  if (b.left < a.left) return plainRoute(b, y2, a, y1);
  if (b.left - a.right >= GAP * 2) return route(a.right, y1, b.left, y2);
  return `M${a.left} ${y1}H${a.left - GAP * 1.5}V${y2}H${b.left}`;
}

interface LinesProps {
  edges: Edge[];
  barOf: (id: string) => Bar;
  /** The scrolled area; its rows are marked `data-row="<card id>"`. */
  area: RefObject<HTMLDivElement | null>;
  /** Where the dates begin, after the names. */
  start: number;
  width: number;
  /** Lines of this card stand out. */
  active: string | null;
  /** Changes when rows are added, moved or regrouped. */
  layout: unknown;
}

export function DependencyLines({ edges, barOf, area, start, width, active, layout }: LinesProps) {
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
  }, [area, layout, edges.length]);

  const clamp = (x: number) => Math.max(0, Math.min(width, x));
  const lines = edges.flatMap((e) => {
    const from = barOf(e.from.id);
    const to = barOf(e.to.id);
    const y1 = rows.at.get(e.from.id);
    const y2 = rows.at.get(e.to.id);
    if (!from || !to || y1 === undefined || y2 === undefined) return [];
    // Both off the same side: there would be nothing but a line along the edge.
    if ((from.right <= 0 && to.right <= 0) || (from.left >= width && to.left >= width)) return [];
    const shown = (b: { left: number; right: number }) => ({ left: clamp(b.left), right: clamp(b.right) });
    const d = e.kind === "waits" ? route(clamp(from.right), y1, clamp(to.left), y2) : plainRoute(shown(from), y1, shown(to), y2);
    return [{ e, d, on: active === e.from.id || active === e.to.id }];
  });
  // The lines that matter most are drawn last, over the others.
  lines.sort((a, b) => Number(a.on) - Number(b.on) || Number(!!a.e.conflict) - Number(!!b.e.conflict));
  const rtl = document.documentElement.dir === "rtl";
  return (
    <svg
      className="pointer-events-none absolute top-0 z-0 overflow-hidden"
      style={{ insetInlineStart: start, transform: rtl ? "scaleX(-1)" : undefined }}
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
        <marker id={`${marker}-dot`} viewBox="0 0 6 6" refX="3" refY="3" markerWidth="6" markerHeight="6" markerUnits="userSpaceOnUse">
          <circle cx="3" cy="3" r="2.5" className="fill-primary" />
        </marker>
      </defs>
      {lines.map(({ e, d, on }) => {
        const waits = e.kind === "waits";
        const done = waits && e.from.due_complete;
        return (
          <path
            key={edgeKey(e)}
            d={d}
            fill="none"
            strokeLinejoin="round"
            strokeWidth={on ? 2.25 : 1.5}
            strokeDasharray={done ? "3 3" : undefined}
            className={cn(
              "transition-opacity motion-reduce:transition-none",
              e.conflict ? "stroke-destructive" : waits ? "stroke-muted-foreground" : "stroke-primary/70",
              active ? (on ? "opacity-100" : "opacity-15") : done ? "opacity-50" : "opacity-80",
            )}
            markerStart={waits ? undefined : `url(#${marker}-dot)`}
            markerEnd={`url(#${marker}-${!waits ? "dot" : e.conflict ? "conflict" : "plain"})`}
            data-testid="timeline-line"
            data-kind={e.kind}
            data-conflict={e.conflict ?? undefined}
            data-active={on || undefined}
          />
        );
      })}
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
  onOpenCard: (id: string) => void;
  canEdit: boolean;
  /** The Dependencies extension is on. */
  blocking: boolean;
  /** Closed until someone opens it. */
  compact: boolean;
}

/** The same in words. Choosing a link points out its lines. */
export function DependencyList({ edges, hidden, barOf, width, picked, onPick, onOpenCard, canEdit, blocking, compact }: ListProps) {
  const { tt } = useText();
  const drawn = (e: Edge) => !!barOf(e.from.id) && !!barOf(e.to.id);
  // A link without a line is easy to miss, so a short list with any is open.
  const [choice, setChoice] = useState<boolean | null>(null);
  const open = choice ?? (!compact && edges.length <= 8 && edges.some((e) => !drawn(e)));
  const id = useId();
  const conflicts = edges.filter((e) => e.conflict).length;
  const sides = (e: Edge): [End, End] => (e.kind === "waits" ? [e.to, e.from] : [e.from, e.to]);
  const sorted = [...edges].sort((a, b) => Number(!!b.conflict) - Number(!!a.conflict) || sides(a)[0].title.localeCompare(sides(b)[0].title));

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
        {hidden ? tt("deps.allHidden", "The filters hide the cards that are linked to each other.") : tt("deps.none", "No card here is linked to another one. Link cards with Add → Link card on a card.")}
      </p>
    );
  return (
    <section className="shrink-0 rounded-xl border bg-background text-sm shadow-sm" aria-label={tt("deps.title", "Linked cards")} data-testid="timeline-deps">
      <button
        type="button"
        className="flex min-h-10 w-full items-center gap-2 rounded-xl px-3 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setChoice(!open)}
        data-testid="timeline-deps-toggle"
      >
        <span className="font-medium">{tt("deps.count", "Linked cards ({{n}})", { n: edges.length })}</span>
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
            {sorted.map((e) => {
              const [one, other] = sides(e);
              const without = [one, other].find((x) => !x.place && !barOf(x.id));
              return (
                <li key={edgeKey(e)} className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-pressed={picked === one.id}
                    className="min-w-0 rounded-md px-2 py-1.5 text-start outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-primary/10 pointer-coarse:min-h-11"
                    onClick={() => onPick(picked === one.id ? null : one.id)}
                    data-testid="timeline-dep"
                  >
                    {name(one)} <span className="text-muted-foreground">{edgeWords(e.kind, tt)}</span> {name(other)}
                    {e.conflict && (
                      <span className="block text-xs text-red-800 dark:text-red-200">
                        {e.conflict === "due" ? tt("deps.conflictDue", "It is due before the card it waits for.") : tt("deps.conflictStart", "It starts before the card it waits for is due.")}
                      </span>
                    )}
                  </button>
                  {canEdit && without && (
                    <button
                      type="button"
                      className="shrink-0 rounded-md px-2 py-1.5 text-xs font-medium text-primary outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
                      onClick={() => onOpenCard(without.id)}
                      data-testid="timeline-dep-dates"
                    >
                      {tt("deps.addDates", "Add dates")}
                      <span className="sr-only">: {without.title}</span>
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          {hidden > 0 && <p className="px-2 py-1 text-xs text-muted-foreground">{tt("deps.hidden", "{{n}} more hidden by the filters.", { n: hidden })}</p>}
          {blocking && !edges.some((e) => e.kind === "waits") && (
            <p className="px-2 py-1 text-xs text-muted-foreground" data-testid="timeline-deps-hint">
              {tt("deps.orderHint", "These links don’t affect dates. To keep two cards in order, link them with “is blocked by”.")}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
