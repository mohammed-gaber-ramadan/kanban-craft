// Extra card-tile badges and list-header marks (v0.3.0), loaded only for boards
// that use them: custom fields shown on cards, votes, blockers, time against
// the estimate, repeating cards, and work-in-progress limits.
import type { ReactNode } from "react";
import { BanIcon, RepeatIcon, ThumbsUpIcon, TimerIcon } from "lucide-react";
import type { BoardDetail, Card, List } from "@/lib/api";
import { cn } from "@/lib/utils";
import { fieldText, inFieldOrder, optionColors, optionOf } from "./fieldFormat";
import "@/lib/i18n-extra";
import { duration, type TT } from "./text";

export interface BoardExtras {
  tile: (card: Card) => ReactNode;
  wip: (list: List, count: number) => ReactNode;
}

export function makeExtras(board: BoardDetail, t: (key: string, opts?: Record<string, unknown>) => string): BoardExtras {
  const tt: TT = (key, text, opts) => t(`v3.${key}`, { defaultValue: text, ...opts });
  const shown = inFieldOrder(board.fields).filter((f) => f.show_on_card);
  const ext = board.extensions ?? {};
  const time = ext["time-tracking"];
  const voting = ext["voting"];
  return {
    tile(card) {
      const parts: ReactNode[] = [];
      for (const f of shown) {
        const v = card.fields?.[f.id];
        const text = fieldText(f, v);
        if (!text) continue;
        const opt = optionOf(f, v);
        parts.push(
          <span
            key={f.id}
            className={cn("inline-flex max-w-full items-center gap-1 truncate rounded px-1 py-0.5", !opt && "bg-muted text-foreground")}
            style={opt ? optionColors(opt.color) : undefined}
            title={`${f.name}: ${text}`}
            data-testid="tile-field"
          >
            {f.kind !== "checkbox" && <span className="font-medium opacity-80">{f.name}:</span>}
            {f.kind === "checkbox" ? `✓ ${f.name}` : text}
          </span>,
        );
      }
      if (voting && voting.show_on_tiles !== false && (card.votes ?? 0) > 0)
        parts.push(
          <span key="votes" className="inline-flex items-center gap-0.5" title={tt("tile.votes", "{{n}} votes", { n: card.votes })} data-testid="tile-votes">
            <ThumbsUpIcon className="size-3.5" aria-hidden="true" />
            {card.votes}
            <span className="sr-only">{tt("tile.votes", "{{n}} votes", { n: card.votes })}</span>
          </span>,
        );
      if (ext["dependencies"] && (card.blockers ?? 0) > 0)
        parts.push(
          <span key="blocked" className="inline-flex items-center gap-0.5 rounded bg-red-100 px-1 py-0.5 text-red-800 dark:bg-red-950 dark:text-red-200" data-testid="tile-blocked">
            <BanIcon className="size-3.5" aria-hidden="true" />
            {tt("tile.blocked", "Blocked")}
          </span>,
        );
      if (time && time.show_on_tiles !== false && (card.estimate_minutes || card.spent_minutes)) {
        const over = !!card.estimate_minutes && (card.spent_minutes ?? 0) > card.estimate_minutes;
        parts.push(
          <span key="time" className={cn("inline-flex items-center gap-0.5", over && "text-destructive")} data-testid="tile-time">
            <TimerIcon className="size-3.5" aria-hidden="true" />
            {duration(card.spent_minutes ?? 0)}
            {card.estimate_minutes ? ` / ${duration(card.estimate_minutes)}` : ""}
            <span className="sr-only">{tt("tile.time", "Time spent against the estimate")}</span>
          </span>,
        );
      }
      if (ext["repeating-tasks"] && card.repeats)
        parts.push(
          <span key="repeat" title={tt("tile.repeats", "Repeats")} data-testid="tile-repeats">
            <RepeatIcon className="size-3.5" aria-hidden="true" />
            <span className="sr-only">{tt("tile.repeats", "Repeats")}</span>
          </span>,
        );
      return parts.length ? parts : null;
    },
    wip(list, count) {
      if (!ext["wip-limits"] || !list.wip_limit) return null;
      const over = count > list.wip_limit;
      return (
        <span
          className={cn(
            "shrink-0 rounded-full px-2 py-0.5 text-xs tabular-nums",
            over ? "bg-red-100 font-semibold text-red-800 dark:bg-red-950 dark:text-red-200" : "bg-background/70 text-muted-foreground",
          )}
          title={tt("wip.title", "Work-in-progress limit: {{limit}}", { limit: list.wip_limit })}
          data-testid="list-wip"
          data-over={over || undefined}
        >
          {tt("wip.badge", "{{n}}/{{limit}}", { n: count, limit: list.wip_limit })}
          {over && <span className="sr-only">{tt("wip.over", "Over the limit")}</span>}
        </span>
      );
    },
  };
}
