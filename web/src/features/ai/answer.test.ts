import { describe, expect, it } from "vitest";
import type { Source } from "@/lib/api-ai";
import { addressOf, blocks, cardAddress, copied, named, pieces } from "./answer";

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

  it("names boards, workspaces and checklist items across workspaces", () => {
    const at = (s: Partial<Source> & { ref: string }): Source => ({ ...card(s.ref), ...s });
    const board = at({ ref: "B1", kind: "board", id: "web", workspace_id: "pd" });
    const space = at({ ref: "W1", kind: "workspace", id: "ops" });
    const item = at({ ref: "I1", kind: "item", id: "card-7", board_id: "web", workspace_id: "pd" });
    const all = new Map([board, space, item].map((s) => [s.ref, s]));
    expect(named("See [B1, I1] in [W1], not [B9] or [W2].", all)).toEqual([board, item, space]);
    expect(pieces("only [B9]", all)).toEqual([{ text: "only [B9]" }]);
    // Each leads to its own workspace, not to the one that happens to be open.
    expect([board, space, item].map((s) => addressOf("open", s))).toEqual(["/w/pd/b/web", "/w/ops", "/w/pd/b/web/c/card-7"]);
    expect(copied("Website [B1]: late [I1; W1].")).toBe("Website: late.");
  });
});
