// What the rows of a CSV file become as cards. Nothing here is sent or shown:
// the dialog does that. Whatever can't be read for sure is a problem to look at,
// never a guess.
import type { BoardDetail, CustomField, FieldValue } from "@/lib/api";
import type { CardRowInput, CardImport, Place } from "@/lib/api-imports";
import { localInstant, parseDay, parseTime, VALID_DAY, WORKDAY_END } from "@/lib/calendar";
import type { Csv, CsvRow } from "@/lib/csv";
import { fromLocalParts } from "@/lib/dates";

export const MAX_ROWS = 5000;

export type Target = "skip" | "title" | "description" | "list" | "labels" | "priority" | "assignees" | "start" | "due" | "done" | `field:${string}`;
export type DateOrder = "dmy" | "mdy";

export interface Settings {
  /** For each column of the file. */
  columns: Target[];
  defaultList: string;
  createLists: boolean;
  createLabels: boolean;
  dates: DateOrder | null;
}

export interface Problem {
  column: Target;
  code: string;
  value: string;
}
export interface CardRow {
  row: number;
  title: string;
  /** What stops the row from being added. */
  problems: Problem[];
  /** What is left out, though the card is added. */
  notes: Problem[];
  duplicate: "file" | "board" | null;
  input: Omit<CardRowInput, "list" | "labels"> & { list: string | { name: string }; labels: (string | { name: string })[] };
}

const plain = (s: string) => s.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

// ------------------------------------------------------------------- columns

const NAMES: [Target, string[]][] = [
  ["title", ["title", "card title", "card name", "card", "name", "task", "task name", "summary", "subject", "item"]],
  ["description", ["description", "card description", "details", "notes", "note", "body"]],
  ["list", ["list", "list name", "column", "status", "stage", "section"]],
  ["labels", ["labels", "label", "tags", "tag"]],
  ["priority", ["priority", "importance"]],
  ["assignees", ["assignees", "assignee", "assigned to", "assigned", "members", "member", "owner", "responsible"]],
  ["start", ["start", "start date", "starts", "begin", "begin date"]],
  ["due", ["due", "due date", "deadline", "end date", "end"]],
  ["done", ["done", "complete", "completed", "completion", "completion status", "finished"]],
];

/** What each column most likely is; each kind once, everything else is ignored. */
export function guessColumns(header: string[], fields: readonly CustomField[]): Target[] {
  const used = new Set<Target>();
  return header.map((h) => {
    const name = plain(h.replaceAll("_", " "));
    const field = fields.find((f) => plain(f.name) === name);
    const target: Target | undefined = field ? `field:${field.id}` : NAMES.find(([t, names]) => !used.has(t) && names.includes(name))?.[0];
    if (!target || used.has(target)) return "skip";
    used.add(target);
    return target;
  });
}

/** Chooses for one column; what it takes over is free elsewhere. */
export const chooseColumn = (columns: Target[], i: number, target: Target) => columns.map((c, j) => (j === i ? target : c === target && target !== "skip" ? "skip" : c));

// --------------------------------------------------------------------- dates

const NUMERIC = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{4}|\d{2})\b/;

export const isDate = (t: Target, fields: readonly CustomField[]) => t === "start" || t === "due" || fields.some((f) => `field:${f.id}` === t && f.kind === "date");

/**
 * Which number comes first in dates like 03/04/2027. "none": no such date.
 * "ask": every one can be read both ways, so the person has to say.
 */
export function dateOrder(csv: Csv, columns: Target[], fields: readonly CustomField[]): { order: DateOrder | "none" | "ask"; example: string } {
  let example = "";
  let [dayFirst, monthFirst] = [false, false];
  columns.forEach((c, i) => {
    if (!isDate(c, fields)) return;
    for (const r of csv.rows) {
      const m = NUMERIC.exec(r.cells[i]?.trim() ?? "");
      if (!m) continue;
      example ||= m[0];
      if (Number(m[1]) > 12) dayFirst = true;
      if (Number(m[2]) > 12) monthFirst = true;
    }
  });
  if (!example) return { order: "none", example };
  return { order: dayFirst === monthFirst ? "ask" : dayFirst ? "dmy" : "mdy", example };
}

const two = (s: string) => s.padStart(2, "0");

