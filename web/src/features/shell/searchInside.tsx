// Search results from inside cards: comments and replies, attachments by name,
// and checklist items. Each row says which card and board it is in, and opens
// the card at that very place.
import { CheckIcon, FileTextIcon, ImageIcon, LinkIcon, MessageSquareIcon, SquareCheckIcon, SquareIcon } from "lucide-react";
import type { SearchInside, SearchResults } from "@/lib/api";
import { shortDate } from "@/lib/dates";
import { goToCard } from "@/lib/links";
import { cn } from "@/lib/utils";
import { Marked } from "@/features/views/shared";
import type { useText } from "@/features/v3/text";
import type { Item } from "./CommandPalette";

const iconClass = "size-4 text-muted-foreground";

export function insideItems(r: SearchResults, tt: ReturnType<typeof useText>["tt"], close: () => void): Item[] {
  const row = (kind: "comment" | "attachment" | "item", group: string, x: SearchInside, icon: Item["icon"], about: string[]): Item => ({
    id: `in-${kind}-${x.id}`,
    group,
    text: x.text,
    icon,
    label: (
      <span className="grid min-w-0 gap-0.5">
        <span className={cn(kind === "comment" ? "line-clamp-2 whitespace-normal" : "truncate", kind === "item" && x.done && "text-muted-foreground line-through")} dir="auto">
          <Marked text={x.text} />
        </span>
        <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground" data-testid="palette-where">
          {x.card_done && <CheckIcon className="size-3 shrink-0" aria-label={tt("find.cardDone", "Completed card")} />}
          <span className="truncate">
            <span className="font-medium">{x.card_title}</span>
            {` · ${x.board_title} · ${x.workspace_name}`}
          </span>
        </span>
      </span>
    ),
    hint: (
      <span className="grid justify-items-end">
        {about.map((a) => (
          <span key={a} className="max-w-full truncate">
            {a}
          </span>
        ))}
        {x.more > 0 && <span data-testid="palette-more">{tt("find.more", "{{count}} more in this card", { count: x.more })}</span>}
      </span>
    ),
    run: () => {
      close();
      goToCard(x.workspace_id, x.board_id, x.card_id, `${kind}:${x.id}`);
    },
  });
  return [
    ...(r.comments ?? []).map((x) =>
      row("comment", tt("find.comments", "Comments"), x, <MessageSquareIcon className={iconClass} aria-hidden="true" />, [
        ...(x.person ? [x.person] : []),
        shortDate(x.created_at),
      ]),
    ),
    ...(r.files ?? []).map((x) => {
      const Icon = x.is_link ? LinkIcon : x.content_type?.startsWith("image/") ? ImageIcon : FileTextIcon;
      const type = x.is_link ? tt("find.link", "Link") : (/\.([a-z0-9]{1,5})$/i.exec(x.text.replace(/[\uE000\uE001]/g, ""))?.[1]?.toUpperCase() ?? tt("find.file", "File"));
      return row("attachment", tt("find.files", "Attachments"), x, <Icon className={iconClass} aria-hidden="true" />, [type]);
    }),
    ...(r.items ?? []).map((x) => {
      const Icon = x.done ? SquareCheckIcon : SquareIcon;
      return row("item", tt("find.items", "Checklist items"), x, <Icon className={iconClass} role="img" aria-label={x.done ? tt("find.done", "Done") : tt("find.open", "Open")} />, [
        ...(x.checklist_title ? [x.checklist_title] : []),
        ...(x.person || (x.due_at && !x.done) ? [[x.person, x.due_at && !x.done ? tt("find.due", "due {{date}}", { date: shortDate(x.due_at) }) : ""].filter(Boolean).join(" · ")] : []),
      ]);
    }),
  ];
}
