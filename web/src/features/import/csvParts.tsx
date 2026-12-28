// The parts of the "Import CSV" window: tables, ticks, lists of rows and the result.
import { useId, type ReactNode } from "react";
import { CircleAlertIcon, CircleCheckIcon, DownloadIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useText } from "@/features/v3/text";
import type { BoardDetail } from "@/lib/api";
import type { CardsAdded } from "@/lib/api-imports";
import { showDay } from "@/lib/calendar";
import { saveCsv } from "@/lib/csv";
import { formatDate, formatDateTime } from "@/lib/i18n";
import type { CardRow, Problem, Target } from "./csvCards";

const MOST_ROWS = 200;

/** A small table that scrolls sideways by itself, never the page. */
export function Table({ head, rows, label }: { head: string[]; rows: { key: number; cells: string[] }[]; label: string }) {
  return (
    <div className="min-w-0 overflow-x-auto rounded-lg border" tabIndex={0} role="region" aria-label={label}>
      <table className="w-full text-xs">
        <thead className="bg-muted/50">
          <tr>
            {head.map((h, i) => (
              <th key={i} scope="col" className="px-2 py-1.5 text-start font-medium whitespace-nowrap">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-t">
              {r.cells.map((c, i) => (
                <td key={i} className="max-w-56 truncate px-2 py-1.5" title={c.length > 30 ? c : undefined} dir="auto">
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export const Note = ({ children }: { children: ReactNode }) => (
  <p className="flex items-start gap-2 rounded-md bg-amber-500/10 px-3 py-2" data-testid="csv-note">
    <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
    {children}
  </p>
);

export function Tick({ checked, onChange, children, hint, testId }: { checked: boolean; onChange: (on: boolean) => void; children: ReactNode; hint: string; testId: string }) {
  const id = useId();
  return (
    <div className="grid gap-0.5">
      <label className="flex items-start gap-2 pointer-coarse:min-h-11">
        <input type="checkbox" className="mt-0.5 shrink-0" checked={checked} aria-describedby={id} onChange={(e) => onChange(e.target.checked)} data-testid={testId} />
        <span className="min-w-0 wrap-anywhere">{children}</span>
      </label>
      <p id={id} className="ps-5.5 text-xs text-muted-foreground">
        {hint}
      </p>
    </div>
  );
}

/** The first cards as they will be, with only the columns that are used. */
export function Cards({ rows, board, targets, columns }: { rows: CardRow[]; board: Pick<BoardDetail, "lists" | "labels" | "people" | "fields">; targets: Record<string, string>; columns: Target[] }) {
  const { t, tt, i18n } = useText();
  const listName = new Map(board.lists.map((l) => [l.id, l.title]));
  const labelName = new Map(board.labels?.map((l) => [l.id, l.name]));
  const personName = new Map(board.people?.map((p) => [p.id, p.display_name]));
  const named = (p: string | { name: string }, known: Map<string, string>) => (typeof p === "string" ? (known.get(p) ?? "") : `${p.name} (${tt("csv.new", "new")})`);
  const used = columns.filter((c) => c !== "skip" && c !== "title" && c !== "list");
  const cell = (r: CardRow, c: Target): string => {
    const i = r.input;
    switch (c) {
      case "description":
        return i.description;
      case "labels":
        return i.labels.map((l) => named(l, labelName)).join(", ");
      case "priority":
        return i.priority ? t(`priority.${["none", "low", "medium", "high", "urgent"][i.priority]}`) : "";
      case "assignees":
        return i.assignees.map((a) => personName.get(a) ?? "").join(", ");
      case "start":
        return !i.start_at ? "" : i.start_has_time ? formatDateTime(i.start_at) : formatDate(i.start_at);
      case "due":
        return i.due_at ? formatDateTime(i.due_at) : "";
      case "done":
        return i.done ? "✓" : "";
      default: {
        const field = board.fields?.find((f) => `field:${f.id}` === c);
        const v = field && i.fields[field.id];
        if (v === undefined) return "";
        if (field?.kind === "dropdown") return field.options.find((o) => o.id === v)?.label ?? "";
        if (field?.kind === "date") return /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? showDay(String(v), i18n.language) : formatDateTime(String(v));
        return typeof v === "boolean" ? (v ? "✓" : "") : String(v);
      }
    }
  };
  return (
    <div className="min-w-0" data-testid="csv-cards">
      <Table
        label={tt("csv.preview", "The first cards")}
        head={[targets["title"]!, targets["list"]!, ...used.map((c) => (c === "done" ? tt("csv.doneShort", "Completed") : (targets[c] ?? "").replace(/^[^:]+: /, "")))]}
        rows={rows.map((r) => ({ key: r.row, cells: [r.title, named(r.input.list, listName), ...used.map((c) => cell(r, c))] }))}
      />
    </div>
  );
}

/** "Row 5 · Prepare proposal", and what is the matter with it. */
export function Rows({ rows, of, words, label }: { rows: CardRow[]; of: (r: CardRow) => Problem[]; words: (p: Problem) => string; label: string }) {
  const { tt } = useText();
  return (
    <ul className="grid max-h-56 gap-1.5 overflow-y-auto text-xs" tabIndex={0} aria-label={label}>
      {rows.slice(0, MOST_ROWS).map((r) => (
        <li key={r.row} className="wrap-anywhere">
          <span className="font-medium">{tt("csv.row", "Row {{n}}", { n: r.row })}</span>
          {r.title && (
            <span className="text-muted-foreground" dir="auto">
              {" "}
              · {r.title.slice(0, 80)}
            </span>
          )}
          {of(r).map((p, i) => (
            <span key={i} className="block">
              {words(p)}
            </span>
          ))}
        </li>
      ))}
      {rows.length > MOST_ROWS && <li className="text-muted-foreground">{tt("csv.more", "and {{count}} more", { count: rows.length - MOST_ROWS })}</li>}
    </ul>
  );
}

export function Notes({ rows, words }: { rows: CardRow[]; words: (p: Problem) => string }) {
  const { tt } = useText();
  if (rows.length === 0) return null;
  const title = tt("csv.notes", "Added, but with something left out");
  return (
    <details data-testid="csv-notes">
      <summary className="cursor-pointer font-medium pointer-coarse:py-2">
        {title} ({rows.length})
      </summary>
      <div className="mt-2">
        <Rows rows={rows} of={(r) => r.notes} words={words} label={title} />
      </div>
    </details>
  );
}

export interface Finished {
  added: CardsAdded;
  /** These cards were there already: the answer to the first try was lost. */
  before: boolean;
  skipped: CardRow[];
  notes: CardRow[];
}

export function Result({ finished, words, sameWords }: { finished: Finished; words: (p: Problem) => string; sameWords: string }) {
  const { tt } = useText();
  const { added, before, skipped, notes } = finished;
  const people = notes.reduce((n, r) => n + r.notes.filter((p) => p.code === "unknown_person" || p.code === "several_people").length, 0);
  const others = notes.reduce((n, r) => n + r.notes.length, 0) - people;
  const review = skipped.length + people + others > 0;
  const parts = [tt("import.madeCards", "{{count}} cards were created", { one: "{{count}} card was created", count: added.cards })];
  if (added.lists > 0) parts.push(tt("csv.madeLists", "{{count}} new lists", { one: "{{count}} new list", count: added.lists }));
  if (added.labels > 0) parts.push(tt("csv.madeLabels", "{{count}} new labels", { one: "{{count}} new label", count: added.labels }));
  if (skipped.length > 0) parts.push(tt("csv.skippedRows", "{{count}} rows were skipped", { one: "{{count}} row was skipped", count: skipped.length }));
  if (people > 0) parts.push(tt("import.toReview", "{{count}} assignments need your review", { one: "{{count}} assignment needs your review", count: people }));
  if (others > 0) parts.push(tt("csv.leftOut", "{{count}} lists or labels weren't here", { one: "{{count}} list or label wasn't here", count: others }));

  const why = (r: CardRow) => (r.problems.length > 0 ? r.problems.map(words) : [sameWords]);
  const report = () =>
    saveCsv(tt("import.reportFile", "import-report.csv"), [
      [tt("csv.reportRow", "Row"), tt("csv.title", "Card title"), tt("csv.reportResult", "Result"), tt("import.reportDetail", "Detail")],
      ...skipped.flatMap((r) => why(r).map((w) => [r.row, r.title, tt("csv.reportSkipped", "skipped"), w])),
      ...notes.flatMap((r) => r.notes.map((p) => [r.row, r.title, tt("csv.reportAdded", "added"), words(p)])),
    ]);
  const skippedTitle = tt("csv.skippedTitle", "Rows that were skipped");

  return (
    <div className="grid gap-3" data-testid="csv-result">
      <p className="flex items-start gap-2 font-medium" data-testid="csv-sentence">
        {review ? (
          <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300" aria-hidden="true" />
        ) : (
          <CircleCheckIcon className="mt-0.5 size-4 shrink-0 text-emerald-800 dark:text-emerald-300" aria-hidden="true" />
        )}
        <span>
          {review ? tt("import.doneReview", "Import finished, with something to look at.") : tt("import.done", "Import completed.")} {parts.join(", ")}.
        </span>
      </p>
      {before && <p className="text-xs text-muted-foreground">{tt("csv.before", "The first try had worked already, so nothing was added twice.")}</p>}
      {skipped.length > 0 && (
        <details data-testid="csv-skipped">
          <summary className="cursor-pointer font-medium pointer-coarse:py-2">
            {skippedTitle} ({skipped.length})
          </summary>
          <div className="mt-2 grid gap-2">
            <Rows rows={skipped} of={(r) => (r.problems.length > 0 ? r.problems : [{ column: "skip", code: "same", value: "" }])} words={(p) => (p.code === "same" ? sameWords : words(p))} label={skippedTitle} />
            <p className="text-xs text-muted-foreground">
              {tt("csv.retry", "To add them after all, correct them in your spreadsheet and import a file with only these rows. Importing the whole file again adds the other cards a second time.")}
            </p>
          </div>
        </details>
      )}
      <Notes rows={notes} words={words} />
      {review && (
        <Button variant="outline" size="sm" className="justify-self-start pointer-coarse:h-11" onClick={report} data-testid="csv-report">
          <DownloadIcon aria-hidden="true" />
          {tt("import.report", "Download the list")}
        </Button>
      )}
    </div>
  );
}
