// Board summary computed live from the board everyone sees (it refreshes with
// every change, from anyone): totals, cards per list, completion, due dates,
// workload per person, unassigned cards, checklist progress and priorities.
// Every bar is also written out as text, and most lead to the matching filter.
import "@/lib/i18n-extra";
import { useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { BoardDetail } from "@/lib/api";
import { dueCategory, type BoardViewState } from "@/lib/filters";
import { PRIORITY_KEY, PRIORITY_LEVELS, PriorityIcon, priorityOf } from "@/lib/priority";
import { cn } from "@/lib/utils";

interface Props {
  board: BoardDetail;
  me: string | null;
  onFilter: (next: Partial<BoardViewState>) => void;
  onClose: () => void;
}

interface Row {
  key: string;
  label: ReactNode;
  value: number;
  tone?: string;
  filter?: Partial<BoardViewState>;
}

function Bars({ title, rows, total, onFilter, testId }: { title: string; rows: Row[]; total: number; onFilter: (f: Partial<BoardViewState>) => void; testId: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <section className="grid gap-2" data-testid={testId}>
      <h3 className="text-sm font-semibold">{title}</h3>
      <ul className="grid gap-1.5">
        {rows.map((r) => {
          const pct = total ? Math.round((r.value / total) * 100) : 0;
          const body = (
            <>
              <span className="flex min-w-0 items-center gap-1.5 truncate text-sm">{r.label}</span>
              <span className="relative h-2.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                <span className={cn("absolute inset-y-0 start-0 rounded-full", r.tone ?? "bg-primary")} style={{ width: `${(r.value / max) * 100}%` }} />
              </span>
              <span className="text-end text-sm tabular-nums">
                {r.value}
                <span className="ms-1 text-xs text-muted-foreground">{pct}%</span>
              </span>
            </>
          );
          return (
            <li key={r.key}>
              {r.filter ? (
                <button
                  type="button"
                  onClick={() => onFilter(r.filter!)}
                  className="grid w-full grid-cols-[minmax(0,9rem)_1fr_4.5rem] items-center gap-3 rounded-md px-1 py-0.5 text-start outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                  data-testid="insight-row"
                >
                  {body}
                </button>
              ) : (
                <div className="grid grid-cols-[minmax(0,9rem)_1fr_4.5rem] items-center gap-3 px-1 py-0.5">{body}</div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default function InsightsSheet({ board, me, onFilter, onClose }: Props) {
  const { t } = useTranslation();
  const rtl = document.documentElement.dir === "rtl";
  const stats = useMemo(() => {
    const now = new Date();
    const cards = board.cards;
    const lists = [...board.lists].sort((a, b) => (a.position < b.position ? -1 : 1));
    const done = cards.filter((c) => c.due_complete).length;
    const due = { overdue: 0, today: 0, week: 0, upcoming: 0, none: 0 };
    for (const c of cards) {
      const cat = dueCategory(c.due_at, c.due_complete, now);
      if (cat !== "past") due[cat] += 1;
    }
    const perPerson = new Map<string, number>();
    let unassigned = 0;
    for (const c of cards) {
      if (!c.assignees?.length) unassigned += 1;
      for (const a of c.assignees ?? []) perPerson.set(a, (perPerson.get(a) ?? 0) + 1);
    }
    const items = cards.reduce((n, c) => n + (c.checklist_total ?? 0), 0);
    const itemsDone = cards.reduce((n, c) => n + (c.checklist_done ?? 0), 0);
    const priorities = new Map<number, number>();
    for (const c of cards) priorities.set(priorityOf(c.priority), (priorities.get(priorityOf(c.priority)) ?? 0) + 1);
    return { cards, lists, done, due, perPerson, unassigned, items, itemsDone, priorities };
  }, [board]);

  const total = stats.cards.length;
  const filterAnd = (f: Partial<BoardViewState>) => {
    onFilter({ ...f, view: "board" });
    onClose();
  };
  const people = board.people ?? [];

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side={rtl ? "left" : "right"}
        className="w-full gap-0 overflow-y-auto data-[side=left]:w-full data-[side=right]:w-full sm:max-w-lg data-[side=left]:sm:max-w-lg data-[side=right]:sm:max-w-lg"
        data-testid="insights-sheet"
      >
        <SheetHeader className="border-b">
          <SheetTitle>{t("insights.title")}</SheetTitle>
          <SheetDescription>{t("insights.intro")}</SheetDescription>
        </SheetHeader>
        {total === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">{t("insights.empty")}</p>
        ) : (
          <div className="grid gap-6 p-4">
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="insight-totals">
              {[
                { k: "total", v: total },
                { k: "outstanding", v: total - stats.done, f: { status: "open" as const } },
                { k: "completed", v: stats.done, f: { status: "done" as const } },
                { k: "overdue", v: stats.due.overdue, f: { due: ["overdue" as const] } },
              ].map((x) => (
                <div key={x.k} className="rounded-lg border p-3" data-testid={`insight-${x.k}`}>
                  <dt className="text-xs text-muted-foreground">{t(`insights.${x.k}`)}</dt>
                  <dd className={cn("text-2xl font-semibold tabular-nums", x.k === "overdue" && x.v > 0 && "text-destructive")}>
                    {x.f ? (
                      <button type="button" className="rounded outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" onClick={() => filterAnd(x.f)}>
                        {x.v}
                      </button>
                    ) : (
                      x.v
                    )}
                  </dd>
                </div>
              ))}
            </dl>
            <Bars
              title={t("insights.perList")}
              total={total}
              onFilter={filterAnd}
              testId="insight-lists"
              rows={stats.lists.map((l) => ({ key: l.id, label: l.title, value: stats.cards.filter((c) => c.list_id === l.id).length }))}
            />
            <Bars
              title={t("insights.dueDates")}
              total={total}
              onFilter={filterAnd}
              testId="insight-due"
              rows={(["overdue", "today", "week", "upcoming", "none"] as const).map((d) => ({
                key: d,
                label: t(`dueFilter.${d}`),
                value: stats.due[d],
                tone: d === "overdue" ? "bg-destructive" : d === "today" ? "bg-amber" : d === "none" ? "bg-muted-foreground/40" : "bg-primary",
                filter: { due: [d] },
              }))}
            />
            <Bars
              title={t("insights.workload")}
              total={total}
              onFilter={filterAnd}
              testId="insight-workload"
              rows={[
                ...people
                  .map((p) => ({
                    key: p.id,
                    label: p.id === me ? `${p.display_name} (${t("filters.you")})` : p.display_name,
                    value: stats.perPerson.get(p.id) ?? 0,
                    filter: { members: [p.id] },
                  }))
                  .filter((r) => r.value > 0)
                  .sort((a, b) => b.value - a.value),
                { key: "unassigned", label: t("toolbar.unassigned"), value: stats.unassigned, tone: "bg-muted-foreground/40", filter: { unassigned: true } },
              ]}
            />
            <Bars
              title={t("insights.priorities")}
              total={total}
              onFilter={filterAnd}
              testId="insight-priorities"
              rows={PRIORITY_LEVELS.map((p) => ({
                key: String(p),
                label: (
                  <>
                    <PriorityIcon priority={p} />
                    {t(`priority.${PRIORITY_KEY[p]}`)}
                  </>
                ),
                value: stats.priorities.get(p) ?? 0,
                tone: p === 4 ? "bg-destructive" : p === 3 ? "bg-orange-500" : p === 2 ? "bg-amber" : p === 1 ? "bg-sky-500" : "bg-muted-foreground/40",
                filter: { priorities: [p] },
              }))}
            />
            <section className="grid gap-2" data-testid="insight-checklists">
              <h3 className="text-sm font-semibold">{t("insights.checklists")}</h3>
              {stats.items === 0 ? (
                <p className="text-sm text-muted-foreground">{t("insights.noChecklists")}</p>
              ) : (
                <>
                  <div
                    className="h-3 overflow-hidden rounded-full bg-muted"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={stats.items}
                    aria-valuenow={stats.itemsDone}
                    aria-label={t("insights.checklists")}
                  >
                    <div className="h-full rounded-full bg-moss" style={{ width: `${(stats.itemsDone / stats.items) * 100}%` }} />
                  </div>
                  <p className="text-sm">{t("insights.checklistProgress", { done: stats.itemsDone, total: stats.items, pct: Math.round((stats.itemsDone / stats.items) * 100) })}</p>
                </>
              )}
            </section>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
