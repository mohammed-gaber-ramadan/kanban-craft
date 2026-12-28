// Plain-language sentences for automations (lists, reviews, history), from the
// same JSON the server runs. Board names are looked up; unknown ids say so.
import type { BoardDetail } from "@/lib/api";
import type { AutomationInput } from "@/lib/api-v3";
import i18n from "i18next";
import { PRIORITY_KEY, priorityOf } from "@/lib/priority";
import type { TT } from "./text";

const priorityName = (level: unknown) => i18n.t(`priority.${PRIORITY_KEY[priorityOf(Number(level) || 0)]}`);

type Obj = Record<string, unknown>;

export function names(board: BoardDetail) {
  const list = (id: unknown) => board.lists.find((l) => l.id === id)?.title ?? "?";
  const label = (id: unknown) => {
    const l = (board.labels ?? []).find((x) => x.id === id);
    return l ? l.name || l.color : "?";
  };
  const person = (id: unknown) => (board.people ?? []).find((p) => p.id === id)?.display_name ?? "?";
  const field = (id: unknown) => (board.fields ?? []).find((f) => f.id === id)?.name ?? "?";
  return { list, label, person, field };
}

export function whoText(who: unknown, tt: TT, board: BoardDetail): string {
  if (who === "me") return tt("auto.who.me", "me (the person it runs as)");
  if (who === "trigger_member") return tt("auto.who.trigger", "the person in the change");
  if (who && typeof who === "object" && "user" in (who as Obj)) return names(board).person((who as Obj).user);
  return tt("auto.who.everyone", "everyone");
}

export function triggerText(a: Pick<AutomationInput, "kind" | "trigger" | "schedule">, tt: TT, board: BoardDetail): string {
  const n = names(board);
  const tr = a.trigger as Obj;
  const DAYS = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  switch (a.kind) {
    case "scheduled": {
      const s = a.schedule;
      if (!s) return "";
      const when =
        s.freq === "daily"
          ? tt("auto.t.daily", "Every day")
          : s.freq === "weekdays"
            ? tt("auto.t.weekdays", "Every weekday")
            : s.freq === "weekly"
              ? tt("auto.t.weekly", "Every {{days}}", { days: (s.weekdays ?? []).map((d) => DAYS[d]).join(", ") })
              : tt("auto.t.monthly", "On day {{day}} of every month", { day: s.day ?? 1 });
      return tt("auto.t.at", "{{when}} at {{time}} ({{tz}})", { when, time: s.time, tz: s.tz });
    }
    case "due_date": {
      const m = Number(tr.offset_minutes ?? 0);
      if (m === 0) return tt("auto.t.dueNow", "When a card becomes due");
      const abs = Math.abs(m);
      const amount = abs % 1440 === 0 ? tt("auto.days", "{{n}} day(s)", { n: abs / 1440 }) : tt("auto.hours", "{{n}} hour(s)", { n: Math.round(abs / 60) });
      return m < 0 ? tt("auto.t.dueBefore", "{{amount}} before a card is due", { amount }) : tt("auto.t.dueAfter", "{{amount}} after a card was due", { amount });
    }
    case "card_button":
      return tt("auto.t.cardButton", "When the card button is pressed");
    case "board_button":
      return tt("auto.t.boardButton", "When the board button is pressed");
  }
  switch (tr.type) {
    case "card_created":
      return tr.list_id ? tt("auto.t.createdIn", "When a card is added to {{list}}", { list: n.list(tr.list_id) }) : tt("auto.t.created", "When a card is added");
    case "list_created":
      return tt("auto.t.listCreated", "When a list is added");
    case "card_moved":
      return tr.to_list_id ? tt("auto.t.movedTo", "When a card is moved into {{list}}", { list: n.list(tr.to_list_id) }) : tt("auto.t.moved", "When a card is moved to another list");
    case "assignment": {
      const who = tr.user_id ? n.person(tr.user_id) : tt("auto.someone", "someone");
      return tr.change === "removed" ? tt("auto.t.unassigned", "When {{who}} is removed from a card", { who }) : tt("auto.t.assigned", "When {{who}} is assigned to a card", { who });
    }
    case "label": {
      const label = tr.label_id ? n.label(tr.label_id) : tt("auto.aLabel", "a label");
      return tr.change === "removed" ? tt("auto.t.labelRemoved", "When {{label}} is removed from a card", { label }) : tt("auto.t.labelAdded", "When {{label}} is added to a card", { label });
    }
    case "priority_changed":
      return typeof tr.to === "number" ? tt("auto.t.priorityTo", "When a card’s priority becomes “{{p}}”", { p: priorityName(tr.to) }) : tt("auto.t.priority", "When a card’s priority changes");
    case "field_changed":
      return tr.field_id ? tt("auto.t.fieldOne", "When {{field}} changes on a card", { field: n.field(tr.field_id) }) : tt("auto.t.field", "When a custom field changes");
    case "checklist_completed":
      return tt("auto.t.checklist", "When every checklist item on a card is done");
    case "item_assigned":
      return tr.user_id ? tt("auto.t.itemAssignedTo", "When a checklist item is assigned to {{who}}", { who: n.person(tr.user_id) }) : tt("auto.t.itemAssigned", "When a checklist item is assigned to someone");
    case "item_completed":
      return tt("auto.t.itemDone", "When a checklist item is ticked");
    case "item_overdue":
      return tt("auto.t.itemOverdue", "When a checklist item becomes overdue");
    case "due_date_set":
      return tt("auto.t.dueSet", "When a due date is set");
    case "completion":
      return tr.done === false ? tt("auto.t.reopened", "When a card is marked incomplete") : tt("auto.t.completed", "When a card is marked complete");
    case "comment_added":
      return tr.contains ? tt("auto.t.commentWith", "When a comment containing “{{text}}” is added", { text: tr.contains }) : tt("auto.t.comment", "When a comment is added");
  }
  return String(tr.type ?? "");
}