/** A day and perhaps a time of day; or a moment, when a time zone is given. */
export function readDate(text: string, order: DateOrder | null, locale: string): { day: string; time: string | null } | { moment: string } | null {
  const s = text.trim();
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s]+(.+))?$/.exec(s);
  const num = iso ? null : NUMERIC.exec(s);
  let [day, rest]: [string | null, string] = [null, ""];
  if (iso) {
    [day, rest] = [`${iso[1]}-${two(iso[2]!)}-${two(iso[3]!)}`, iso[4] ?? ""];
  } else if (num) {
    if (!order) return null;
    const [d, m] = order === "dmy" ? [num[1]!, num[2]!] : [num[2]!, num[1]!];
    const y = num[3]!.length === 2 ? `20${num[3]}` : num[3]!;
    [day, rest] = [`${y}-${two(m)}-${two(d)}`, s.slice(num[0].length).replace(/^,?\s*/, "")];
  } else if (/\p{L}{3}/u.test(s)) {
    // "15 Jan 2027", "January 15, 2027": the year has to be there.
    const m = /^(.*?\b\d{4})\b[,\s]*(.*)$/.exec(s);
    if (!m) return null;
    [day, rest] = [parseDay(m[1]!, locale), m[2]!];
  }
  if (!day || !VALID_DAY.test(day) || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) return null;
  if (!rest) return { day, time: null };
  const zoned = /^(\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)\s*(Z|[+-]\d{2}:?\d{2})$/i.exec(rest);
  if (zoned) {
    const at = new Date(`${day}T${zoned[1]}${zoned[2]!.replace(/^([+-]\d{2})(\d{2})$/, "$1:$2").toUpperCase()}`);
    return Number.isNaN(at.getTime()) ? null : { moment: at.toISOString() };
  }
  const time = parseTime(rest.replace(/^(\d{1,2}:\d{2}):\d{2}(\.\d+)?/, "$1"));
  return time ? { day, time } : null;
}

// -------------------------------------------------------------------- values

const PRIORITIES: Record<string, number> = { none: 0, no: 0, "-": 0, low: 1, medium: 2, med: 2, normal: 2, high: 3, urgent: 4, critical: 4, "0": 0, "1": 1, "2": 2, "3": 3, "4": 4 };
const YES = ["yes", "y", "true", "1", "x", "✓", "✔", "done", "complete", "completed", "finished", "closed"];
const NO = ["no", "n", "false", "0", "-", "open", "incomplete", "not done", "to do", "todo", "not started", "in progress"];

/** A number as spreadsheets write it. A lone comma is only read where the file shows it means a decimal. */
export function readNumber(text: string, semicolons: boolean): number | null {
  const s = text.trim().replace(/[\s\u00a0\u202f]/g, "");
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if (/^-?\d{1,3}(,\d{3})+\.\d+$/.test(s)) return Number(s.replaceAll(",", ""));
  if (/^-?\d{1,3}(\.\d{3})+,\d+$/.test(s)) return Number(s.replaceAll(".", "").replace(",", "."));
  if (semicolons && /^-?\d+,\d+$/.test(s)) return Number(s.replace(",", "."));
  return null;
}

function fieldValue(f: CustomField, text: string, order: DateOrder | null, locale: string, semicolons: boolean): FieldValue | null {
  switch (f.kind) {
    case "number":
      return readNumber(text, semicolons);
    case "checkbox":
      return YES.includes(plain(text)) ? true : NO.includes(plain(text)) ? false : null;
    case "dropdown":
      return f.options.find((o) => plain(o.label) === plain(text))?.id ?? null;
    case "date": {
      const d = readDate(text, order, locale);
      return d ? ("moment" in d ? d.moment : d.day) : null;
    }
    default:
      return text;
  }
}

/** Several names in one cell: "A, B", "A; B" or "A | B". */
const several = (text: string) =>
  text
    .split(/[,;|\n]/)
    .map((s) => s.trim())
    .filter(Boolean);

// ---------------------------------------------------------------------- rows

export interface Context {
  board: Pick<BoardDetail, "lists" | "cards" | "labels" | "people" | "fields">;
  locale: string;
  /** This language's names of the priorities, none first. */
  priorities: string[];
}

