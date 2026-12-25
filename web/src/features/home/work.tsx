// Shared by "My work" and the home dashboard: grouping what is assigned to me
// (cards and checklist items) by when it is due, and one compact row for each.
import "@/lib/i18n-extra";
import { useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { CheckIcon, CheckSquareIcon } from "lucide-react";
import type { WorkCard, WorkItem } from "@/lib/api";
import { shortDate } from "@/lib/dates";
import { dueCategory } from "@/lib/filters";
import { formatDateTime } from "@/lib/i18n";
import { labelColor } from "@/lib/labels";
import { PRIORITY_KEY, PriorityIcon, priorityOf } from "@/lib/priority";
import { realtime } from "@/lib/realtime";
import { Link } from "@/lib/router";
import { cn } from "@/lib/utils";

export type WorkGroup = "overdue" | "today" | "upcoming" | "none" | "done";
export const WORK_GROUPS: WorkGroup[] = ["overdue", "today", "upcoming", "none", "done"];

/** One thing to do: a card, or an open checklist item on somebody's card. */
export type Work = { kind: "card"; card: WorkCard } | { kind: "item"; item: WorkItem };

export const asWork = (cards: WorkCard[] = [], items: WorkItem[] = []): Work[] => [
  ...cards.map((card): Work => ({ kind: "card", card })),
  ...items.map((item): Work => ({ kind: "item", item })),
];

/** What both kinds have in common, for finding, grouping and sorting. */
export function facts(w: Work) {
  return w.kind === "card"
    ? { id: w.card.id, title: w.card.title, due_at: w.card.due_at, done: w.card.due_complete, workspace_id: w.card.workspace_id, workspace_name: w.card.workspace_name, search: `${w.card.title}\n${w.card.board_title}` }
    : {
        id: w.item.id,
        title: w.item.text,
        due_at: w.item.due_at,
        done: false,
        workspace_id: w.item.workspace_id,
        workspace_name: w.item.workspace_name,
        search: `${w.item.text}\n${w.item.card_title}\n${w.item.board_title}`,
      };
}

export function workGroup(w: Work, now = new Date()): WorkGroup {
  const { due_at, done } = facts(w);
  if (done) return "done";
  const cat = dueCategory(due_at, false, now);
  if (cat === "overdue") return "overdue";
  if (cat === "today") return "today";
  if (cat === "none") return "none";
  return "upcoming";
}

export const cardLink = (c: { workspace_id: string; board_id: string; id: string }) => `/w/${c.workspace_id}/b/${c.board_id}/c/${c.id}`;

/** Keeps personal views fresh: new assignments and mentions arrive as notifications. */
export function useLiveRefresh(keys: readonly (readonly string[])[]) {
  const qc = useQueryClient();
  useEffect(() => {
    realtime.start();
    return realtime.on((m) => {
      if (m.type === "reconnected" || (m.type === "event" && m.kind === "notification")) {
        for (const key of keys) void qc.invalidateQueries({ queryKey: key });
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qc]);
}

function Due({ at, group }: { at: string; group: WorkGroup }) {
  const { t } = useTranslation();
  return (
    <span
      title={formatDateTime(at)}
      className={cn(
        "shrink-0 rounded px-1.5 py-0.5 text-xs",
        group === "overdue" ? "bg-red-100 font-medium text-red-800 dark:bg-red-950 dark:text-red-200" : group === "today" ? "bg-amber/20" : "text-muted-foreground",
      )}
      data-testid="work-due"
    >
      {shortDate(at)}
      {group === "overdue" && <span className="sr-only"> {t("due.overdue")}</span>}
    </span>
  );
}

function Row({ icon, to, title, done, group, due, testId, children }: { icon: ReactNode; to: string; title: string; done?: boolean; group: WorkGroup; due: string | null; testId: string; children: ReactNode }) {
  return (
    <li className="flex items-start gap-3 rounded-lg border bg-card px-3 py-2.5" data-testid={testId} data-card-title={title} data-group={group}>
      <span className="mt-0.5 grid size-5 shrink-0 place-items-center">{icon}</span>
      <div className="min-w-0 flex-1">
        <Link to={to} className={cn("line-clamp-2 font-medium underline-offset-2 hover:underline", done && "text-muted-foreground line-through")} dir="auto">
          {title}
        </Link>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">{children}</p>
      </div>
      {due && <Due at={due} group={group} />}
    </li>
  );
}

export function WorkRow({ work, showWorkspace = true }: { work: Work; showWorkspace?: boolean }) {
  const { t } = useTranslation();
  const group = workGroup(work);
  if (work.kind === "item") {
    const i = work.item;
    return (
      <Row
        icon={<CheckSquareIcon className="size-4 text-muted-foreground" aria-label={t("v3.myWork.item", { defaultValue: "Checklist item" })} />}
        to={cardLink({ workspace_id: i.workspace_id, board_id: i.board_id, id: i.card_id })}
        title={i.text}
        group={group}
        due={i.due_at}
        testId="work-item"
      >
        <span dir="auto">{t("v3.myWork.onCard", { defaultValue: "On {{card}}", card: i.card_title })}</span>
        <span>
          · {i.board_title} · {i.list_title}
        </span>
        {showWorkspace && <span>· {i.workspace_name}</span>}
      </Row>
    );
  }
  const card = work.card;
  const p = priorityOf(card.priority);
  return (
    <Row
      icon={card.due_complete ? <CheckIcon className="size-4 text-moss" aria-label={t("due.complete")} /> : <PriorityIcon priority={p} className="size-4" />}
      to={cardLink(card)}
      title={card.title}
      done={card.due_complete}
      group={group}
      due={card.due_at}
      testId="work-card"
    >
      <span>
        {card.board_title} · {card.list_title}
      </span>
      {showWorkspace && <span>· {card.workspace_name}</span>}
      {p > 0 && <span className="sr-only">{t(`priority.${PRIORITY_KEY[p]}`)}</span>}
      {card.labels.map((l) => {
        const c = labelColor(l.color);
        return (
          <span key={l.id} className="rounded px-1.5 py-px text-[11px] font-medium" style={{ background: c.bg, color: c.fg }}>
            {l.name || t(`labels.color.${c.id}`)}
          </span>
        );
      })}
    </Row>
  );
}
