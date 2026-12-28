import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BoardDetail, CustomField } from "@/lib/api";
import { parseCsv, type Csv } from "@/lib/csv";
import { setFormats } from "@/lib/dates";
import { chooseColumn, dateOrder, guessColumns, readDate, readNumber, readRows, toImport, unknownNames, type Settings } from "./csvCards";

const field = (id: string, name: string, kind: CustomField["kind"], options: CustomField["options"] = []) => ({ id, name, kind, options }) as CustomField;
const FIELDS = [
  field("f1", "Customer", "text"),
  field("f2", "Budget", "number"),
  field("f3", "Stage", "dropdown", [{ id: "o1", label: "Draft", color: "gray" }]),
  field("f4", "Signed", "checkbox"),
  field("f5", "Kick-off", "date"),
];
const board = {
  lists: [
    { id: "l1", title: "To Do" },
    { id: "l2", title: "In Progress" },
  ],
  cards: [{ id: "c1", title: "Prepare  proposal" }],
  labels: [
    { id: "b1", name: "Design" },
    { id: "b2", name: "Sales, abroad" },
  ],
  people: [
    { id: "p1", display_name: "Lina Haddad", email: "lina@example.com" },
    { id: "p2", display_name: "Sam Okoro", email: "sam@example.com" },
    { id: "p3", display_name: "Sam Okoro", email: "sam.b@example.com" },
  ],
  fields: FIELDS,
} as unknown as BoardDetail;
const context = { board, locale: "en-GB", priorities: ["Keine", "Niedrig", "Mittel", "Hoch", "Dringend"] };

const csvOf = (text: string) => parseCsv(text) as Csv;
function cards(text: string, more: Partial<Settings> = {}) {
  const csv = csvOf(text);
  return readRows(csv, { columns: guessColumns(csv.header, FIELDS), defaultList: "l1", createLists: false, createLabels: false, dates: null, ...more }, context);
}
const codes = (r: { problems: { code: string }[]; notes: { code: string }[] }) => [r.problems.map((p) => p.code), r.notes.map((p) => p.code)];

beforeEach(() => setFormats({ time_zone: "Europe/Berlin" }));
afterEach(() => setFormats(null));

describe("columns", () => {
  it("recognizes the usual names once, and custom fields", () => {
    expect(guessColumns(["Task Name", "NOTES", "Status", "Tags", "Priority", "Assigned To", "Start_Date", "Deadline", "Completed", "budget", "Name", "Whatever"], FIELDS)).toEqual([
      "title",
      "description",
      "list",
      "labels",
      "priority",
      "assignees",
      "start",
      "due",
      "done",
      "field:f2",
      "skip",
      "skip",
    ]);
  });

  it("moves a choice that another column had", () => {
    expect(chooseColumn(["title", "skip", "list"], 1, "title")).toEqual(["skip", "title", "list"]);
    expect(chooseColumn(["title", "skip", "list"], 0, "skip")).toEqual(["skip", "skip", "list"]);
  });
});

describe("dates", () => {
  it("asks when a date could be read both ways, and only then", () => {
    const order = (...days: string[]) => dateOrder(csvOf(`Title,Due\n${days.map((d) => `x,${d}`).join("\n")}\n`), ["title", "due"], FIELDS).order;
    expect(order("2027-01-15", "")).toBe("none");
    expect(order("03/04/2027")).toBe("ask");
    expect(order("03/04/2027", "25/12/2027")).toBe("dmy");
    expect(order("03/04/2027", "12/25/2027")).toBe("mdy");
    expect(order("25/12/2027", "12/25/2027")).toBe("ask");
  });

  it("reads what is clear and nothing else", () => {
    expect(readDate("2027-01-15", null, "en")).toEqual({ day: "2027-01-15", time: null });
    expect(readDate("2027/1/5 14:30:00", null, "en")).toEqual({ day: "2027-01-05", time: "14:30" });
    expect(readDate("2027-01-15T14:30:00Z", null, "en")).toEqual({ moment: "2027-01-15T14:30:00.000Z" });
    expect(readDate("15 Jan 2027", null, "en")).toEqual({ day: "2027-01-15", time: null });
    expect(readDate("January 15, 2027 4:30 PM", null, "en")).toEqual({ day: "2027-01-15", time: "16:30" });
    expect(readDate("15.01.27", "dmy", "en")).toEqual({ day: "2027-01-15", time: null });
    expect(readDate("03/04/2027", "mdy", "en")).toEqual({ day: "2027-03-04", time: null });
    for (const [text, order] of [
      ["03/04/2027", null],
      ["31/02/2027", "dmy"],
      ["2027-02-30", null],
      ["15 January", null],
      ["next week", null],
      ["44941", null],
    ] as const)
      expect(readDate(text, order, "en"), text).toBeNull();
  });

  it("are in the person's own time zone; a due day ends with the working day", () => {
    const [r] = cards("Title,Start,Due\nx,2027-01-11,2027-01-15\n");
    expect(r!.input).toMatchObject({ start_at: "2027-01-10T23:00:00.000Z", start_has_time: false, due_at: "2027-01-15T16:00:00.000Z" });
    expect(codes(cards("Title,Start,Due\nx,2027-01-16,2027-01-15\n")[0]!)[0]).toEqual(["start_after_due"]);
  });
});

