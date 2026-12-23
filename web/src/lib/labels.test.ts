import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { contrast, LABEL_COLORS, labelColor } from "./labels";
import { dueState, fromLocalParts, localParts } from "./dates";
import en from "@/locales/en/common.json";

describe("label colours", () => {
  it("match the database and server list", () => {
    const sql = readFileSync(resolve(__dirname, "../../../migrations/20261223000005_card_essentials_collaboration.sql"), "utf8");
    const list = sql.split("check (color in (")[1]!.split("))")[0]!;
    const ids = list.split(",").map((v) => v.trim().replace(/'/g, "")).filter(Boolean);
    expect(LABEL_COLORS.map((c) => c.id)).toEqual(ids);
  });

  it("have readable text (WCAG AA, 4.5:1) and a name", () => {
    for (const c of LABEL_COLORS) {
      expect(contrast(c.bg, c.fg), c.id).toBeGreaterThanOrEqual(4.5);
      expect((en.labels.color as Record<string, string>)[c.id], c.id).toBeTruthy();
    }
    expect(labelColor("nope").id).toBe("gray-light");
  });
});

describe("due dates", () => {
  const now = Date.parse("2027-03-10T12:00:00Z");
  it("states use colour and text", () => {
    expect(dueState(null, false, now)).toBeNull();
    expect(dueState("2027-03-09T12:00:00Z", false, now)).toBe("overdue");
    expect(dueState("2027-03-09T12:00:00Z", true, now)).toBe("complete");
    expect(dueState("2027-03-10T20:00:00Z", false, now)).toBe("soon");
    expect(dueState("2027-03-20T20:00:00Z", false, now)).toBe("later");
  });

  it("round-trips local date and time inputs", () => {
    const iso = fromLocalParts("2027-01-05", "09:30")!;
    expect(localParts(iso)).toEqual({ date: "2027-01-05", time: "09:30" });
    expect(fromLocalParts("", "09:30")).toBeNull();
  });
});
