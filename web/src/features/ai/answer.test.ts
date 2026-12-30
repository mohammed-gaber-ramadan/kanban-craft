import { describe, expect, it } from "vitest";
import type { Source } from "@/lib/api-ai";
import { blocks, cardAddress, copied, named, pieces } from "./answer";

const card = (ref: string): Source => ({ ref, id: `id-${ref}`, board_id: "b", title: `Card ${ref}`, list: "To do", done: false });
const c1 = card("C1");
const c2 = card("C2");
const sources = new Map([
  ["C1", c1],
  ["C2", c2],
]);

describe("an answer", () => {
  it("links only the cards the server named", () => {
    expect(pieces("Do Paint [C1] first, not [C9].", sources)).toEqual([{ text: "Do Paint " }, { source: c1 }, { text: " first, not [C9]." }]);
    expect(pieces("Both [C1, C2]", sources)).toEqual([{ text: "Both " }, { source: c1 }, { source: c2 }]);
  });

  it("leaves everything it doesn't know as the text it is", () => {
    const nasty = "<img src=x onerror=alert(1)> [here](https://evil.example) javascript:alert(1) 2 ** 3 `x`";
    expect(pieces(nasty, sources)).toEqual([{ text: nasty }]);
    expect(blocks(nasty, sources)).toEqual([{ kind: "text", lines: [[{ text: nasty }]] }]);
  });

  it("shows bold as bold, also around a card", () => {
    expect(pieces("**Sign [C1]** is *late*", sources)).toEqual([{ text: "Sign ", bold: true }, { source: c1 }, { text: " is *late*" }]);
    // Half of it has arrived.
    expect(pieces("so **far", sources)).toEqual([{ text: "so **far" }]);
  });

  it("has headings, paragraphs and lists", () => {
    const b = blocks("### Today\nThree things:\n- one [C1]\n- two\n\n3. third\n4) fourth\n---\nThat is all.\nReally.", sources);
    expect(b.map((x) => [x.kind, "lines" in x && x.lines.length])).toEqual([
      ["heading", 1],
      ["text", 1],
      ["bullets", 2],
      ["numbers", 2],
      ["text", 2],
    ]);
    expect(b[3]).toMatchObject({ from: 3 });
    expect(blocks("", sources)).toEqual([]);
  });

  it("has tables, also uneven ones", () => {
    const [t, after] = blocks("| Who | Cards |\n|---|:--:|\n| Ana | 3 [C2] |\n| Bo |\nDone.", sources);
    expect(t).toEqual({
      kind: "table",
      head: [[{ text: "Who" }], [{ text: "Cards" }]],
      rows: [
        [[{ text: "Ana" }], [{ text: "3 " }, { source: c2 }]],
        [[{ text: "Bo" }], []],
      ],
    });
    expect(after).toMatchObject({ kind: "text" });
    // A line with a bar isn't one.
    expect(blocks("| only this", sources)[0]).toMatchObject({ kind: "text" });
  });

  it("names each card once", () => {
    expect(named("[C2] and **[C1]** and [C2]", sources)).toEqual([c2, c1]);
    expect(cardAddress("w", c1)).toBe("/w/w/b/b/c/id-C1");
  });

  it("is copied without marks", () => {
    expect(copied("### Today\n- **Sign** [C1] is late\n")).toBe("Today\n- Sign is late");
  });
});