export function readRows(csv: Csv, s: Settings, { board, locale, priorities }: Context): CardRow[] {
  const lists = new Map([...board.lists].reverse().map((l) => [plain(l.title), l.id]));
  const labels = new Map([...(board.labels ?? [])].reverse().map((l) => [plain(l.name), l.id]));
  const people = board.people ?? [];
  const named = new Map(priorities.map((p, i) => [plain(p), i]));
  const there = new Set(board.cards.map((c) => plain(c.title)));
  const seen = new Set<string>();
  const semicolons = csv.delimiter === ";";

  return csv.rows.map((r: CsvRow) => {
    const problems: Problem[] = [];
    const notes: Problem[] = [];
    const input: CardRow["input"] = {
      row: r.row,
      title: "",
      description: "",
      list: s.defaultList,
      labels: [],
      priority: 0,
      assignees: [],
      start_at: null,
      start_has_time: false,
      due_at: null,
      done: false,
      fields: {},
    };
    // A comma in a text without quotes pushes everything one column on.
    const more = r.cells.slice(csv.header.length).filter((c) => c.trim());
    if (more.length > 0) problems.push({ column: "skip", code: "extra_cells", value: more[0]! });

    s.columns.forEach((column, i) => {
      const value = (r.cells[i] ?? "").trim();
      const bad = (code: string) => problems.push({ column, code, value });
      if (column === "skip" || (value === "" && column !== "title")) return;
      switch (column) {
        case "title":
          input.title = value.replace(/\s+/g, " ");
          if (!input.title) bad("no_title");
          else if ([...input.title].length > 512) bad("too_long");
          return;
        case "description":
          input.description = value;
          if ([...value].length > 20_000) bad("too_long");
          return;
        case "list": {
          const id = lists.get(plain(value));
          if (id) input.list = id;
          else if (!s.createLists) notes.push({ column, code: "unknown_list", value });
          else if ([...value].length > 120) bad("too_long");
          else input.list = { name: value };
          return;
        }
        case "labels": {
          const whole = labels.get(plain(value));
          for (const name of whole ? [value] : several(value)) {
            const id = labels.get(plain(name));
            if (id) input.labels.push(id);
            else if (!s.createLabels) notes.push({ column, code: "unknown_label", value: name });
            else if ([...name].length > 60) bad("too_long");
            else input.labels.push({ name });
          }
          return;
        }
        case "priority": {
          const p = named.get(plain(value)) ?? PRIORITIES[plain(value)];
          if (p === undefined) bad("invalid_priority");
          else input.priority = p;
          return;
        }
        case "assignees": {
          const find = (name: string) => people.filter((p) => plain(p.display_name) === plain(name) || plain(p.email ?? "") === plain(name));
          for (const name of find(value).length ? [value] : several(value)) {
            const who = find(name);
            if (who.length === 1) {
              if (!input.assignees.includes(who[0]!.id)) input.assignees.push(who[0]!.id);
            } else notes.push({ column, code: who.length ? "several_people" : "unknown_person", value: name });
          }
          return;
        }
        case "start":
        case "due": {
          const d = readDate(value, s.dates, locale);
          if (!d) return void bad("invalid_date");
          const at = "moment" in d ? d.moment : d.time ? localInstant(d.day, d.time) : column === "due" ? localInstant(d.day, WORKDAY_END) : fromLocalParts(d.day, "00:00");
          if (!at) return void bad("invalid_date");
          if (column === "due") input.due_at = at;
          else [input.start_at, input.start_has_time] = [at, "moment" in d || !!d.time];
          return;
        }
        case "done":
          if (YES.includes(plain(value))) input.done = true;
          else if (!NO.includes(plain(value))) bad("invalid_done");
          return;
        default: {
          const field = board.fields?.find((f) => `field:${f.id}` === column);
          if (!field) return;
          const v = fieldValue(field, value, s.dates, locale, semicolons);
          if (v === null) bad("invalid_field_value");
          else input.fields[field.id] = v;
        }
      }
    });
    if (input.start_at && input.due_at && input.start_at > input.due_at) problems.push({ column: "due", code: "start_after_due", value: "" });

    const key = plain(input.title);
    const same = JSON.stringify([key, plain(input.description), input.due_at]);
    const duplicate = !key ? null : seen.has(same) ? "file" : there.has(key) ? "board" : null;
    seen.add(same);
    return { row: r.row, title: input.title, problems, notes, duplicate, input };
  });
}

/** What is sent. Only what these rows need is made new. */
export function toImport(id: string, fileName: string, rows: CardRow[]): CardImport {
  const [newLists, newLabels]: [string[], string[]] = [[], []];
  const place = (p: string | { name: string }, names: string[]): Place => {
    if (typeof p === "string") return p;
    const i = names.findIndex((n) => plain(n) === plain(p.name));
    return i >= 0 ? i : names.push(p.name) - 1;
  };
  const cards = rows.map(({ input }) => ({
    ...input,
    list: place(input.list, newLists),
    labels: [...new Set(input.labels.map((l) => place(l, newLabels)))],
  }));
  return { id, file_name: fileName, new_lists: newLists, new_labels: newLabels, cards };
}

/** The names a column has that aren't on the board. */
export const unknownNames = (rows: CardRow[], code: string) => {
  const names = new Map<string, { name: string; rows: number }>();
  for (const r of rows)
    for (const n of r.notes)
      if (n.code === code) {
        const known = names.get(plain(n.value));
        if (known) known.rows++;
        else names.set(plain(n.value), { name: n.value, rows: 1 });
      }
  return [...names.values()];
};
