// Reports from the server's own numbers, without any assistant: every line is a
// fact or follows from the rules in ADR-0046, and says so. They are text to
// copy; nothing is sent or published.
import { duration, type TT } from "@/features/v3/text";
import type { Overview, OverviewCard, Report, Scope } from "@/lib/api-ai";
import { formatLocale } from "@/lib/dates";
import { dueText, priorityText, reasonsText, scopeText, stateText } from "./words";

export type PlainReport = Report | "briefing" | "workload";
export const PLAIN_REPORTS: PlainReport[] = ["briefing", "standup", "weekly", "progress", "management", "risks", "workload", "accomplishments", "upcoming"];
/** These are about one's own work, whatever else is chosen. */
export const OWN: PlainReport[] = ["briefing", "standup", "accomplishments"];

export interface Section {
  title: string;
  /** What the lines rest on, or what is missing. */
  note?: string;
  lines: string[];
  /** Said when there are no lines. */
  none?: string;
}
export interface Written {
  title: string;
  about: string[];
  sections: Section[];
}

const FEW = 12;

/** "2027-01-31 15:00" as "31 Jan", with the weekday where that helps. */
export function dayOf(clock: string, weekday = false): string {
  const [y, m, d] = clock.slice(0, 10).split("-").map(Number);
  return new Date(y!, m! - 1, d!).toLocaleDateString(formatLocale(), { day: "numeric", month: "short", year: "numeric", ...(weekday ? { weekday: "long" } : {}) });
}