describe("rows", () => {
  it("become cards", () => {
    const [a, b] = cards(
      'Title,Description,List,Priority,Labels,Assignee,Done,Customer,Budget,Stage,Signed,Kick-off\nReview design,"Look, then\nwrite",in progress,HIGH,"design; Sales, abroad",lina@example.com,yes,=HYPERLINK(1),"1,200.50",draft,yes,2027-01-15\nPlan,,,Mittel,"Sales, abroad",Lina haddad,no,,,,,\n',
    );
    // A label with a comma in its name only fits when the cell holds nothing else.
    expect(a!.input).toMatchObject({
      row: 2,
      title: "Review design",
      description: "Look, then\nwrite",
      list: "l2",
      priority: 3,
      labels: ["b1"],
      assignees: ["p1"],
      done: true,
      fields: { f1: "=HYPERLINK(1)", f2: 1200.5, f3: "o1", f4: true, f5: "2027-01-15" },
    });
    expect(b).toMatchObject({ problems: [], notes: [], input: { list: "l1", priority: 2, labels: ["b2"], assignees: ["p1"], done: false, fields: {} } });
  });

  it("with a problem say what it is", () => {
    const rows = cards("Title,Priority,Due,Done,Budget,Stage\n,,,,,\n,high,,,,\nA,soon,tomorrow,maybe,\"1,5\",Final\nB,,,,,,extra\n");
    expect(rows.map((r) => r.row)).toEqual([3, 4, 5]);
    expect(rows.map((r) => codes(r)[0])).toEqual([["no_title"], ["invalid_priority", "invalid_date", "invalid_done", "invalid_field_value", "invalid_field_value"], ["extra_cells"]]);
  });

  it("never assign someone unknown, or one of two people with the same name", () => {
    const [a, b] = cards('Title,Assignees\nA,"Lina Haddad, Nobody"\nB,Sam Okoro\n');
    expect(a!.input.assignees).toEqual(["p1"]);
    expect(codes(a!)).toEqual([[], ["unknown_person"]]);
    expect(b!.input.assignees).toEqual([]);
    expect(codes(b!)).toEqual([[], ["several_people"]]);
  });

  it("look like duplicates in the file or on the board", () => {
    expect(cards("Title,Due\nCall,2027-01-15\ncall ,2027-01-15\nCall,2027-01-16\nPrepare proposal,\n").map((r) => r.duplicate)).toEqual([null, "file", null, "board"]);
  });

  it("add lists and labels only when asked, each once", () => {
    const text = 'Title,List,Labels\nA,Review,"New, Design"\nB,review,new\nC,Done,\n';
    const without = cards(text);
    expect(unknownNames(without, "unknown_list")).toEqual([
      { name: "Review", rows: 2 },
      { name: "Done", rows: 1 },
    ]);
    expect(toImport("id", "f.csv", without)).toMatchObject({ new_lists: [], new_labels: [], cards: [{ list: "l1", labels: ["b1"] }, { list: "l1", labels: [] }, { list: "l1" }] });
    const made = toImport("id", "f.csv", cards(text, { createLists: true, createLabels: true }));
    expect(made).toMatchObject({ new_lists: ["Review", "Done"], new_labels: ["New"], cards: [{ list: 0, labels: [0, "b1"] }, { list: 0, labels: [0] }, { list: 1, labels: [] }] });
  });
});

it("reads numbers only where they are clear", () => {
  expect(["12", "-3.5", "1,234.5", "1.234,5", "1 200"].map((n) => readNumber(n, false))).toEqual([12, -3.5, 1234.5, 1234.5, 1200]);
  expect(readNumber("1,5", false)).toBeNull();
  expect(readNumber("1,5", true)).toBe(1.5);
  expect(readNumber("€12", false)).toBeNull();
});
