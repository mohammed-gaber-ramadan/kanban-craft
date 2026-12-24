import { describe, expect, it } from "vitest";
import { isValidElement, type ReactElement } from "react";
import type { BoardDetail, Card, CustomField } from "@/lib/api";
import { inFieldOrder } from "./fieldFormat";
import { makeExtras } from "./tileExtras";

const field = (n: number, name: string, position: string): CustomField =>
  ({ id: `0190f0a0-0000-7000-8000-00000000000${n}`, name, position, kind: "text", options: [], show_on_card: true }) as unknown as CustomField;

// Mixed-case keys (`V` before `k` bytewise, the other way round in English) and one shared key.
const EXPECTED = ["Upper V", "Upper Z", "Lower a", "Older twin", "Newer twin"];
const shuffled = [
  field(5, "Newer twin", "k"),
  field(3, "Lower a", "a"),
  field(1, "Older twin", "k"),
  field(4, "Upper Z", "Z"),
  field(2, "Upper V", "V"),
];

describe("custom field order", () => {
  it("sorts by position key bytewise, then by id, whatever order the fields arrive in", () => {
    expect(inFieldOrder(shuffled).map((f) => f.name)).toEqual(EXPECTED);
    expect(inFieldOrder([...shuffled].reverse()).map((f) => f.name)).toEqual(EXPECTED);
    expect(shuffled[0]!.name).toBe("Newer twin"); // the board's own data is left alone
    expect(inFieldOrder(undefined)).toEqual([]);
  });

  it("puts card badges in the same order", () => {
    const values = Object.fromEntries(shuffled.map((f) => [f.id, "x"]));
    const extras = makeExtras({ fields: shuffled } as unknown as BoardDetail, (key) => key);
    const titles: string[] = [];
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!isValidElement(node)) return;
      const props = (node as ReactElement<Record<string, unknown>>).props;
      if (props["data-testid"] === "tile-field") titles.push(String(props.title));
      else walk(props.children);
    };
    walk(extras.tile({ id: "c", fields: values } as unknown as Card));
    expect(titles).toEqual(EXPECTED.map((n) => `${n}: x`));
  });
});