export function conditionText(c: Obj, tt: TT, board: BoardDetail): string {
  const n = names(board);
  switch (c.type) {
    case "group":
      return `(${((c.items as Obj[]) ?? []).map((x) => conditionText(x, tt, board)).join(c.op === "or" ? ` ${tt("auto.or", "or")} ` : ` ${tt("auto.and", "and")} `)})`;
    case "in_list":
      return tt("auto.c.inList", "it is in {{lists}}", { lists: ((c.list_ids as string[]) ?? []).map(n.list).join(", ") });
    case "not_in_list":
      return tt("auto.c.notInList", "it is not in {{lists}}", { lists: ((c.list_ids as string[]) ?? []).map(n.list).join(", ") });
    case "has_member":
      return c.user_id ? tt("auto.c.member", "{{who}} is assigned", { who: n.person(c.user_id) }) : tt("auto.c.anyMember", "someone is assigned");
    case "no_members":
      return tt("auto.c.noMembers", "nobody is assigned");
    case "has_label":
      return tt("auto.c.label", "it has {{label}}", { label: n.label(c.label_id) });
    case "not_label":
      return tt("auto.c.noLabel", "it doesn’t have {{label}}", { label: n.label(c.label_id) });
    case "priority":
      return tt("auto.c.priority", "its priority is {{cmp}} “{{p}}”", { cmp: c.cmp === "gte" ? "≥" : c.cmp === "lte" ? "≤" : "=", p: priorityName(c.value) });
    case "due":
      return tt("auto.c.due", "its due date is {{state}}", { state: String(c.state).replace("_", " ") });
    case "completed":
      return c.value ? tt("auto.c.done", "it is complete") : tt("auto.c.open", "it is not complete");
    case "keyword":
      return tt("auto.c.keyword", "its title or description contains “{{text}}”", { text: c.text });
    case "field":
      return tt("auto.c.field", "{{field}} {{op}} {{value}}", { field: n.field(c.field_id), op: String(c.op), value: c.value ?? "" });
  }
  return String(c.type);
}

