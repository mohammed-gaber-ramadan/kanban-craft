// How a card in the Table is linked to others: a small button under its title
// that is only there when it has links, and what they are when it is opened.
import "@/lib/i18n-extra";
import { useState } from "react";
import { CircleCheckIcon, CircleIcon, Link2Icon } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { shortDate } from "@/lib/dates";
import { goToCard } from "@/lib/links";
import { cn } from "@/lib/utils";
import { relationName, type Relation } from "@/features/card/relationName";
import { useText } from "@/features/v3/text";
import type { Edge, End } from "./TimelineDependencies";

export interface Linked {
  relation: Relation;
  card: End & { board_id?: string };
}

const ORDER: Relation[] = ["blocked_by", "blocks", "duplicate_of", "has_duplicate", "related", "item_of"];

/** Every card's links, as that card sees them. */
export function linksByCard(edges: Edge[]): Map<string, Linked[]> {
  const out = new Map<string, Linked[]>();
  const add = (id: string, relation: Relation, card: End) => {
    const all = out.get(id) ?? [];
    all.push({ relation, card });
    out.set(id, all);
  };
  for (const { kind, from, to } of edges) {
    if (kind === "waits") {
      add(to.id, "blocked_by", from);
      add(from.id, "blocks", to);
    } else if (kind === "duplicate") {
      add(from.id, "duplicate_of", to);
      add(to.id, "has_duplicate", from);
    } else if (kind === "related") {
      add(from.id, "related", to);
      add(to.id, "related", from);
    } else add(from.id, "item_of", to);
  }
  for (const all of out.values()) all.sort((a, b) => ORDER.indexOf(a.relation) - ORDER.indexOf(b.relation) || a.card.title.localeCompare(b.card.title));
  return out;
}

export function LinkedCards({ workspaceId, title, done, links, onOpenCard }: { workspaceId: string; title: string; done: boolean; links: Linked[]; onOpenCard: (id: string) => void }) {
  const { tt } = useText();
  const [open, setOpen] = useState(false);
  const blocked = !done && links.some((l) => l.relation === "blocked_by" && !l.card.due_complete);
  const count = tt("table.links", "{{count}} linked cards", { one: "{{count}} linked card", count: links.length });
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className={cn(
          "mt-1 inline-flex min-h-6 items-center gap-1 rounded-md px-1.5 text-xs font-normal outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11",
          blocked ? "bg-red-100 font-medium text-red-800 hover:bg-red-200 dark:bg-red-950 dark:text-red-200 dark:hover:bg-red-900" : "bg-muted text-muted-foreground hover:text-foreground",
        )}
        data-testid="table-links"
      >
        <Link2Icon className="size-3.5" aria-hidden="true" />
        {blocked && <span>{tt("tile.blocked", "Blocked")} ·</span>}
        {count}
        <span className="sr-only">: {title}</span>
      </PopoverTrigger>
      <PopoverContent title={tt("deps.title", "Linked cards")} data-testid="table-links-list">
        <ul className="grid grid-cols-1 gap-0.5">
          {links.map((l) => {
            const Icon = l.card.due_complete ? CircleCheckIcon : CircleIcon;
            const waits = l.relation === "blocked_by" && !l.card.due_complete;
            return (
              <li key={`${l.relation}:${l.card.id}`}>
                <button
                  type="button"
                  className="flex min-h-11 w-full min-w-0 items-start gap-2 rounded-md px-2 py-1.5 text-start outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => {
                    setOpen(false);
                    if (l.card.place && l.card.board_id) goToCard(workspaceId, l.card.board_id, l.card.id);
                    else onOpenCard(l.card.id);
                  }}
                  data-testid="table-link"
                  data-relation={l.relation}
                >
                  <Icon className={cn("mt-0.5 size-4 shrink-0", l.card.due_complete ? "text-moss" : waits ? "text-destructive" : "text-muted-foreground")} aria-hidden="true" />
                  <span className="min-w-0">
                    <span className={cn("block text-xs", waits ? "font-medium text-red-800 dark:text-red-200" : "text-muted-foreground")}>{relationName(l.relation, tt)}</span>
                    <span className="block text-sm wrap-anywhere" dir="auto">
                      {l.card.title}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {[l.card.due_complete ? tt("rel.complete", "Complete") : tt("rel.notComplete", "Not complete"), l.card.due_at ? tt("table.linkDue", "due {{date}}", { date: shortDate(l.card.due_at) }) : "", l.card.place]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
