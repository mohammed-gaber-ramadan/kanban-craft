// Shared by "My work" and the home dashboard: grouping assigned cards by when
// they are due, and one compact row per card.
import "@/lib/i18n-extra";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { CheckIcon } from "lucide-react";
import type { WorkCard } from "@/lib/api";
import { shortDate } from "@/lib/dates";
import { dueCategory } from "@/lib/filters";
import { labelColor } from "@/lib/labels";
import { PRIORITY_KEY, PriorityIcon, priorityOf } from "@/lib/priority";
import { realtime } from "@/lib/realtime";
import { Link } from "@/lib/router";
import { cn } from "@/lib/utils";

export type WorkGroup = "overdue" | "today" | "upcoming" | "none" | "done";
export const WORK_GROUPS: WorkGroup[] = ["overdue", "today", "upcoming", "none", "done"];

export function workGroup(c: WorkCard, now = new Date()): WorkGroup {
  if (c.due_complete) return "done";
  const cat = dueCategory(c.due_at, c.due_complete, now);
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

export function WorkRow({ card, showWorkspace = true }: { card: WorkCard; showWorkspace?: boolean }) {
  const { t } = useTranslation();
  const p = priorityOf(card.priority);
  const group = workGroup(card);
  return (
    <li className="flex items-start gap-3 rounded-lg border bg-card px-3 py-2.5" data-testid="work-card" data-card-title={card.title} data-group={group}>
      <span className="mt-0.5 grid size-5 shrink-0 place-items-center">
        {card.due_complete ? <CheckIcon className="size-4 text-moss" aria-label={t("due.complete")} /> : <PriorityIcon priority={p} className="size-4" />}
      </span>
      <div className="min-w-0 flex-1">
        <Link to={cardLink(card)} className={cn("line-clamp-2 font-medium underline-offset-2 hover:underline", card.due_complete && "text-muted-foreground line-through")} dir="auto">
          {card.title}
        </Link>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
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
        </p>
      </div>
      {card.due_at && (
        <span
          className={cn(
            "shrink-0 rounded px-1.5 py-0.5 text-xs",
            group === "overdue" ? "bg-red-100 font-medium text-red-800 dark:bg-red-950 dark:text-red-200" : group === "today" ? "bg-amber/20" : "text-muted-foreground",
          )}
        >
          {shortDate(card.due_at)}
          {group === "overdue" && <span className="sr-only"> {t("due.overdue")}</span>}
        </span>
      )}
    </li>
  );
}