export function actionText(a: Obj, tt: TT, board: BoardDetail): string {
  const n = names(board);
  switch (a.type) {
    case "create_card":
      return a.template_id
        ? tt("auto.a.createFromTemplate", "create a card from a template in {{list}}", { list: n.list(a.list_id) })
        : tt("auto.a.create", "create “{{title}}” in {{list}}", { title: a.title, list: n.list(a.list_id) });
    case "copy_card":
      return tt("auto.a.copy", "copy the card to {{list}}", { list: n.list(a.list_id) });
    case "move_card":
      return tt("auto.a.move", "move the card to the {{pos}} of {{list}}", { list: n.list(a.list_id), pos: a.top ? tt("auto.top", "top") : tt("auto.bottom", "bottom") });
    case "rename_card":
      return tt("auto.a.rename", "rename the card to “{{title}}”", { title: a.title });
    case "append_description":
      return tt("auto.a.describe", "add text to the description");
    case "archive_card":
      return tt("auto.a.archive", "archive the card");
    case "assign":
      return tt("auto.a.assign", "assign {{who}}", { who: whoText(a.who, tt, board) });
    case "unassign":
      return tt("auto.a.unassign", "remove {{who}}", { who: whoText(a.who ?? null, tt, board) });
    case "add_label":
      return tt("auto.a.label", "add the label {{label}}", { label: n.label(a.label_id) });
    case "remove_label":
      return a.label_id ? tt("auto.a.unlabel", "remove the label {{label}}", { label: n.label(a.label_id) }) : tt("auto.a.unlabelAll", "remove every label");
    case "set_priority":
      return tt("auto.a.priority", "set the priority to “{{p}}”", { p: priorityName(a.priority) });
    case "set_field":
      return tt("auto.a.field", "set {{field}} to {{value}}", { field: n.field(a.field_id), value: String(a.value ?? "") });
    case "set_date":
      return a.mode === "clear"
        ? tt("auto.a.dateClear", "clear the {{which}} date", { which: a.which })
        : a.mode === "shift"
          ? tt("auto.a.dateShift", "move the {{which}} date by {{n}} day(s)", { which: a.which, n: a.days })
          : tt("auto.a.dateSet", "set the {{which}} date to {{n}} day(s) from today", { which: a.which, n: a.days });
    case "add_checklist":
      return tt("auto.a.checklist", "add the checklist “{{title}}”", { title: a.title });
    case "check_items":
      return a.done ? tt("auto.a.checkAll", "tick every checklist item") : tt("auto.a.uncheckAll", "untick every checklist item");
    case "complete":
      return a.done ? tt("auto.a.complete", "mark the card complete") : tt("auto.a.reopen", "mark the card incomplete");
    case "comment":
      return tt("auto.a.comment", "comment “{{text}}”", { text: a.text });
    case "notify":
      return tt("auto.a.notify", "notify {{to}}", { to: String(a.to) });
    case "sort_list":
      return tt("auto.a.sort", "sort {{list}} by {{by}}", { list: n.list(a.list_id), by: String(a.by) });
    case "report":
      return a.to === "board" ? tt("auto.a.reportBoard", "send a board summary to everyone on the board") : tt("auto.a.report", "send me a board summary");
  }
  return String(a.type);
}

export function sentence(a: AutomationInput, tt: TT, board: BoardDetail): string {
  const when = triggerText(a, tt, board);
  const cond = a.conditions.items.length
    ? ` ${tt("auto.if", "and if")} ${a.conditions.items.map((c) => conditionText(c, tt, board)).join(a.conditions.op === "or" ? ` ${tt("auto.or", "or")} ` : ` ${tt("auto.and", "and")} `)}`
    : "";
  const what = a.actions.map((x) => actionText(x, tt, board)).join(", ");
  return `${when}${cond}: ${what || tt("auto.noActions", "(no actions yet)")}.`;
}
