// The board dashboard view (v0.3.0): interactive charts of the cards shown
// (respecting the board's filters): status per list, priorities, deadlines,
// workload, labels, custom fields and checklist completion. Selecting a slice
// or a bar filters the board. With the Dashboard widgets extension: created
// and finished cards per week, card age per list, and estimates against time.
// Every chart also lists its numbers as text.
import "@/lib/i18n-extra";
import { useMemo, type ReactNode } from "react";
import type { BoardDetail, Card, CustomField } from "@/lib/api";
import { formatLocale, wall } from "@/lib/dates";
import { dueCategory, type BoardViewState } from "@/lib/filters";
import { labelColor } from "@/lib/labels";
import { PRIORITY_KEY, PRIORITY_LEVELS, PriorityIcon, priorityOf } from "@/lib/priority";
import { cn } from "@/lib/utils";
import { inFieldOrder, optionColors } from "@/features/v3/fieldFormat";
import { duration, useText } from "@/features/v3/text";

interface Props {
  workspaceId: string;
  board: BoardDetail;
  me: string | null;
  onFilter: (next: Partial<BoardViewState>) => void;
}

interface Slice {
  key: string;
  label: ReactNode;
  value: number;
  color: string;
  filter?: Partial<BoardViewState>;
}

const PALETTE = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)"];
const color = (i: number) => PALETTE[i % PALETTE.length]!;

