// CSV as spreadsheets write it (RFC 4180, and what Excel does differently):
// reading a chosen file, and writing one that is safe to open in a spreadsheet.

export type Delimiter = "," | ";" | "\t";
export type CsvProblem = "spreadsheet" | "not_text" | "not_utf8" | "open_quote" | "empty";

export interface CsvRow {
  /** Its row in a spreadsheet: the first line is row 1. */
  row: number;
  cells: string[];
}
export interface Csv {
  delimiter: Delimiter;
  header: string[];
  rows: CsvRow[];
}

/** The text of a file, or why it can't be read. Never guesses another encoding. */
export function decodeCsv(bytes: Uint8Array): { text: string } | { problem: CsvProblem } {
  // An .xlsx file is a ZIP file, an .xls file an OLE one.
  if ((bytes[0] === 0x50 && bytes[1] === 0x4b) || (bytes[0] === 0xd0 && bytes[1] === 0xcf)) return { problem: "spreadsheet" };
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) return { problem: "not_utf8" };
  if (bytes.includes(0)) return { problem: "not_text" };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { problem: "not_utf8" };
  }
}

/** The records of a text; `null` when a quote is never closed. */
function records(text: string, delimiter: Delimiter, most = Infinity): string[][] | null {
  const out: string[][] = [];
  let cells: string[] = [];
  let i = 0;
  const n = text.length;
  while (i <= n && out.length < most) {
    let cell = "";
    if (text[i] === '"') {
      i++;
      for (;;) {
        const q = text.indexOf('"', i);
        if (q < 0) return null;
        cell += text.slice(i, q);
        i = q + 1;
        if (text[i] !== '"') break;
        cell += '"';
        i++;
      }
    }
    // Unquoted text, or what (wrongly) follows a closing quote.
    const start = i;
    while (i < n && text[i] !== delimiter && text[i] !== "\n" && text[i] !== "\r") i++;
    cell += text.slice(start, i);
    cells.push(cell);
    if (text[i] === delimiter) {
      i++;
      continue;
    }
    out.push(cells);
    cells = [];
    if (i >= n) break;
    i += text[i] === "\r" && text[i + 1] === "\n" ? 2 : 1;
    if (i >= n) break;
  }
  return out;
}

const blank = (cells: string[]) => cells.every((c) => c.trim() === "");

/** The separator that splits the first lines into the most columns, evenly. */
function delimiterOf(text: string): Delimiter {
  let best: Delimiter = ",";
  let score = 0;
  for (const d of [",", ";", "\t"] as const) {
    const first = (records(text, d, 10) ?? []).filter((r) => !blank(r));
    const width = first[0]?.length ?? 0;
    const even = first.filter((r) => r.length === width).length / Math.max(1, first.length);
    const s = width > 1 ? width * even : 0;
    if (s > score) [best, score] = [d, s];
  }
  return best;
}

export function parseCsv(input: string): Csv | { problem: CsvProblem } {
  let text = input.replace(/^\uFEFF/, "");
  // Excel's own hint, "sep=;", stands above the first row.
  const sep = /^sep=([,;\t])\r?\n/i.exec(text);
  if (sep) text = text.slice(sep[0].length);
  const delimiter = (sep?.[1] as Delimiter | undefined) ?? delimiterOf(text);
  const all = records(text, delimiter);
  if (!all) return { problem: "open_quote" };
  const rows = all.map((cells, i) => ({ row: i + 1 + (sep ? 1 : 0), cells })).filter((r) => !blank(r.cells));
  const head = rows.shift();
  if (!head || rows.length === 0) return { problem: "empty" };
  return { delimiter, header: head.cells.map((c) => c.trim()), rows };
}

/** A spreadsheet runs a cell that starts like this as a formula. */
const FORMULA = /^\s*[=+\-@\t\r]/;
const NUMBER = /^-?\d+([.,]\d+)?$/;

/** A cell that is only ever shown, whatever someone wrote into it. */
export const safeCell = (v: string) => (FORMULA.test(v) && !NUMBER.test(v) ? `'${v}` : v);

export function toCsv(rows: (string | number)[][]): string {
  const cell = (v: string | number) => {
    const s = safeCell(String(v));
    return /[",;\r\n\t]|^\s|\s$/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  // With a byte-order mark, so that Excel reads it as UTF-8.
  return `\uFEFF${rows.map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`;
}

export function saveCsv(name: string, rows: (string | number)[][]) {
  const link = document.createElement("a");
  const address = URL.createObjectURL(new Blob([toCsv(rows)], { type: "text/csv;charset=utf-8" }));
  link.href = address;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(address), 10_000);
}
