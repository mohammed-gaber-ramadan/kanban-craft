import { describe, expect, it } from "vitest";
import type { TT } from "@/features/v3/text";
import { EVERYTHING } from "@/lib/api-ai";
import i18n from "@/lib/i18n";
import { asText, OWN, PLAIN_REPORTS, write, type PlainReport } from "./reports";
import { aCard, anOverview } from "./work.fixture";

const tt: TT = (key, text, { one, ...opts } = {}) => i18n.t(`v3.${key}`, { defaultValue: text, ...(one ? { defaultValue_one: one } : {}), ...opts }) as string;
const report = (kind: PlainReport, o = anOverview()) => write(tt, kind, "Title", o, EVERYTHING);
const section = (kind: PlainReport, title: RegExp, o = anOverview()) => report(kind, o).sections.find((s) => title.test(s.title))!;

describe("a report without AI", () => {
  it("says what it covers and when, and that lists are cut short", () => {
    for (const kind of PLAIN_REPORTS) {
      const r = report(kind);
      expect(r.about[0], kind).toMatch(/2027/);
      expect(r.about[1], kind).toBe("Everything I can open: 2 boards in 2 workspaces");
      expect(r.about[2], kind).toBe("Website Redesign, Marketing Campaign");
      expect(r.about.at(-1), kind).toMatch(/16 open cards aren’t listed/);
      // Nothing is left half said, whatever the numbers are.
      expect(asText(r), kind).not.toMatch(/\{\{|undefined|null|NaN/);
    }
    expect(OWN).toEqual(["briefing", "standup", "accomplishments"]);
  });

  it("covers the range its name promises", () => {
    expect(report("weekly").about[0]).toMatch(/4.*6/);
    expect(report("standup").about[0]).toMatch(/5.*6/);
    expect(report("upcoming").about[0]).toMatch(/6.*13/);
  });

  it("suggests an order by its rules and never a blocked card", () => {
    const first = section("briefing", /Suggested order/);
    expect(first.lines).toEqual(["Publish (Website Redesign): 2 days overdue, urgent, 1 card waits for it", "Book the stand (Marketing Campaign): due in 2 days"]);
    expect(first.note).toMatch(/fixed rules/);
  });

  it("takes counts from the server, not from the lists", () => {
    const overdue = section("risks", /^Overdue/);
    expect(overdue.title).toBe("Overdue (2)");
    expect(overdue.lines).toEqual(["Publish (Website Redesign): 2 days overdue, urgent", "… and 1 more"]);
    expect(section("risks", /^Blocked/).lines).toEqual(["Translate (Website Redesign): due today, waits for Publish"]);
  });

  it("gives management the reasons, and what needs a decision", () => {
    expect(section("management", /Needs attention/).lines).toEqual(["Website Redesign: 2 overdue (1 of them urgent or high)"]);
    expect(section("management", /On track/).lines).toEqual(["Marketing Campaign"]);
    expect(section("management", /decision/).lines).toEqual(["Fix the form (Website Redesign): high priority, nobody on it"]);
    // Only some cards were looked at: then no board is judged.
    const some = anOverview();
    some.facts = { ...some.facts, health: null };
    expect(report("management", some).sections.map((s) => s.title)).toEqual(["Overall", "Needs a decision"]);
  });

  it("keeps others out of one's accomplishments and names them where they belong", () => {
    expect(asText(report("accomplishments"))).not.toContain("Order chairs");
    expect(section("weekly", /Completed this week/).lines[1]).toMatch(/Order chairs.*Ben/);
  });

  it("measures work, not people", () => {
    const w = section("workload", /by person/);
    expect(w.note).toMatch(/not a measure of anybody’s performance/);
    expect(w.lines).toEqual(["Mona: 3 open cards (1 shared), 1 overdue, 2 due within 7 days, 1 blocked, 1 checklist item, 2 h estimated, 30 min logged, 2 open cards without an estimate"]);
  });

  it("has something to say when there is nothing", () => {
    const empty = anOverview({ cards: [], items: [], completed: [], holding: [], people: [], projects: [], left_out: 0 });
    for (const kind of PLAIN_REPORTS) for (const s of report(kind, empty).sections) expect(s.lines.length > 0 || Boolean(s.none), `${kind}: ${s.title}`).toBe(true);
  });

  it("is copied as plain text, as people wrote it", () => {
    const card = aCard({ id: "x", title: "<b>Deploy</b> & rest", overdue: true, due: "2027-01-05 00:00", due_in: -1 });
    const text = asText(report("risks", anOverview({ cards: [card] })));
    expect(text).toContain("- <b>Deploy</b> & rest (Website Redesign): 1 day overdue");
    expect(text.startsWith("Title\n")).toBe(true);
  });
});
