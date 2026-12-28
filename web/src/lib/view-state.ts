// Board filters, view sorting and the chosen view, kept in the page address
// (`#/w/…/b/…?q=…&p=4,3&view=table`) so a view can be shared, bookmarked and
// survives a refresh. Sorting here only changes what is shown; the saved card
// order (manual order) is never rewritten by it.

export type DueFilter = "overdue" | "today" | "week" | "upcoming" | "none";
export type StatusFilter = "open" | "done";
/** How a card relates to others: waits, holds up others, linked, a duplicate, any of these, none. */
export type RelationFilter = "blocked" | "blocking" | "related" | "duplicate" | "any" | "none";
/** Built-in sorts, or `field:<id>` to sort by a custom field (v0.3.0). */
export type SortKey = "manual" | "priority" | "due" | "created" | "updated" | "title" | "votes" | `field:${string}`;
export type ViewKind = "board" | "table" | "calendar" | "timeline" | "dashboard" | "map";
/** has: any value; none: no value; is: equals (option id, true/false, text); gt/lt: numbers and dates. */
export type FieldOp = "has" | "none" | "is" | "gt" | "lt";

export interface FieldFilter {
  id: string;
  op: FieldOp;
  value?: string;
}

export interface BoardFilters {
  q: string;
  members: string[];
  unassigned: boolean;
  labels: string[];
  priorities: number[];
  due: DueFilter[];
  mine: boolean;
  status: StatusFilter | null;
  fields: FieldFilter[];
  relations: RelationFilter[];
}

export interface BoardViewState extends BoardFilters {
  sort: SortKey;
  view: ViewKind;
}

export const DUE_FILTERS: DueFilter[] = ["overdue", "today", "week", "upcoming", "none"];
export const RELATION_FILTERS: RelationFilter[] = ["blocked", "blocking", "related", "duplicate", "any", "none"];
export const SORT_KEYS: SortKey[] = ["manual", "priority", "due", "created", "updated", "title", "votes"];
export const VIEWS: ViewKind[] = ["board", "table", "calendar", "timeline", "dashboard", "map"];
const FIELD_OPS: FieldOp[] = ["has", "none", "is", "gt", "lt"];

export const EMPTY_FILTERS: BoardFilters = {
  q: "",
  members: [],
  unassigned: false,
  labels: [],
  priorities: [],
  due: [],
  mine: false,
  status: null,
  fields: [],
  relations: [],
};

const ID = /^[0-9a-f-]{36}$/i;
const list = (v: string | null) => (v ? v.split(",").filter(Boolean) : []);

function validSort(s: string | null): s is SortKey {
  return !!s && ((SORT_KEYS as string[]).includes(s) || (s.startsWith("field:") && ID.test(s.slice(6))));
}

/** `id:op:value` items (value URI-encoded) → field filters. */
function parseFields(raw: string | null): FieldFilter[] {
  const out: FieldFilter[] = [];
  for (const item of list(raw)) {
    const [id, op, ...rest] = item.split(":");
    if (!id || !ID.test(id) || !FIELD_OPS.includes(op as FieldOp)) continue;
    let value: string | undefined;
    try {
      value = rest.length ? decodeURIComponent(rest.join(":")).slice(0, 100) : undefined;
    } catch {
      continue;
    }
    out.push({ id, op: op as FieldOp, value: value || undefined });
    if (out.length >= 10) break;
  }
  return out;
}

/** Reads the state from the query part of the address (with or without "?"). */
export function parseView(search: string): BoardViewState {
  const p = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const sort = p.get("sort");
  const view = p.get("view") as ViewKind | null;
  const status = p.get("s");
  return {
    q: (p.get("q") ?? "").slice(0, 100),
    members: list(p.get("m")).filter((id) => ID.test(id)),
    unassigned: p.get("u") === "1",
    labels: list(p.get("l")).filter((id) => ID.test(id)),
    priorities: [...new Set(list(p.get("p")).map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 4))],
    due: list(p.get("d")).filter((d): d is DueFilter => (DUE_FILTERS as string[]).includes(d)),
    mine: p.get("mine") === "1",
    status: status === "open" || status === "done" ? status : null,
    fields: parseFields(p.get("cf")),
    relations: RELATION_FILTERS.filter((r) => list(p.get("r")).includes(r)),
    sort: validSort(sort) ? sort : "manual",
    view: view && VIEWS.includes(view) ? view : "board",
  };
}

/** Only the filter part (what a saved filter stores). */
export function filterQuery(f: BoardFilters): string {
  const p = new URLSearchParams();
  if (f.q.trim()) p.set("q", f.q.trim());
  if (f.members.length) p.set("m", f.members.join(","));
  if (f.unassigned) p.set("u", "1");
  if (f.labels.length) p.set("l", f.labels.join(","));
  if (f.priorities.length) p.set("p", [...f.priorities].sort((a, b) => b - a).join(","));
  if (f.due.length) p.set("d", f.due.join(","));
  if (f.mine) p.set("mine", "1");
  if (f.status) p.set("s", f.status);
  const fields = f.fields ?? [];
  if (fields.length) p.set("cf", fields.map((x) => `${x.id}:${x.op}${x.value !== undefined ? `:${encodeURIComponent(x.value)}` : ""}`).join(","));
  if (f.relations.length) p.set("r", f.relations.join(","));
  return p.toString();
}

/** The whole state as "?…" (empty when everything is at its default). */
export function serializeView(s: BoardViewState): string {
  const p = new URLSearchParams(filterQuery(s));
  if (s.sort !== "manual") p.set("sort", s.sort);
  if (s.view !== "board") p.set("view", s.view);
  const out = p.toString();
  return out ? `?${out}` : "";
}

/** How many filter groups are active (for the button badge). */
export function activeFilterCount(f: BoardFilters): number {
  return (
    Number(!!f.q.trim()) +
    Number(f.members.length > 0 || f.unassigned) +
    Number(f.labels.length > 0) +
    Number(f.priorities.length > 0) +
    Number(f.due.length > 0) +
    Number(f.mine) +
    Number(!!f.status) +
    Number((f.fields ?? []).length > 0) +
    Number(f.relations.length > 0)
  );
}
