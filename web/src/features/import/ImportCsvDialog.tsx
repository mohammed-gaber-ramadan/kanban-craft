// "Import CSV" in the board menu: cards from a spreadsheet. Choose a file, say
// what its columns are, look at what comes of it, then add. The file itself is
// read here in the browser; only the finished cards are sent.
import { HelpLink } from "@/features/help/HelpLink";
import "@/lib/i18n-extra";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { DownloadIcon, LoaderIcon } from "lucide-react";
import { errorMessage } from "@/app/errors";
import { keys } from "@/app/queries";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { SelectField, type SelectOption } from "@/components/ui/select";
import { useText } from "@/features/v3/text";
import type { BoardDetail } from "@/lib/api";
import { cardImports, type CardImportCheck } from "@/lib/api-imports";
import { decodeCsv, parseCsv, saveCsv, type Csv, type CsvProblem } from "@/lib/csv";
import { formatLocale } from "@/lib/dates";
import { PRIORITY_KEY } from "@/lib/priority";
import { FileDrop } from "./FileDrop";
import { chooseColumn, dateOrder, guessColumns, MAX_ROWS, readRows, toImport, unknownNames, type DateOrder, type Problem, type Settings, type Target } from "./csvCards";
import { Cards, Note, Notes, Result, Rows, Table, Tick, type Finished } from "./csvParts";
import { dateChoices, fileProblem, nameList, problemWords, requestProblem, sameHint } from "./csvText";
import { codeOf } from "./importText";
import { startOf } from "./startOf";

const MOST_BYTES = 20 * 1024 * 1024;
const SHOWN = 8;

const SAMPLE = [
  ["Title", "Description", "List", "Priority", "Due Date"],
  ["Prepare proposal", "Review customer requirements", "To Do", "High", "2027-01-15"],
  ["Review design", "Approve latest screens", "In Progress", "Medium", "2027-01-20"],
];

interface Chosen {
  /** One id for one chosen file: sending it again never adds the cards twice. */
  id: string;
  name: string;
  csv: Csv;
}
type Step = "choose" | "match" | "look" | "done";

interface Props {
  workspaceId: string;
  board: BoardDetail;
  /** Prepared by an AI client, maybe with the file and a list. */
  handoff?: { id: string; file?: File; list: string | null };
  onClose: () => void;
  /** Where "Show the board" goes when the board isn't behind this window. */
  onOpenBoard?: () => void;
}

