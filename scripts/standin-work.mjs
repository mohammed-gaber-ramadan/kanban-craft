// What the stand-ins for AI providers say about several boards: a few fixed
// sentences filled from the data they were sent, chosen by words of the
// question. Enough to see that the right data arrives and that references,
// reports and follow-ups work on the page. It understands nothing, and says
// nothing about how well a real model answers.

const MARK = "Work data (JSON):\n";

const name = (c) => `${c.title ?? c.item} [${c.ref}]`;
const late = (c) => (c.overdue ? `, ${c.days_late ? `${c.days_late} day${c.days_late === 1 ? "" : "s"} late` : "late"}` : c.due_today ? ", due today" : c.due ? `, due ${c.due.slice(0, 10)}` : "");
const list = (all, line, none) => (all.length ? all.slice(0, 8).map((x) => `- ${line(x)}`).join("\n") : none);

/** An answer about the work in `first`, or nothing if that isn't what it holds. */
export function aboutWork(first, question) {
  if (!first.startsWith(MARK)) return "";
  const d = JSON.parse(first.slice(MARK.length));
  const [q, n] = [question.toLowerCase(), d.counts];
  const [cards, items, boards] = [d.cards ?? [], d.my_checklist_items ?? [], d.boards];
  const on = (c) => ` on ${boards.find((b) => b.ref === c.on)?.board ?? "a board"}`;
  const row = (c) => `${name(c)}${on(c)}${late(c)}`;
  const mine = (c) => c.assigned_to?.includes("you (the person asking)");
  const next = `\n@@NEXT ["Only the urgent ones","Make it shorter"]`;
  const covers = `${n.boards} board${n.boards === 1 ? "" : "s"} in ${n.workspaces} workspace${n.workspaces === 1 ? "" : "s"}`;

  if (/\b(move|archive|delete|assign|complete) (all|every|the|this)\b/.test(q)) {
    return `I can only read here. Open the board and ask me there, and you confirm each change:\n${list(boards.filter((b) => b.overdue), (b) => `${b.board} [${b.ref}]: ${b.overdue} overdue`, "- No board has overdue cards.")}\n@@ACTION {"do":"move_cards","cards":["C1"],"to_list":"Done"}${next}`;
  }
  const whole = () =>
    `### ${covers}\n${n.open} open cards, **${n.overdue} overdue**, ${n.blocked} blocked and ${n.due_next_7_days} due within 7 days.\n\n${list(boards, (b) => `**${b.board}** [${b.ref}]${b.health ? `: ${b.health}${b.because ? ` (${b.because.join(", ")})` : ""}` : ""}`, "- No boards.")}\n\nMost urgent:\n${list(cards.filter((c) => c.overdue).slice(0, 3), row, "- Nothing is late.")}${next}`;
  // The questions behind the buttons mention everything there is.
  if (/^(brief me|write an? (weekly|progress|management|report|overview))/.test(q)) return whole();
  if (/focus/.test(q)) return `Start with these:\n${list(cards.filter((c) => mine(c) && !c.done), (c) => `${row(c)}`, "- Nothing is assigned to you.")}${next}`;
  if (/shorter/.test(q)) return `**${n.overdue} overdue**, ${n.blocked} blocked, ${n.due_next_7_days} due within 7 days.${next}`;
  if (/evidence/.test(q)) return `These cards:\n${list(cards.filter((c) => c.overdue || c.waits_for), row, "- Nothing is late or blocked.")}${next}`;
  if (/private management/.test(q)) return "That board isn't among the ones this conversation covers.";
  if (/compare/.test(q)) {
    const two = boards.filter((b) => q.includes(b.board.toLowerCase()));
    return `| Board | Open | Overdue | Blocked |\n| --- | --- | --- | --- |\n${(two.length ? two : boards).map((b) => `| ${b.board} [${b.ref}] | ${b.open ?? 0} | ${b.overdue ?? 0} | ${b.blocked ?? 0} |`).join("\n")}${next}`;
  }
  if (/checklist/.test(q)) return `You have ${n.mine.checklist_items} open checklist items.\n${list(items, (i) => `${name(i)}, part of ${i.card}${late(i)}`, "- None.")}${next}`;
  if (/blocking|blocked|blocker/.test(q)) return `${n.blocked} cards are blocked.\n${list(cards.filter((c) => c.waits_for || c.waits_for_cards_not_covered), (c) => `${row(c)}: waits for ${(c.waits_for ?? []).map(name).join(", ") || "a card outside of this choice"}`, "- Nothing.")}${next}`;
  if (/estimate/.test(q)) return `${n.over_estimate} cards took longer than estimated.\n${list(cards.filter((c) => c.minutes_over_estimate), (c) => `${name(c)}: ${c.minutes_over_estimate} minutes over`, "- None.")}${next}`;
  if (/no assignee|unassigned|nobody/.test(q)) return `${n.urgent_or_high_unassigned} urgent or high cards have no owner.\n${list(cards.filter((c) => c.nobody_assigned && ["urgent", "high"].includes(c.priority)), row, "- None.")}${next}`;
  if (/since yesterday|changed/.test(q)) return `${n.changes_since_yesterday} changes since yesterday.\n${list(d.changes_since_yesterday ?? [], (c) => `${c.who}: ${c.what}${c.ref ? ` ${c.card} [${c.ref}]` : ""}`, "- Nothing.")}${next}`;
  if (/stand-up|completed/.test(q)) {
    const done = (d.completed_in_the_last_14_days ?? []).filter((c) => c.theirs);
    return `### Done\n${list(done, (c) => `${name(c)}, ${c.when}`, "- Nothing yet.")}\n\n### Next\n${list(cards.filter((c) => mine(c) && !c.done), row, "- Nothing.")}${next}`;
  }
  if (/overdue/.test(q)) return `${n.overdue} cards are overdue.\n${list(cards.filter((c) => c.overdue), row, "- None.")}${next}`;
  if (/deadline|next seven days|next 7 days/.test(q) && !/brief|report|summary/.test(q)) return `${n.due_today + n.due_next_7_days} cards are due in the next 7 days.\n${list(cards.filter((c) => c.due && !c.overdue && !c.done), row, "- None.")}${next}`;
  return whole();
}