function Card$({ title, children, testId, wide }: { title: string; children: ReactNode; testId: string; wide?: boolean }) {
  return (
    <section className={cn("grid content-start gap-3 rounded-xl border bg-card p-4 shadow-sm", wide && "lg:col-span-2")} data-testid={testId}>
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}

function Legend({ slices, total, onFilter }: { slices: Slice[]; total: number; onFilter: (f: Partial<BoardViewState>) => void }) {
  return (
    <ul className="grid gap-1 text-sm">
      {slices.map((s) => {
        const body = (
          <>
            <span className="size-2.5 shrink-0 rounded-sm" style={{ background: s.color }} aria-hidden="true" />
            <span className="flex min-w-0 flex-1 items-center gap-1 truncate">{s.label}</span>
            <span className="tabular-nums">{s.value}</span>
            <span className="w-10 text-end text-xs text-muted-foreground tabular-nums">{total ? Math.round((s.value / total) * 100) : 0}%</span>
          </>
        );
        return (
          <li key={s.key}>
            {s.filter && s.value > 0 ? (
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded px-1 text-start outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => onFilter(s.filter!)}
                data-testid="dashboard-slice"
              >
                {body}
              </button>
            ) : (
              <div className="flex items-center gap-2 px-1">{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Donut({ slices, total, center }: { slices: Slice[]; total: number; center: ReactNode }) {
  const r = 42;
  const c = 2 * Math.PI * r;
  let offset = 0;
  return (
    <div className="relative mx-auto size-36" aria-hidden="true">
      <svg viewBox="0 0 100 100" className="size-full -rotate-90">
        <circle cx="50" cy="50" r={r} fill="none" stroke="var(--muted)" strokeWidth="14" />
        {total > 0 &&
          slices
            .filter((s) => s.value > 0)
            .map((s) => {
              const len = (s.value / total) * c;
              const el = <circle key={s.key} cx="50" cy="50" r={r} fill="none" stroke={s.color} strokeWidth="14" strokeDasharray={`${len} ${c - len}`} strokeDashoffset={-offset} />;
              offset += len;
              return el;
            })}
      </svg>
      <div className="absolute inset-0 grid place-items-center text-center text-lg font-semibold">{center}</div>
    </div>
  );
}

function Bars({ slices, onFilter }: { slices: Slice[]; onFilter: (f: Partial<BoardViewState>) => void }) {
  const max = Math.max(1, ...slices.map((s) => s.value));
  return (
    <ul className="grid gap-1.5">
      {slices.map((s) => {
        const body = (
          <>
            <span className="flex min-w-0 items-center gap-1 truncate text-sm">{s.label}</span>
            <span className="relative h-3 overflow-hidden rounded bg-muted" aria-hidden="true">
              <span className="absolute inset-y-0 start-0 rounded" style={{ width: `${(s.value / max) * 100}%`, background: s.color }} />
            </span>
            <span className="text-end text-sm tabular-nums">{s.value}</span>
          </>
        );
        return (
          <li key={s.key}>
            {s.filter && s.value > 0 ? (
              <button
                type="button"
                onClick={() => onFilter(s.filter!)}
                className="grid w-full grid-cols-[minmax(0,8rem)_1fr_3rem] items-center gap-2 rounded px-1 text-start outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                data-testid="dashboard-bar"
              >
                {body}
              </button>
            ) : (
              <div className="grid grid-cols-[minmax(0,8rem)_1fr_3rem] items-center gap-2 px-1">{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function fieldSlices(field: CustomField, cards: Card[], none: string): Slice[] | null {
  if (field.kind === "dropdown")
    return [
      ...field.options.map((o, i) => ({
        key: o.id,
        label: o.label,
        value: cards.filter((c) => c.fields?.[field.id] === o.id).length,
        color: optionColors(o.color).background ?? color(i),
        filter: { fields: [{ id: field.id, op: "is" as const, value: o.id }] },
      })),
      { key: "none", label: none, value: cards.filter((c) => !c.fields?.[field.id]).length, color: "var(--muted-foreground)", filter: { fields: [{ id: field.id, op: "none" as const }] } },
    ];
  if (field.kind === "checkbox") {
    const ticked = cards.filter((c) => c.fields?.[field.id] === true).length;
    return [
      { key: "yes", label: "✓", value: ticked, color: color(1), filter: { fields: [{ id: field.id, op: "is" as const, value: "true" }] } },
      { key: "no", label: none, value: cards.length - ticked, color: "var(--muted-foreground)", filter: { fields: [{ id: field.id, op: "none" as const }] } },
    ];
  }
  return null;
}

export default function DashboardView({ board, me, onFilter }: Props) {
  const { t, tt } = useText();
  const cards = board.cards;
  const total = cards.length;
  const widgets = board.extensions?.["dashboard-widgets"];
  const time = board.extensions?.["time-tracking"];
  const lists = useMemo(() => [...board.lists].sort((a, b) => (a.position < b.position ? -1 : 1)), [board.lists]);
  const filter = (f: Partial<BoardViewState>) => onFilter(f);
  const none = tt("dashboard.none", "No value");

  const status: Slice[] = lists.map((l, i) => ({ key: l.id, label: l.title, value: cards.filter((c) => c.list_id === l.id).length, color: color(i) }));
  const done = cards.filter((c) => c.due_complete).length;
  const priorities: Slice[] = PRIORITY_LEVELS.map((p) => ({
    key: String(p),
    label: (
      <>
        <PriorityIcon priority={p} />
        {t(`priority.${PRIORITY_KEY[p]}`)}
      </>
    ),
    value: cards.filter((c) => priorityOf(c.priority) === p).length,
    color: ["var(--muted-foreground)", "#2a9db8", "#b7740a", "#e8742b", "#b8322a"][p]!,
    filter: { priorities: [p] },
  }));
  const now = new Date();
  const due: Slice[] = (["overdue", "today", "week", "upcoming", "none"] as const).map((d) => ({
    key: d,
    label: t(`dueFilter.${d}`),
    value: cards.filter((c) => dueCategory(c.due_at, c.due_complete, now) === d).length,
    color: d === "overdue" ? "var(--destructive)" : d === "today" ? "var(--amber)" : d === "none" ? "var(--muted-foreground)" : "var(--chart-1)",
    filter: { due: [d] },
  }));
  const people = board.people ?? [];
  const workload: Slice[] = [
    ...people
      .map((p, i) => ({
        key: p.id,
        label: p.id === me ? `${p.display_name} (${t("filters.you")})` : p.display_name,
        value: cards.filter((c) => !c.due_complete && c.assignees?.includes(p.id)).length,
        color: color(i),
        filter: { members: [p.id] },
      }))
      .filter((s) => s.value > 0)
      .sort((a, b) => b.value - a.value),
    { key: "unassigned", label: t("toolbar.unassigned"), value: cards.filter((c) => !c.assignees?.length).length, color: "var(--muted-foreground)", filter: { unassigned: true } },
  ];
  const labels: Slice[] = (board.labels ?? [])
    .map((l) => ({
      key: l.id,
      label: l.name || t(`labels.color.${l.color}`),
      value: cards.filter((c) => c.labels?.includes(l.id)).length,
      color: labelColor(l.color).bg,
      filter: { labels: [l.id] },
    }))
    .filter((s) => s.value > 0);
  const items = cards.reduce((n, c) => n + (c.checklist_total ?? 0), 0);
  const itemsDone = cards.reduce((n, c) => n + (c.checklist_done ?? 0), 0);
  const fields = inFieldOrder(board.fields);

  // Extension widgets.
  const weeks = useMemo(() => {
    const monday = (d: Date) => {
      const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
      x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
      return x.getTime();
    };
    const out = Array.from({ length: 8 }, (_, i) => {
      const start = monday(wall(Date.now() - (7 - i) * 7 * 86_400_000));
      return { start, created: 0, finished: 0 };
    });
    for (const c of cards) {
      const created = c.created_at ? monday(wall(c.created_at)) : null;
      const w = out.find((x) => x.start === created);
      if (w) w.created += 1;
      if (c.due_complete && c.updated_at) {
        const f = out.find((x) => x.start === monday(wall(c.updated_at!)));
        if (f) f.finished += 1;
      }
    }
    return out;
  }, [cards]);
  const maxWeek = Math.max(1, ...weeks.flatMap((w) => [w.created, w.finished]));
  const aging = lists.map((l, i) => {
    const open = cards.filter((c) => c.list_id === l.id && !c.due_complete && c.created_at);
    const avg = open.length ? open.reduce((n, c) => n + (now.getTime() - Date.parse(c.created_at!)) / 86_400_000, 0) / open.length : 0;
    return { key: l.id, label: l.title, value: Math.round(avg), color: color(i) };
  });
  const estimate = cards.reduce((n, c) => n + (c.estimate_minutes ?? 0), 0);
  const spent = cards.reduce((n, c) => n + (c.spent_minutes ?? 0), 0);

  return (
    <div className="min-h-0 flex-1 overflow-auto p-3 sm:p-6" data-testid="dashboard-view">
      {total === 0 ? (
        <p className="rounded-xl bg-background/95 p-6 text-sm text-muted-foreground">{tt("dashboard.empty", "No cards to chart. Add cards or clear the filters.")}</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          <Card$ title={tt("dashboard.status", "Cards per list")} testId="chart-status">
            <Donut slices={status} total={total} center={<span>{total}</span>} />
            <Legend slices={status} total={total} onFilter={filter} />
          </Card$>
          <Card$ title={tt("dashboard.completion", "Completion")} testId="chart-completion">
            <Donut
              slices={[
                { key: "done", label: t("insights.completed"), value: done, color: "var(--moss)", filter: { status: "done" } },
                { key: "open", label: t("insights.outstanding"), value: total - done, color: "var(--muted-foreground)", filter: { status: "open" } },
              ]}
              total={total}
              center={<span>{Math.round((done / total) * 100)}%</span>}
            />
            <Legend
              slices={[
                { key: "done", label: t("insights.completed"), value: done, color: "var(--moss)", filter: { status: "done" } },
                { key: "open", label: t("insights.outstanding"), value: total - done, color: "var(--muted-foreground)", filter: { status: "open" } },
              ]}
              total={total}
              onFilter={filter}
            />
          </Card$>
          <Card$ title={tt("dashboard.deadlines", "Deadlines")} testId="chart-deadlines">
            <Bars slices={due} onFilter={filter} />
          </Card$>
          <Card$ title={tt("dashboard.priorities", "Priorities")} testId="chart-priorities">
            <Bars slices={priorities} onFilter={filter} />
          </Card$>
          <Card$ title={tt("dashboard.workload", "Open cards per person")} testId="chart-workload">
            <Bars slices={workload} onFilter={filter} />
          </Card$>
          <Card$ title={tt("dashboard.labels", "Labels")} testId="chart-labels">
            {labels.length ? <Bars slices={labels} onFilter={filter} /> : <p className="text-sm text-muted-foreground">{tt("dashboard.noLabels", "No labels on these cards.")}</p>}
          </Card$>
          <Card$ title={tt("dashboard.checklists", "Checklist completion")} testId="chart-checklists">
            {items === 0 ? (
              <p className="text-sm text-muted-foreground">{t("insights.noChecklists")}</p>
            ) : (
              <>
                <Donut
                  slices={[
                    { key: "d", label: "", value: itemsDone, color: "var(--moss)" },
                    { key: "o", label: "", value: items - itemsDone, color: "var(--muted)" },
                  ]}
                  total={items}
                  center={<span>{Math.round((itemsDone / items) * 100)}%</span>}
                />
                <p className="text-sm">{t("insights.checklistProgress", { done: itemsDone, total: items, pct: Math.round((itemsDone / items) * 100) })}</p>
              </>
            )}
          </Card$>
          {fields.map((f) => {
            const slices = fieldSlices(f, cards, none);
            if (slices)
              return (
                <Card$ key={f.id} title={f.name} testId="chart-field">
                  <Donut slices={slices} total={total} center={<span className="text-sm">{f.name}</span>} />
                  <Legend slices={slices} total={total} onFilter={filter} />
                </Card$>
              );
            if (f.kind === "number") {
              const values = cards.map((c) => c.fields?.[f.id]).filter((v): v is number => typeof v === "number");
              const sum = values.reduce((a, b) => a + b, 0);
              return (
                <Card$ key={f.id} title={f.name} testId="chart-field">
                  <dl className="grid grid-cols-3 gap-2 text-center">
                    {[
                      [tt("dashboard.sum", "Total"), sum],
                      [tt("dashboard.avg", "Average"), values.length ? Math.round((sum / values.length) * 10) / 10 : 0],
                      [tt("dashboard.filled", "Cards with a value"), values.length],
                    ].map(([k, v]) => (
                      <div key={String(k)} className="rounded-lg bg-muted p-2">
                        <dt className="text-xs text-muted-foreground">{k}</dt>
                        <dd className="text-lg font-semibold tabular-nums">{Number(v).toLocaleString(formatLocale())}</dd>
                      </div>
                    ))}
                  </dl>
                </Card$>
              );
            }
            return null;
          })}
          {widgets && widgets.throughput !== false && (
            <Card$ title={tt("dashboard.throughput", "Created and finished per week")} testId="chart-throughput" wide>
              <div className="flex h-36 items-end gap-2" aria-hidden="true">
                {weeks.map((w) => (
                  <div key={w.start} className="flex h-full flex-1 items-end gap-0.5">
                    <span className="flex-1 rounded-t" style={{ height: `${(w.created / maxWeek) * 100}%`, background: "var(--chart-1)" }} />
                    <span className="flex-1 rounded-t" style={{ height: `${(w.finished / maxWeek) * 100}%`, background: "var(--moss)" }} />
                  </div>
                ))}
              </div>
              <table className="w-full text-xs">
                <caption className="sr-only">{tt("dashboard.throughput", "Created and finished per week")}</caption>
                <thead>
                  <tr className="text-muted-foreground">
                    <th className="text-start font-normal">{tt("dashboard.week", "Week of")}</th>
                    <th className="text-end font-normal">{tt("dashboard.created", "Created")}</th>
                    <th className="text-end font-normal">{tt("dashboard.finished", "Finished")}</th>
                  </tr>
                </thead>
                <tbody>
                  {weeks.slice(-4).map((w) => (
                    <tr key={w.start}>
                      <td>{new Date(w.start).toLocaleDateString(formatLocale(), { day: "numeric", month: "short" })}</td>
                      <td className="text-end tabular-nums">{w.created}</td>
                      <td className="text-end tabular-nums">{w.finished}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card$>
          )}
          {widgets && widgets.aging !== false && (
            <Card$ title={tt("dashboard.aging", "Average age of open cards (days)")} testId="chart-aging">
              <Bars slices={aging} onFilter={filter} />
            </Card$>
          )}
          {widgets && widgets.estimates !== false && time && (
            <Card$ title={tt("dashboard.estimates", "Estimated and spent time")} testId="chart-estimates">
              <Bars
                slices={[
                  { key: "e", label: tt("dashboard.estimated", "Estimated"), value: Math.round(estimate / 60), color: "var(--chart-1)" },
                  { key: "s", label: tt("dashboard.spent", "Spent"), value: Math.round(spent / 60), color: spent > estimate ? "var(--destructive)" : "var(--moss)" },
                ]}
                onFilter={filter}
              />
              <p className="text-xs text-muted-foreground">{tt("dashboard.hours", "{{spent}} spent of {{estimate}} estimated.", { spent: duration(spent), estimate: duration(estimate) })}</p>
            </Card$>
          )}
        </div>
      )}
    </div>
  );
}
