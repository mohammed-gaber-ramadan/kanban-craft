// Words for what the server counts across boards: how a board is doing and why,
// how late something is, and what a choice of boards is called.
import type { TT } from "@/features/v3/text";
import type { HealthState, Place, Reason, Scope } from "@/lib/api-ai";

/** "2 days overdue", "Due tomorrow". `dueIn`: days from today. */
export function dueText(tt: TT, dueIn: number | null | undefined, overdue?: boolean): string {
  if (dueIn === null || dueIn === undefined) return "";
  if (overdue) return dueIn < 0 ? tt("work.late", "{{count}} days overdue", { one: "{{count}} day overdue", count: -dueIn }) : tt("work.lateToday", "Overdue since today");
  if (dueIn === 0) return tt("work.today", "Due today");
  if (dueIn === 1) return tt("work.tomorrow", "Due tomorrow");
  return tt("work.inDays", "Due in {{n}} days", { n: dueIn });
}

export function stateText(tt: TT, state: HealthState): string {
  switch (state) {
    case "needs_attention":
      return tt("work.attention", "Needs attention");
    case "watch":
      return tt("work.watch", "Keep an eye on it");
    case "on_track":
      return tt("work.onTrack", "On track");
    default:
      return tt("work.noOpen", "Nothing open");
  }
}

/** Why a board is said to do as it does (docs: ADR-0046). */
export function reasonText(tt: TT, { code, count }: Reason): string {
  switch (code) {
    case "overdue_important":
      return tt("work.r.overdueImportant", "{{count}} of them urgent or high", { one: "{{count}} of them urgent or high", count });
    case "overdue":
      return tt("work.r.overdue", "{{count}} overdue", { count });
    case "blocked_soon":
      return tt("work.r.blockedSoon", "{{count}} of them due within 7 days or late", { one: "{{count}} of them due within 7 days or late", count });
    case "blocked":
      return tt("work.r.blocked", "{{count}} blocked", { count });
    case "unassigned_important":
      return tt("work.r.unassigned", "{{count}} urgent or high without anybody on them", { one: "{{count}} urgent or high without anybody on it", count });
    case "deadline_conflicts":
      return tt("work.r.conflict", "{{count}} due before what they wait for", { one: "{{count}} due before what it waits for", count });
    case "quiet_days":
      return tt("work.r.quiet", "nothing changed for {{count}} days", { one: "nothing changed for {{count}} day", count });
    default:
      return "";
  }
}

/** The reasons as one line: "3 overdue (2 of them urgent or high), 1 blocked". */
export function reasonsText(tt: TT, reasons: Reason[]): string {
  const of = new Map(reasons.map((r) => [r.code, r]));
  const within = { overdue: "overdue_important", blocked: "blocked_soon" } as Record<string, string>;
  const inner = new Set(Object.values(within).filter((c) => [...of.keys()].some((k) => within[k] === c)));
  return reasons
    .filter((r) => !inner.has(r.code))
    .map((r) => {
      const more = of.get(within[r.code] ?? "");
      return more ? `${reasonText(tt, r)} (${reasonText(tt, more)})` : reasonText(tt, r);
    })
    .filter(Boolean)
    .join(", ");
}

/** What is chosen, in a few words: "My work", "3 boards", "Marketing". */
export function scopeText(tt: TT, scope: Scope, places: Place[] | undefined): string {
  const { workspaces: w, boards: b } = scope;
  const names = (places ?? []).flatMap((p) => [
    ...(w.includes(p.id) ? [p.name] : []),
    ...p.boards.filter((x) => b.includes(x.id)).map((x) => x.title),
  ]);
  const parts = [w.length > 0 && tt("scope.workspaces", "{{count}} workspaces", { one: "{{count}} workspace", count: w.length }), b.length > 0 && tt("scope.boards", "{{count}} boards", { one: "{{count}} board", count: b.length })].filter(Boolean);
  const where = w.length + b.length === 1 && names.length === 1 ? names[0]! : parts.join(" + ");
  const what = scope.mine ? (where ? tt("scope.mineIn", "My work in {{where}}", { where }) : tt("scope.mine", "My work")) : where || tt("scope.everything", "Everything I can open");
  return [what, ...narrowText(tt, scope)].join(" · ");
}

export function dueChoices(tt: TT): { value: NonNullable<Scope["due"]>; label: string }[] {
  return [
    { value: "overdue", label: tt("scope.overdue", "Overdue") },
    { value: "today", label: tt("scope.today", "Due today") },
    { value: "week", label: tt("scope.week", "Due within 7 days") },
    { value: "month", label: tt("scope.month", "Due within 30 days") },
    { value: "none", label: tt("scope.noDate", "Without a due date") },
  ];
}

export const priorityText = (tt: TT, p: number) =>
  [tt("scope.p0", "No priority"), tt("scope.p1", "Low priority"), tt("scope.p2", "Medium priority"), tt("scope.p3", "High priority"), tt("scope.p4", "Urgent")][p] ?? "";

/** The filters of a choice, each in words. */
export function narrowText(tt: TT, { due, priority, blocked }: Scope): string[] {
  return [due ? dueChoices(tt).find((d) => d.value === due)!.label : "", priority === null ? "" : priorityText(tt, priority), blocked ? tt("scope.blocked", "Blocked") : ""].filter(Boolean);
}
