import { describe, expect, it } from "vitest";
import { decodeCsv, parseCsv, toCsv, type Csv } from "./csv";

const read = (text: string) => parseCsv(text) as Csv;
const bytes = (text: string) => new TextEncoder().encode(text);

describe("reading CSV", () => {
  it("reads quotes, embedded commas, line breaks and empty cells", () => {
    const csv = read('Title,Description,List\r\n"Call, then write","First line\nSecond ""quoted"" line",To Do\r\nPlain,,\r\n');
    expect(csv.delimiter).toBe(",");
    expect(csv.header).toEqual(["Title", "Description", "List"]);
    expect(csv.rows).toEqual([
      { row: 2, cells: ["Call, then write", 'First line\nSecond "quoted" line', "To Do"] },
      { row: 3, cells: ["Plain", "", ""] },
    ]);
  });

  it("finds semicolons and tabs, also when texts hold commas", () => {
    expect(read("Title;Notes\nA;one, two, three\nB;four, five\n").delimiter).toBe(";");
    expect(read("Title\tNotes\nA\tx\n").rows[0]!.cells).toEqual(["A", "x"]);
    expect(read('sep=;\r\nTitle;Notes\r\n"A;B";x\r\n').rows).toEqual([{ row: 3, cells: ["A;B", "x"] }]);
    expect(read("Title\nOnly one column\n").rows[0]!.cells).toEqual(["Only one column"]);
  });

  it("counts rows as a spreadsheet does, blank ones included", () => {
    const csv = read("Title,Notes\n\nA,x\n,\nB,\"1\n2\"\nC,y");
    expect(csv.rows.map((r) => [r.row, r.cells[0]])).toEqual([
      [3, "A"],
      [5, "B"],
      [6, "C"],
    ]);
  });

  it("reads UTF-8 with and without its mark, in any script", () => {
    for (const mark of ["", "\uFEFF"]) {
      const text = decodeCsv(bytes(`${mark}Title\nمراجعة التصميم ✓ Größe 日本語\n`));
      expect("text" in text && read(text.text)).toMatchObject({ header: ["Title"], rows: [{ cells: ["مراجعة التصميم ✓ Größe 日本語"] }] });
    }
  });

  it("says why a file can't be read instead of guessing", () => {
    expect(decodeCsv(new Uint8Array([0x50, 0x4b, 3, 4]))).toEqual({ problem: "spreadsheet" });
    expect(decodeCsv(new Uint8Array([0xff, 0xfe, 0x41, 0]))).toEqual({ problem: "not_utf8" });
    expect(decodeCsv(new Uint8Array([0x47, 0x72, 0xf6, 0xdf, 0x65]))).toEqual({ problem: "not_utf8" });
    expect(decodeCsv(new Uint8Array([0x41, 0, 0x42]))).toEqual({ problem: "not_text" });
    expect(parseCsv('Title\n"never closed')).toEqual({ problem: "open_quote" });
    expect(parseCsv("Title,List\n")).toEqual({ problem: "empty" });
    expect(parseCsv("")).toEqual({ problem: "empty" });
  });

  it("reads a large file quickly", () => {
    const text = `Title,Notes\n${"\"A, b\",\"line\nline\"\n".repeat(50_000)}`;
    const at = performance.now();
    expect(read(text).rows).toHaveLength(50_000);
    expect(performance.now() - at).toBeLessThan(2000);
  });
});

describe("writing CSV", () => {
  it("never lets a spreadsheet run what someone wrote", () => {
    const text = toCsv([["=1+1", "+cmd", "-x", "@SUM(A1)", "\t=1", " =1", "-12.5", "Plain"]]);
    expect(read(text + "x\n").header).toEqual(["'=1+1", "'+cmd", "'-x", "'@SUM(A1)", "'\t=1", "' =1", "-12.5", "Plain"]);
  });

  it("comes back as it was written", () => {
    const row = ["a,b", 'say "hi"', "two\nlines", "x;y", "Größe"];
    expect(read(toCsv([["1", "2", "3", "4", "5"], row])).rows[0]!.cells).toEqual(row);
  });
});
