// Matching and sorting cards for the board's filters and view sort. Loaded on
// demand (only once a filter or a sort is in use); the address-bar state itself
// lives in view-state.ts.
import type { Card, CustomField, FieldValue } from "./api";
import { wall } from "./dates";
import { priorityOf } from "./priority";
import { activeFilterCount, type BoardFilters, type BoardViewState, type DueFilter, type FieldFilter, type RelationFilter, type SortKey } from "./view-state";

export * from "./view-state";

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/**
 * Overdue (past and not done) / today / this week (rest of the current Mon–Sun
 * week) / upcoming / none; "past" is a completed card due before today.
 */
export function dueCategory(dueAt: string | null | undefined, complete: boolean | undefined, now = new Date()): DueFilter | "past" {
  if (!dueAt) return "none";
  if (!complete && Date.parse(dueAt) < now.getTime()) return "overdue";
  const due = wall(dueAt);
  const today = startOfDay(wall(now));
  if (due < today) return "past";
  if (due < addDays(today, 1)) return "today";
  const daysToSunday = 6 - ((today.getDay() + 6) % 7); // Monday-based week
  if (due < addDays(today, daysToSunday + 1)) return "week";
  return "upcoming";
}

/** Creation time of a card from its time-ordered id (UUID v7). */
export function createdAt(id: string): number {
  const hex = id.replace(/-/g, "").slice(0, 12);
  const n = parseInt(hex, 16);
  return Number.isFinite(n) ? n : 0;
}

export interface MatchContext {
  me: string | null;
  now?: Date;
  /** Cards whose description matched the keyword on the server, if known. */
  textMatches?: Set<string> | null;
  /** The board's custom fields (for field filters and sorting). */
  fields?: CustomField[];
  /** The board uses "Dependencies and blockers". */
  dependencies?: boolean;
}

/** Whether a card has a relation: only what the person looking may see is counted. */
export function hasRelation(card: Card, r: RelationFilter, dependencies: boolean | undefined): boolean {
  const some = (n: number | undefined) => (n ?? 0) > 0;
  switch (r) {
    case "blocked":
      return !!dependencies && some(card.blockers);
    case "blocking":
      return !!dependencies && some(card.blocking);
    case "related":
      return some(card.related);
    case "duplicate":
      return !!card.duplicate;
    case "any":
      return some(card.duplicates) || (["blocked", "blocking", "related", "duplicate"] as const).some((x) => hasRelation(card, x, dependencies));
    case "none":
      return !hasRelation(card, "any", dependencies);
  }
}

const blank = (v: FieldValue | undefined) => v === undefined || v === null || v === "";

/** Whether a card's value of a field passes one field filter. */
export function matchField(field: CustomField | undefined, value: FieldValue | undefined, f: FieldFilter): boolean {
  if (f.op === "has") return !blank(value);
  if (f.op === "none") return blank(value);
  if (blank(value) || f.value === undefined) return false;
  if (f.op === "is") {
    if (field?.kind === "checkbox") return String(value === true) === f.value;
    if (field?.kind === "text" || field?.kind === "long_text" || field?.kind === "link")
      return String(value).toLowerCase().includes(f.value.toLowerCase());
    return String(value).toLowerCase() === f.value.toLowerCase();
  }
  const num = field?.kind === "number";
  const a = num ? Number(value) : String(value);
  const b = num ? Number(f.value) : f.value;
  if (num && (Number.isNaN(a) || Number.isNaN(b))) return false;
  return f.op === "gt" ? a > b : a < b;
}

export function matchCard(card: Card, f: BoardFilters, ctx: MatchContext): boolean {
  const q = f.q.trim().toLowerCase();
  if (q && !card.title.toLowerCase().includes(q) && !ctx.textMatches?.has(card.id)) return false;
  const assignees = card.assignees ?? [];
  if (f.members.length || f.unassigned) {
    const hit = (f.unassigned && assignees.length === 0) || assignees.some((a) => f.members.includes(a));
    if (!hit) return false;
  }
  if (f.mine && !(ctx.me && assignees.includes(ctx.me))) return false;
  if (f.labels.length && !(card.labels ?? []).some((l) => f.labels.includes(l))) return false;
  if (f.priorities.length && !f.priorities.includes(priorityOf(card.priority))) return false;
  if (f.due.length && !(f.due as string[]).includes(dueCategory(card.due_at, card.due_complete, ctx.now))) return false;
  if (f.status === "open" && card.due_complete) return false;
  if (f.status === "done" && !card.due_complete) return false;
  if (f.relations.length && !f.relations.some((r) => hasRelation(card, r, ctx.dependencies))) return false;
  for (const ff of f.fields ?? []) {
    const field = ctx.fields?.find((x) => x.id === ff.id);
    if (!matchField(field, card.fields?.[ff.id], ff)) return false;
  }
  return true;
}

/** Empty values last; numbers numerically; ticked first; dropdowns in option order. */
function compareField(field: CustomField, a: FieldValue | undefined, b: FieldValue | undefined): number {
  if (blank(a) || blank(b)) return blank(a) === blank(b) ? 0 : blank(a) ? 1 : -1;
  if (field.kind === "number") return Number(a) - Number(b);
  if (field.kind === "checkbox") return (b === true ? 1 : 0) - (a === true ? 1 : 0);
  if (field.kind === "dropdown") return field.options.findIndex((o) => o.id === a) - field.options.findIndex((o) => o.id === b);
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

const byPosition = (a: Card, b: Card) => (a.position < b.position ? -1 : a.position > b.position ? 1 : 0);
const time = (s: string | null | undefined) => (s ? Date.parse(s) : NaN);

/** Cards in display order for a view sort (manual = the saved order). */
export function sortCards(cards: Card[], key: SortKey, fields?: CustomField[]): Card[] {
  const out = [...cards];
  if (key.startsWith("field:")) {
    const field = fields?.find((f) => `field:${f.id}` === key);
    if (!field) return out.sort(byPosition);
    return out.sort((a, b) => compareField(field, a.fields?.[field.id], b.fields?.[field.id]) || byPosition(a, b));
  }
  switch (key) {
    case "votes":
      return out.sort((a, b) => (b.votes ?? 0) - (a.votes ?? 0) || byPosition(a, b));
    case "priority":
      return out.sort((a, b) => priorityOf(b.priority) - priorityOf(a.priority) || byPosition(a, b));
    case "due":
      return out.sort((a, b) => {
        const x = time(a.due_at);
        const y = time(b.due_at);
        if (Number.isNaN(x) !== Number.isNaN(y)) return Number.isNaN(x) ? 1 : -1;
        return (Number.isNaN(x) ? 0 : x - y) || byPosition(a, b);
      });
    case "created":
      return out.sort((a, b) => createdAt(b.id) - createdAt(a.id));
    case "updated":
      return out.sort((a, b) => (time(b.updated_at) || 0) - (time(a.updated_at) || 0) || byPosition(a, b));
    case "title":
      return out.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base", numeric: true }) || byPosition(a, b));
    default:
      return out.sort(byPosition);
  }
}

/**
 * The cards to show: filtered, and for a view sort, given display-only
 * positions so lanes show them in that order (dragging is off meanwhile, so
 * these positions are never sent to the server).
 */
export function visibleCards(cards: Card[], s: BoardViewState, ctx: MatchContext): Card[] {
  const shown = activeFilterCount(s) ? cards.filter((c) => matchCard(c, s, ctx)) : cards;
  if (s.sort === "manual") return shown;
  return sortCards(shown, s.sort, ctx.fields).map((c, i) => ({ ...c, position: String(i).padStart(6, "0") }));
}