export default function ImportCsvDialog({ workspaceId, board, handoff, onClose, onOpenBoard }: Props) {
  const { t, tt, i18n } = useText();
  const ids = useId();
  const qc = useQueryClient();
  const locale = formatLocale(i18n.language) ?? "en";
  const [step, setStep] = useState<Step>("choose");
  const [file, setFile] = useState<Chosen | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [server, setServer] = useState<CardImportCheck | null>(null);
  const [skipBad, setSkipBad] = useState(false);
  const [skipSame, setSkipSame] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [finished, setFinished] = useState<Finished | null>(null);

  // The button that led to a step is gone with the step before it.
  const body = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (!first.current) startOf(body.current);
    first.current = false;
  }, [step]);

  // The board as it was when the file was chosen: its new cards aren't "duplicates".
  const [context, setContext] = useState({ board, locale, priorities: [] as string[] });
  const fields = context.board.fields ?? [];
  const order = useMemo(() => (file && settings ? dateOrder(file.csv, settings.columns, context.board.fields ?? []) : null), [file, settings, context]);
  const dates = order?.order === "dmy" || order?.order === "mdy" ? order.order : (settings?.dates ?? null);
  const rows = useMemo(() => (file && settings ? readRows(file.csv, { ...settings, dates }, context) : []), [file, settings, dates, context]);
  // What only the server knows, such as someone who has just left the board.
  const checked = useMemo(() => {
    if (!server?.errors.length) return rows;
    const by = new Map<number, Problem[]>();
    for (const e of server.errors) by.set(e.row, [...(by.get(e.row) ?? []), { column: "skip", code: e.code, value: "" }]);
    return rows.map((r) => (by.has(r.row) && r.problems.length === 0 ? { ...r, problems: by.get(r.row)! } : r));
  }, [rows, server]);

  const bad = checked.filter((r) => r.problems.length > 0);
  const fine = checked.filter((r) => r.problems.length === 0);
  const same = fine.filter((r) => r.duplicate);
  const going = skipSame ? fine.filter((r) => !r.duplicate) : fine;

  const targets: Record<string, string> = {
    skip: tt("csv.skip", "Don't import"),
    title: tt("csv.title", "Card title"),
    description: tt("csv.description", "Description"),
    list: tt("csv.list", "List"),
    labels: tt("csv.labels", "Labels"),
    priority: tt("csv.priority", "Priority"),
    assignees: tt("csv.assignees", "Assignees"),
    start: tt("csv.start", "Start date"),
    due: tt("csv.due", "Due date"),
    done: tt("csv.done", "Completed (yes or no)"),
    ...Object.fromEntries(fields.map((f) => [`field:${f.id}`, tt("csv.field", "Field: {{name}}", { name: f.name })])),
  };
  const targetOptions: SelectOption[] = Object.entries(targets).map(([value, label]) => ({ value, label }));

  async function choose(chosen: File) {
    setProblem(null);
    if (chosen.size > MOST_BYTES) return setProblem(tt("csv.tooBig", "This file is too large. Split it into files of up to 5,000 rows."));
    let read: Csv | { problem: CsvProblem };
    try {
      const text = decodeCsv(new Uint8Array(await chosen.arrayBuffer()));
      read = "problem" in text ? text : parseCsv(text.text);
    } catch {
      return setProblem(tt("csv.unreadable", "The file can't be read. Is it still open in another program?"));
    }
    if ("problem" in read) return setProblem(fileProblem(tt, read.problem));
    if (read.rows.length > MAX_ROWS) return setProblem(tt("csv.tooMany", "This file has {{count}} rows. One import takes up to 5,000: split the file.", { count: read.rows.length }));
    if (board.lists.length === 0) return setProblem(tt("csv.noList", "This board has no list yet. Add one, then try again."));
    setContext({ board, locale, priorities: PRIORITY_KEY.map((k) => t(`priority.${k}`)) });
    setFile({ id: crypto.randomUUID(), name: chosen.name, csv: read });
    setSettings({ columns: guessColumns(read.header, board.fields ?? []), defaultList: (board.lists.find((l) => l.id === handoff?.list) ?? board.lists[0]!).id, createLists: false, createLabels: false, dates: null });
    setServer(null);
    setSkipBad(false);
    setSkipSame(false);
    setStep("match");
  }

  // A file that came with the request is read as if it had been chosen here.
  const given = useRef(handoff?.file);
  useEffect(() => {
    const f = given.current;
    given.current = undefined;
    if (f) void choose(f);
    // Once, when the window opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function look() {
    setBusy(true);
    setProblem(null);
    setServer(null);
    setSkipBad(false);
    const ready = rows.filter((r) => r.problems.length === 0);
    try {
      if (ready.length > 0) setServer((await cardImports.check(workspaceId, board.id, toImport(file!.id, file!.name, ready), handoff?.id)).check ?? null);
      setStep("look");
    } catch (err) {
      setProblem(requestProblem(tt, codeOf(err)) ?? errorMessage(t, err));
    } finally {
      setBusy(false);
    }
  }

  async function add() {
    setBusy(true);
    setProblem(null);
    const sent = toImport(file!.id, file!.name, going);
    try {
      const r = await cardImports.add(workspaceId, board.id, sent, handoff?.id);
      const left = new Set(going.map((g) => g.row));
      setFinished({ added: r.result, before: r.before, skipped: checked.filter((c) => !left.has(c.row)), notes: going.filter((g) => g.notes.length > 0) });
      setStep("done");
      void qc.invalidateQueries({ queryKey: keys.board(workspaceId, board.id) });
    } catch (err) {
      if (codeOf(err) === "import_rows_changed") {
        setSkipBad(false);
        try {
          setServer((await cardImports.check(workspaceId, board.id, sent, handoff?.id)).check ?? null);
        } catch {
          // Said below; the next try checks again.
        }
        setProblem(tt("csv.changed", "The board changed meanwhile, so nothing was added. Look at the rows with problems again."));
      } else setProblem(requestProblem(tt, codeOf(err)) ?? errorMessage(t, err));
    } finally {
      setBusy(false);
    }
  }

  const set = (part: Partial<Settings>) => setSettings((s) => ({ ...s!, ...part }));
  // What the board doesn't have, whether or not it is to be added.
  const missing = useMemo(() => {
    const bare = file && settings && step === "match" ? readRows(file.csv, { ...settings, dates, createLists: false, createLabels: false }, context) : [];
    return { lists: unknownNames(bare, "unknown_list"), labels: unknownNames(bare, "unknown_label") };
  }, [file, settings, dates, context, step]);
  const needsDates = order?.order === "ask" && !settings?.dates;
  const titled = settings?.columns.includes("title");
  const words = (p: Problem) => problemWords(tt, p, targets);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl" data-testid="import-csv-dialog">
        <DialogHeader>
          <DialogTitle>{tt("csv.heading", "Import CSV")}</DialogTitle>
          <DialogDescription>{tt("csv.intro", "Add cards to “{{board}}” from a spreadsheet file. Cards that are there already don't change.", { board: board.title })}</DialogDescription>
          <HelpLink to="import-csv" about={tt("csv.heading", "Import CSV")} className="-ms-2.5 w-fit" />
        </DialogHeader>
        <div ref={body} tabIndex={-1} className="grid min-w-0 gap-4 text-sm outline-none" data-testid="csv-step" data-step={step}>
          {step === "choose" && (
            <>
              <FileDrop accept=".csv,text/csv" label={tt("csv.choose", "Choose CSV file")} hint={tt("csv.chooseHint", "or drop it here")} onFile={(f) => void choose(f)} testId="csv-file" />
              <div className="grid min-w-0 gap-2">
                <p>{tt("csv.shape", "The first row names the columns, and each row below becomes a card. Only a title is needed:")}</p>
                <Table head={SAMPLE[0]!} rows={SAMPLE.slice(1).map((cells, i) => ({ key: i, cells }))} label={tt("csv.example", "Example")} />
                <Button variant="outline" size="sm" className="justify-self-start pointer-coarse:h-11" onClick={() => saveCsv("kanban-craft-example.csv", SAMPLE)} data-testid="csv-sample">
                  <DownloadIcon aria-hidden="true" />
                  {tt("csv.sample", "Download this example")}
                </Button>
              </div>
            </>
          )}

          {step === "match" && file && settings && (
            <form
              className="grid gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                void look();
              }}
            >
              <p className="wrap-anywhere">{tt("csv.found", "{{file}}: {{count}} rows. What is in each column?", { one: "{{file}}: {{count}} row. What is in each column?", file: file.name, count: file.csv.rows.length })}</p>
              <ul className="grid gap-2" data-testid="csv-columns">
                {file.csv.header.map((h, i) => {
                  const example = file.csv.rows.find((r) => r.cells[i]?.trim())?.cells[i]?.trim();
                  return (
                    <li key={i} className="grid items-center gap-x-3 gap-y-1 rounded-lg border p-2 sm:grid-cols-[1fr_14rem]">
                      <div className="min-w-0">
                        <Label htmlFor={`${ids}-c${i}`} className="block truncate font-medium" dir="auto">
                          {h || tt("csv.unnamed", "Column {{n}}", { n: i + 1 })}
                        </Label>
                        <p className="truncate text-xs text-muted-foreground" dir="auto">
                          {example ?? tt("csv.emptyColumn", "empty")}
                        </p>
                      </div>
                      <SelectField id={`${ids}-c${i}`} value={settings.columns[i] ?? "skip"} options={targetOptions} onValueChange={(v) => set({ columns: chooseColumn(settings.columns, i, v as Target) })} className="w-full" data-testid={`csv-column-${i}`} />
                    </li>
                  );
                })}
              </ul>
              {!titled && <Note>{tt("csv.needsTitle", "Choose which column holds the card title.")}</Note>}
              <div className="grid gap-1.5">
                <Label htmlFor={`${ids}-list`}>{settings.columns.includes("list") ? tt("csv.listOtherwise", "List for rows without one") : tt("csv.listAll", "List for the new cards")}</Label>
                <SelectField id={`${ids}-list`} value={settings.defaultList} options={context.board.lists.map((l) => ({ value: l.id, label: l.title }))} onValueChange={(defaultList) => set({ defaultList })} className="w-full sm:w-72" data-testid="csv-default-list" />
              </div>
              {missing.lists.length > 0 && (
                <Tick checked={settings.createLists} onChange={(createLists) => set({ createLists })} testId="csv-create-lists" hint={tt("csv.listsOtherwise", "Otherwise their cards go to the list above.")}>
                  {tt("csv.createLists", "Also add the lists this board doesn't have: {{names}}", { names: nameList(tt, missing.lists) })}
                </Tick>
              )}
              {missing.labels.length > 0 && (
                <Tick checked={settings.createLabels} onChange={(createLabels) => set({ createLabels })} testId="csv-create-labels" hint={tt("csv.labelsOtherwise", "Otherwise the cards come in without them.")}>
                  {tt("csv.createLabels", "Also add the labels this board doesn't have: {{names}}", { names: nameList(tt, missing.labels) })}
                </Tick>
              )}
              {order?.order === "ask" && (
                <div className="grid gap-1.5">
                  <Label htmlFor={`${ids}-dates`}>{tt("csv.datesQuestion", "What is {{date}} in this file?", { date: order.example })}</Label>
                  <SelectField
                    id={`${ids}-dates`}
                    value={settings.dates ?? ""}
                    placeholder={tt("csv.datesChoose", "Choose…")}
                    options={dateChoices(tt, order.example, locale)}
                    onValueChange={(v) => set({ dates: v as DateOrder })}
                    className="w-full sm:w-72"
                    data-testid="csv-dates"
                  />
                  <p className="text-xs text-muted-foreground">{tt("csv.datesHint", "Dates like this can be read in two ways, so nothing is guessed.")}</p>
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <Button type="submit" className="h-10" disabled={!titled || needsDates || busy} aria-busy={busy} data-testid="csv-look">
                  {tt("csv.look", "Preview cards")}
                </Button>
                <Button type="button" variant="ghost" className="h-10" onClick={() => setStep("choose")}>
                  {tt("csv.otherFile", "Choose another file")}
                </Button>
              </div>
            </form>
          )}

          {step === "look" && settings && (
            <>
              <p className="font-medium" data-testid="csv-counts">
                {tt("csv.ready", "{{count}} cards are ready", { one: "{{count}} card is ready", count: going.length })}
                {bad.length > 0 && `, ${tt("csv.withProblems", "{{count}} rows have a problem", { one: "{{count}} row has a problem", count: bad.length })}`}.
              </p>
              {fine.length > 0 && <Cards rows={going.slice(0, SHOWN)} board={context.board} targets={targets} columns={settings.columns} />}
              {going.length > SHOWN && <p className="text-xs text-muted-foreground">{tt("csv.more", "and {{count}} more", { count: going.length - SHOWN })}</p>}
              {bad.length > 0 && (
                <section className="grid gap-2 rounded-lg border border-destructive/40 p-3" data-testid="csv-bad">
                  <h3 className="font-medium">{tt("csv.badTitle", "Rows that can't be added as they are")}</h3>
                  <Rows rows={bad} of={(r) => r.problems} words={words} label={tt("csv.badTitle", "Rows that can't be added as they are")} />
                  <Tick checked={skipBad} onChange={setSkipBad} testId="csv-skip-bad" hint={tt("csv.skipBadHint", "Or correct them in your spreadsheet and choose the file again.")}>
                    {tt("csv.skipBad", "Leave out these {{count}} rows", { one: "Leave out this row", count: bad.length })}
                  </Tick>
                </section>
              )}
              {same.length > 0 && (
                <Tick checked={skipSame} onChange={setSkipSame} testId="csv-skip-same" hint={sameHint(tt, same)}>
                  {tt("csv.skipSame", "Leave out {{count}} rows that look like duplicates", { one: "Leave out {{count}} row that looks like a duplicate", count: same.length })}
                </Tick>
              )}
              <Notes rows={going.filter((r) => r.notes.length > 0)} words={words} />
              <div className="flex flex-wrap gap-2">
                <Button className="h-10" disabled={busy || going.length === 0 || (bad.length > 0 && !skipBad)} aria-busy={busy} onClick={() => void add()} data-testid="csv-add">
                  {busy && <LoaderIcon className="motion-safe:animate-spin" aria-hidden="true" />}
                  {tt("csv.add", "Import {{count}} cards", { one: "Import {{count}} card", count: going.length })}
                </Button>
                <Button variant="ghost" className="h-10" disabled={busy} onClick={() => setStep("match")} data-testid="csv-back">
                  {tt("csv.back", "Back")}
                </Button>
                <Button variant="ghost" className="h-10" disabled={busy} onClick={onClose}>
                  {t("card.cancel")}
                </Button>
              </div>
            </>
          )}

          {step === "done" && finished && (
            <>
              <Result finished={finished} words={words} sameWords={tt("csv.p.same", "Looks like a duplicate.")} />
              <div className="flex flex-wrap gap-2">
                <Button className="h-10" onClick={onOpenBoard ?? onClose} data-testid="csv-close">
                  {tt("csv.open", "Show the board")}
                </Button>
                {!handoff && (
                  <Button
                    variant="ghost"
                    className="h-10"
                    onClick={() => {
                      setFile(null);
                      setFinished(null);
                      setStep("choose");
                    }}
                  >
                    {tt("csv.another", "Import another file")}
                  </Button>
                )}
              </div>
            </>
          )}

          <div aria-live="polite">
            {busy && <p className="sr-only">{tt("csv.working", "One moment…")}</p>}
            {problem && (
              <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-red-800 dark:text-red-200" data-testid="csv-problem">
                {problem}
              </p>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
