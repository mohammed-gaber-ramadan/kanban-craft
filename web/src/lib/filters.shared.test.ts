// The same examples the server is tested with (crates/tc-http/src/board_filter.rs):
// an assistant that applies a saved filter must find the cards the board shows.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Card, CustomField } from "./api";
import { setFormats } from "./dates";
import cases from "./filter-cases.json";
import { filterQuery, matchCard, parseView, sortCards, type SortKey } from "./filters";

const cards = cases.cards as unknown as Card[];
const fields = cases.fields as unknown as CustomField[];

describe("filters shared with the server", () => {
  beforeAll(() => setFormats({ time_zone: "UTC" }));
  afterAll(() => setFormats(null));

  it.each(cases.filters)("shows the same cards for %j", (c) => {
    const f = parseView(c.query);
    const ctx = {
      me: cases.me,
      now: new Date(cases.now),
      textMatches: new Set(cases.text_matches),
      fields,
      dependencies: (c as { dependencies?: boolean }).dependencies !== false,
    };
    expect(cards.filter((x) => matchCard(x, f, ctx)).map((x) => x.title)).toEqual(c.cards);
    expect(filterQuery(f)).toBe((c as { saved?: string }).saved ?? c.query);
  });

  it.each(cases.sorts)("sorts the same way: %j", (c) => {
    expect(sortCards(cards, c.sort as SortKey, fields).map((x) => x.title)).toEqual(c.cards);
  });
});
