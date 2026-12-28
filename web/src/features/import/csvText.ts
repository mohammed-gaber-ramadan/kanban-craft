// The words for what is found in a CSV file.
import type { TT } from "@/features/v3/text";
import type { CsvProblem } from "@/lib/csv";
import { dayFirst, showDay } from "@/lib/calendar";
import type { SelectOption } from "@/components/ui/select";
import { readDate, type CardRow, type DateOrder, type Problem } from "./csvCards";

export function fileProblem(tt: TT, code: CsvProblem): string {
  switch (code) {
    case "spreadsheet":
      return tt("csv.f.spreadsheet", "This is a spreadsheet, not a CSV file. In your spreadsheet program, save it as “CSV UTF-8” and choose that file.");
    case "not_utf8":
      return tt("csv.f.encoding", "The letters in this file can't be read for sure. Save it as “CSV UTF-8” in your spreadsheet program, then choose it again.");
    case "not_text":
      return tt("csv.f.notText", "This isn't a CSV file.");
    case "open_quote":
      return tt("csv.f.quote", "A text in this file starts with a quotation mark that is never closed, so its rows can't be told apart.");
    case "empty":
      return tt("csv.f.empty", "This file has no rows below the column names.");
  }
}

/** Null: not about the import, so the usual words fit. */
export function requestProblem(tt: TT, code: string): string | null {
  switch (code) {
    case "import_too_many_new":
      return tt("csv.e.tooManyNew", "One import adds up to 50 new lists and 50 new labels. Leave them out, or choose another column.");
    case "import_new_name":
      return tt("csv.e.newName", "One of the new lists or labels has a name that can't be used.");
    case "forbidden":
      return tt("csv.e.forbidden", "You can no longer change this board.");
    default:
      return null;
  }
}

export function problemWords(tt: TT, p: Problem, targets: Record<string, string>): string {
  const value = p.value.length > 60 ? `${p.value.slice(0, 60)}…` : p.value;
  const column = p.column === "skip" ? "" : `${targets[p.column] ?? ""}: `;
  switch (p.code) {
    case "extra_cells":
      return tt("csv.p.extra", "More values than columns, starting with “{{value}}”. A text with a comma needs quotation marks.", { value });
    case "no_title":
    case "required":
      return tt("csv.p.noTitle", "No card title.");
    case "too_long":
      return column + tt("csv.p.tooLong", "“{{value}}” is too long.", { value });
    case "invalid_priority":
      return column + tt("csv.p.priority", "“{{value}}” isn't a priority. Use low, medium, high or urgent.", { value });
    case "invalid_date":
      return column + tt("csv.p.date", "“{{value}}” isn't a date that can be read. Write it like 2027-01-15.", { value });
    case "start_after_due":
      return tt("csv.p.order", "The start date is after the due date.");
    case "invalid_done":
      return column + tt("csv.p.done", "“{{value}}” is neither yes nor no.", { value });
    case "invalid_field_value":
      return column + tt("csv.p.field", "“{{value}}” doesn't fit this field.", { value });
    case "unknown_list":
      return column + tt("csv.p.list", "“{{value}}” isn't on this board, so the chosen list is used.", { value });
    case "unknown_label":
      return column + tt("csv.p.label", "“{{value}}” isn't on this board and is left out.", { value });
    case "unknown_person":
      return column + tt("csv.p.person", "“{{value}}” can't be assigned: nobody with this name or email is on this board.", { value });
    case "several_people":
      return column + tt("csv.p.people", "“{{value}}” fits more than one person. Use the email address.", { value });
    case "not_eligible":
      return tt("csv.p.left", "Someone assigned here can no longer see this board.");
    default:
      return tt("csv.p.other", "This row can't be added as it is.");
  }
}

/** Both ways to read a date, as the day it would be. The person's own way comes first. */
export function dateChoices(tt: TT, example: string, locale: string): SelectOption[] {
  const label = (order: DateOrder, name: string) => {
    const d = readDate(example, order, locale);
    return { value: order, label: d && "day" in d ? `${showDay(d.day, locale)} (${name})` : name };
  };
  const both = [label("dmy", tt("csv.dayFirst", "day first")), label("mdy", tt("csv.monthFirst", "month first"))];
  return dayFirst(locale) ? both : both.reverse();
}

export function sameHint(tt: TT, rows: CardRow[]): string {
  const twice = rows.filter((r) => r.duplicate === "file").length;
  const there = rows.length - twice;
  return [
    twice > 0 && tt("csv.twice", "In the file twice: {{n}}.", { n: twice }),
    there > 0 && tt("csv.there", "A card with this title is on the board already: {{n}}.", { n: there }),
  ]
    .filter(Boolean)
    .join(" ");
}

/** “A”, “B” and 3 more */
export function nameList(tt: TT, all: { name: string }[]): string {
  const shown = all.slice(0, 6).map((n) => `“${n.name}”`);
  const more = all.length - shown.length;
  return shown.join(", ") + (more > 0 ? ` ${tt("csv.andMore", "and {{count}} more", { count: more })}` : "");
}
