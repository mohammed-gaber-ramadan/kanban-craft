import { describe, expect, it } from "vitest";
import type { TT } from "@/features/v3/text";
import { EVERYTHING } from "@/lib/api-ai";
import i18n from "@/lib/i18n";
import { anOverview } from "./work.fixture";
import { dueText, reasonsText, reasonText, scopeText } from "./words";

const tt: TT = (key, text, { one, ...opts } = {}) => i18n.t(`v3.${key}`, { defaultValue: text, ...(one ? { defaultValue_one: one } : {}), ...opts }) as string;
const { places } = anOverview();

describe("words for work", () => {
  it("says how late or soon something is", () => {
    const said = [dueText(tt, -1, true), dueText(tt, -3, true), dueText(tt, 0, true), dueText(tt, 0), dueText(tt, 1), dueText(tt, 5), dueText(tt, null)];
    expect(said).toEqual(["1 day overdue", "3 days overdue", "Overdue since today", "Due today", "Due tomorrow", "Due in 5 days", ""]);
  });

  it("explains each reason the server gives, and nothing it doesn't know", () => {
    for (const code of ["overdue_important", "overdue", "blocked_soon", "blocked", "unassigned_important", "deadline_conflicts", "quiet_days"]) {
      expect(reasonText(tt, { code, count: 2 }), code).toMatch(/2/);
    }
    const reasons = [
      { code: "blocked_soon", count: 1 },
      { code: "blocked", count: 2 },
      { code: "new_rule", count: 9 },
    ];
    expect(reasonsText(tt, reasons)).toBe("2 blocked (1 of them due within 7 days or late)");
    expect(reasonsText(tt, [])).toBe("");
  });

  it("names a choice: by name when it is one, by number when it is more", () => {
    const of = (s: Partial<typeof EVERYTHING>) => scopeText(tt, { ...EVERYTHING, ...s }, places);
    expect(of({})).toBe("Everything I can open");
    expect(of({ mine: true })).toBe("My work");
    expect(of({ workspaces: ["w2"] })).toBe("Marketing");
    expect(of({ boards: ["web"], mine: true })).toBe("My work in Website Redesign");
    expect(of({ workspaces: ["w1"], boards: ["camp"] })).toBe("1 workspace + 1 board");
    expect(of({ boards: ["web", "camp"], due: "overdue", priority: 4, blocked: true })).toBe("2 boards · Overdue · Urgent · Blocked");
    // One that isn't there any more isn't named.
    expect(of({ boards: ["gone"] })).toBe("1 board");
  });
});