export function write(tt: TT, kind: PlainReport, title: string, o: Overview, scope: Scope): Written {
  const f = o.facts;
  const boards = new Map(o.projects.map((p) => [p.id, p.title]));
  const on = (b: string) => boards.get(b) ?? "";
  const join = (...x: (string | false | null | undefined)[]) => x.filter(Boolean).join(", ");
  const line = (c: { title: string; board_id: string }, ...more: (string | false | null | undefined)[]) => {
    const rest = join(...more);
    return `${c.title} (${on(c.board_id)})${rest ? `: ${rest}` : ""}`;
  };
  const urgent = (c: OverviewCard) => c.priority >= 3 && priorityText(tt, c.priority).toLocaleLowerCase();
  const waits = (c: OverviewCard) => c.blocked && (c.waits_for.length ? tt("plain.waits", "waits for {{cards}}", { cards: c.waits_for.join(", ") }) : tt("plain.waitsElsewhere", "waits for a card outside of this report"));
  const late = (c: { due_in: number | null; overdue: boolean }) => dueText(tt, c.due_in, c.overdue).toLocaleLowerCase();
  const nobody = (c: OverviewCard) => c.people === 0 && tt("plain.nobody", "nobody on it");
  const card = (c: OverviewCard) => line(c, late(c), urgent(c), waits(c));

  const open = o.cards.filter((c) => !c.done);
  const overdue = open.filter((c) => c.overdue);
  const soon = open.filter((c) => !c.overdue && c.due_in !== null && c.due_in <= 7).sort((a, b) => a.due!.localeCompare(b.due!));
  const blocked = open.filter((c) => c.blocked);
  const overdueItems = o.items.map((i) => `${i.text} (${i.card}, ${on(i.board_id)})${i.due ? `: ${late(i)}` : ""}`);

  // A list may be cut short; the number never is.
  const list = (title: string, all: string[], count: number, none: string, note?: string): Section => ({
    title: `${title} (${count})`,
    lines: [...all.slice(0, FEW), ...(count > Math.min(all.length, FEW) ? [tt("plain.more", "… and {{n}} more", { n: count - Math.min(all.length, FEW) })] : [])],
    none,
    note,
  });

  const lists = {
    overdue: () => list(tt("plain.overdue", "Overdue"), overdue.map(card), f.overdue, tt("plain.nothingLate", "Nothing is overdue.")),
    soon: () => list(tt("plain.soon", "Due within 7 days"), soon.map((c) => card(c)), f.due_today + f.due_next_7_days, tt("plain.nothingSoon", "Nothing is due.")),
    blocked: () => list(tt("plain.blocked", "Blocked"), blocked.map(card), f.blocked, tt("plain.nothingBlocked", "Nothing is blocked.")),
    items: () => list(tt("plain.items", "My checklist items"), overdueItems, f.mine.checklist_items, tt("plain.noItems", "No open checklist items.")),
  };
  const health = (state: string) => o.projects.filter((p) => p.health?.state === state);
  const why = (p: Overview["projects"][number]) => `${p.title}${p.health?.reasons.length ? `: ${reasonsText(tt, p.health.reasons)}` : ""}`;
  const effort = (estimated: number, logged: number, without: number) =>
    join(
      estimated > 0 && tt("plain.estimated", "{{time}} estimated", { time: duration(estimated) }),
      logged > 0 && tt("plain.logged", "{{time}} logged", { time: duration(logged) }),
      without > 0 && tt("plain.noEstimate", "{{count}} open cards without an estimate", { one: "{{count}} open card without an estimate", count: without }),
    );
  const numbers = tt("plain.numbers", "{{open}} open, {{done}} completed, {{overdue}} overdue, {{blocked}} blocked, {{week}} due within 7 days, {{nobody}} without anybody on them", {
    open: f.open,
    done: f.done,
    overdue: f.overdue,
    blocked: f.blocked,
    week: f.due_today + f.due_next_7_days,
    nobody: f.unassigned,
  });
  const doneLine = (c: Overview["completed"][number]) => line(c, dayOf(c.at), !c.mine && c.by);
  const today = dayOf(f.now, true);
  const week = `${dayOf(f.week_start)} – ${dayOf(f.now)}`;

  /** What to take first, by fixed rules, with the rule that put it there. */
  const first = () => {
    const holds = new Map(o.holding.filter((h) => h.mine).map((h) => [h.id, h.waiting]));
    return open
      .filter((c) => c.mine && !c.blocked)
      .map((c) => {
        const waiting = holds.get(c.id) ?? 0;
        const rank = (c.overdue ? 8 : c.due_in === 0 ? 6 : c.due_in !== null && c.due_in <= 2 ? 3 : 0) + (waiting ? 3 : 0) + (c.priority === 4 ? 3 : c.priority === 3 ? 2 : 0);
        return { c, rank, why: join(late(c), urgent(c), waiting > 0 && tt("plain.holds", "{{count}} cards wait for it", { one: "{{count}} card waits for it", count: waiting })) };
      })
      .filter((x) => x.rank > 0)
      .sort((a, b) => b.rank - a.rank)
      .slice(0, 5)
      .map((x) => line(x.c, x.why));
  };

  const period = { weekly: week, accomplishments: week, standup: `${dayOf(f.yesterday)} – ${dayOf(f.now)}`, upcoming: `${dayOf(f.now)} – ${dayOf(f.week_ahead)}` } as Partial<Record<PlainReport, string>>;
  const some = o.projects.slice(0, 15).map((p) => p.title);
  const about = [
    period[kind] ?? today,
    `${scopeText(tt, scope, o.places)}: ${tt("plain.covers", "{{boards}} boards in {{workspaces}} workspaces", { one: "{{boards}} boards in {{workspaces}} workspace", count: f.workspaces, boards: f.boards, workspaces: f.workspaces })}`,
    `${some.join(", ")}${o.projects.length > some.length ? ` ${tt("plain.more", "… and {{n}} more", { n: o.projects.length - some.length })}` : ""}`,
  ].filter(Boolean);

  const sections: Section[] = [];
  switch (kind) {
    case "briefing": {
      sections.push(
        { title: tt("plain.first", "Suggested order"), lines: first(), none: tt("plain.noFirst", "Nothing is urgent today."), note: tt("plain.firstWhy", "A suggestion by fixed rules: overdue, due soon, cards others wait for, priority. Blocked cards are left out.") },
        lists.overdue(),
        lists.soon(),
        lists.blocked(),
        lists.items(),
        list(tt("plain.doneLately", "Completed since yesterday"), o.completed.filter((c) => c.mine && c.days_ago <= 1).map(doneLine), f.completed.mine_today + f.completed.mine_yesterday, tt("plain.nothingDone", "Nothing yet.")),
      );
      break;
    }
    case "standup": {
      const done = [...o.completed.filter((c) => c.mine && c.days_ago <= 1).map(doneLine), ...o.completed_items.filter((i) => i.days_ago <= 1).map((i) => `${i.text} (${i.card})`)];
      const next = first();
      sections.push(
        { title: tt("plain.done", "Done"), lines: done.slice(0, FEW), none: tt("plain.nothingDone", "Nothing yet.") },
        { title: tt("plain.next", "Next"), lines: next.length ? next : open.filter((c) => !c.blocked).slice(0, 3).map(card), none: tt("plain.nothingOpen", "Nothing is open.") },
        { title: tt("plain.blockers", "What blocks me"), lines: blocked.map(card).slice(0, FEW), none: tt("plain.nothingBlocked", "Nothing is blocked.") },
      );
      break;
    }
    case "weekly":
      sections.push(
        list(tt("plain.doneWeek", "Completed this week"), o.completed.filter((c) => c.this_week).map(doneLine), f.completed.this_week, tt("plain.nothingDone", "Nothing yet.")),
        { title: tt("plain.progress", "In progress"), lines: o.projects.filter((p) => p.open > 0).map((p) => `${p.title}: ${join(tt("plain.open", "{{n}} open", { n: p.open }), p.overdue > 0 && tt("plain.nOverdue", "{{n}} overdue", { n: p.overdue }), p.blocked > 0 && tt("plain.nBlocked", "{{n}} blocked", { n: p.blocked }))}`), none: tt("plain.nothingOpen", "Nothing is open.") },
        lists.overdue(),
        lists.blocked(),
        lists.soon(),
      );
      break;
    case "progress":
      sections.push({ title: tt("plain.overall", "Overall"), lines: [numbers] });
      for (const p of o.projects)
        sections.push({
          title: p.title,
          lines: [
            tt("plain.board", "{{open}} open, {{done}} completed, {{overdue}} overdue, {{blocked}} blocked", { open: p.open, done: p.done, overdue: p.overdue, blocked: p.blocked }),
            p.health ? `${stateText(tt, p.health.state)}${p.health.reasons.length ? `: ${reasonsText(tt, p.health.reasons)}` : ""}` : "",
            effort(p.estimated, p.logged, p.without_estimate),
          ].filter(Boolean),
        });
      break;
    case "management": {
      const free = open.filter((c) => c.priority >= 3 && c.people === 0);
      const clash = open.filter((c) => c.conflict);
      sections.push({ title: tt("plain.overall", "Overall"), lines: [numbers, tt("plain.doneCount", "{{n}} completed this week", { n: f.completed.this_week })] });
      if (f.health)
        sections.push(
          { title: stateText(tt, "needs_attention"), lines: health("needs_attention").map(why), none: tt("plain.noAttention", "No project needs attention by these rules.") },
          { title: stateText(tt, "watch"), lines: health("watch").map(why), none: tt("plain.none", "None.") },
          { title: stateText(tt, "on_track"), lines: health("on_track").map(why), none: tt("plain.none", "None.") },
        );
      sections.push({
        title: tt("plain.decisions", "Needs a decision"),
        lines: [...free.map((c) => line(c, urgent(c), nobody(c))), ...clash.map((c) => line(c, tt("plain.conflict", "due before what it waits for")))].slice(0, FEW),
        none: tt("plain.noDecisions", "Nothing found."),
      });
      break;
    }
    case "risks":
      sections.push(
        lists.overdue(),
        lists.blocked(),
        { title: tt("plain.holding", "Others wait for these"), lines: o.holding.slice(0, FEW).map((h) => line(h, tt("plain.holds", "{{count}} cards wait for it", { one: "{{count}} card waits for it", count: h.waiting }), late(h))), none: tt("plain.none", "None.") },
        { title: tt("plain.conflicts", "Due before what they wait for"), lines: open.filter((c) => c.conflict).slice(0, FEW).map(card), none: tt("plain.none", "None.") },
        list(tt("plain.noOwner", "Urgent or high, with nobody on them"), open.filter((c) => c.priority >= 3 && c.people === 0).map(card), f.urgent_or_high_unassigned, tt("plain.none", "None.")),
        list(tt("plain.over", "Over their estimate"), o.over_estimate.map((c) => line(c, tt("plain.overBy", "{{logged}} logged, {{estimate}} estimated", { logged: duration(c.logged), estimate: duration(c.estimate ?? 0) }))), f.over_estimate, tt("plain.none", "None.")),
        { title: tt("plain.quiet", "Boards where nothing happens"), lines: o.projects.filter((p) => p.health?.reasons.some((r) => r.code === "quiet_days")).map((p) => tt("plain.quietFor", "{{board}}: nothing changed for {{n}} days", { board: p.title, n: p.quiet })), none: tt("plain.none", "None.") },
        { title: tt("plain.gaps", "Missing information"), lines: [tt("plain.gapsLine", "{{dates}} open cards without a due date, {{people}} without anybody on them, {{estimates}} without an estimate", { dates: f.no_due_date, people: f.unassigned, estimates: f.without_estimate })] },
      );
      break;
    case "workload":
      sections.push({
        title: tt("plain.people", "Open work by person"),
        note: tt("plain.peopleWhy", "These are numbers of cards and estimates in the boards above, not a measure of anybody’s performance or capacity. A card shared by several people counts for each of them."),
        lines: o.people.map(
          (p) =>
            `${p.name}: ${join(
              tt("plain.cards", "{{count}} open cards", { one: "{{count}} open card", count: p.open }) + (p.shared > 0 ? ` (${tt("plain.shared", "{{n}} shared", { n: p.shared })})` : ""),
              p.overdue > 0 && tt("plain.nOverdue", "{{n}} overdue", { n: p.overdue }),
              p.due_week > 0 && tt("plain.nSoon", "{{n}} due within 7 days", { n: p.due_week }),
              p.blocked > 0 && tt("plain.nBlocked", "{{n}} blocked", { n: p.blocked }),
              p.items > 0 && tt("plain.nItems", "{{count}} checklist items", { one: "{{count}} checklist item", count: p.items }),
              effort(p.estimated, p.logged, p.without_estimate),
            )}`,
        ),
        none: tt("plain.nobodyBusy", "Nobody has open work here."),
      });
      if (f.unassigned > 0) sections.push({ title: tt("plain.unowned", "Without anybody"), lines: [tt("plain.cards", "{{count}} open cards", { one: "{{count}} open card", count: f.unassigned })] });
      break;
    case "accomplishments":
      for (const p of o.projects) {
        const lines = [...o.completed.filter((c) => c.mine && c.this_week && c.board_id === p.id).map((c) => `${c.title}, ${dayOf(c.at)}`), ...o.completed_items.filter((i) => i.this_week && i.board_id === p.id).map((i) => `${i.text} (${i.card}), ${dayOf(i.at)}`)];
        if (lines.length) sections.push({ title: p.title, lines });
      }
      if (sections.length === 0) sections.push({ title: tt("plain.doneWeek", "Completed this week"), lines: [], none: tt("plain.nothingDone", "Nothing yet.") });
      break;
    case "upcoming": {
      const days = new Map<string, string[]>();
      for (const c of soon) days.set(c.due!.slice(0, 10), [...(days.get(c.due!.slice(0, 10)) ?? []), line(c, c.due!.slice(11), urgent(c), waits(c), nobody(c))]);
      for (const [d, lines] of days) sections.push({ title: dayOf(d, true), lines });
      if (days.size === 0) sections.push({ title: tt("plain.soon", "Due within 7 days"), lines: [], none: tt("plain.nothingSoon", "Nothing is due.") });
      sections.push({ title: tt("plain.noDate", "Without a due date"), lines: [tt("plain.cards", "{{count}} open cards", { one: "{{count}} open card", count: f.no_due_date })] });
      break;
    }
  }
  if (o.left_out > 0) about.push(tt("plain.leftOut", "Lists name the cards that matter most; {{count}} open cards aren’t listed. The numbers cover all of them.", { one: "Lists name the cards that matter most; {{count}} open card isn’t listed. The numbers cover all of them.", count: o.left_out }));
  return { title, about, sections };
}

/** For the clipboard: readable anywhere, without marks. */
export function asText({ title, about, sections }: Written): string {
  return [title, about.join("\n"), ...sections.map((s) => [s.title, ...(s.note ? [s.note] : []), ...(s.lines.length ? s.lines.map((l) => `- ${l}`) : [s.none ?? ""])].join("\n"))].join("\n\n");
}
