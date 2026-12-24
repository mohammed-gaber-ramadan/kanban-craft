import { memo, type KeyboardEvent, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { AlignLeftIcon, CheckSquareIcon, ClockIcon, EyeIcon, MessageSquareIcon, PaperclipIcon } from "lucide-react";
import type { Card } from "@/lib/api";
import { dueState, shortDate } from "@/lib/dates";
import { labelColor } from "@/lib/labels";
import { PRIORITY_KEY, PriorityIcon, priorityOf } from "@/lib/priority";
import { cn } from "@/lib/utils";
import { useBoardMeta } from "./boardMeta";

interface TileProps {
  card: Card;
  lifted?: boolean;
  pending?: boolean;
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");

const DUE_STYLE = {
  complete: "bg-moss/15 text-emerald-900 dark:text-emerald-200",
  overdue: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200",
  soon: "bg-amber/20 text-foreground",
  later: "text-muted-foreground",
} as const;

/** Labels, dates, counts and assignees under the title. */
function Badges({ card }: { card: Card }) {
  const { t } = useTranslation();
  const { labels, people, extras } = useBoardMeta();
  const more = extras?.tile(card);
  const cardLabels = (card.labels ?? []).map((id) => labels.get(id)).filter((l) => l !== undefined);
  const assignees = (card.assignees ?? []).map((id) => people.get(id)).filter((p) => p !== undefined);
  const due = dueState(card.due_at, card.due_complete);
  const checklist = card.checklist_total ?? 0;
  const priority = priorityOf(card.priority);
  const icons =
    !!more ||
    priority > 0 || due || card.has_description || card.watching || (card.comments ?? 0) > 0 || (card.attachments ?? 0) > 0 || checklist > 0;
  return (
    <>
      {cardLabels.length > 0 && (
        <span className="mb-1.5 flex flex-wrap gap-1">
          {cardLabels.map((l) => {
            const c = labelColor(l.color);
            const colour = t(`labels.color.${c.id}`);
            return (
              <span
                key={l.id}
                data-label-color={c.id}
                className="label-chip h-2 min-w-10 rounded-full"
                style={{ background: c.bg }}
                title={l.name ? `${l.name} (${colour})` : colour}
              >
                <span className="sr-only">{l.name ? `${l.name}, ${colour}` : colour}</span>
              </span>
            );
          })}
        </span>
      )}
      <span className="block break-words whitespace-pre-wrap" dir="auto">
        {card.title}
      </span>
      {(icons || assignees.length > 0) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          {priority > 0 && (
            <span className="inline-flex items-center gap-0.5" title={t(`priority.${PRIORITY_KEY[priority]}`)} data-testid="tile-priority" data-priority={priority}>
              <PriorityIcon priority={priority} />
              <span className="sr-only">{t(`priority.${PRIORITY_KEY[priority]}`)}</span>
            </span>
          )}
          {due && card.due_at && (
            <span className={cn("inline-flex items-center gap-1 rounded px-1 py-0.5", DUE_STYLE[due])} data-testid="tile-due" data-due={due}>
              <ClockIcon className="size-3.5" aria-hidden="true" />
              {shortDate(card.due_at)}
              <span className="sr-only">{t(`due.${due}`)}</span>
            </span>
          )}
          {card.watching && (
            <span title={t("tile.watching")}>
              <EyeIcon className="size-3.5" aria-hidden="true" />
              <span className="sr-only">{t("tile.watching")}</span>
            </span>
          )}
          {card.has_description && (
            <span title={t("tile.description")}>
              <AlignLeftIcon className="size-3.5" aria-hidden="true" />
              <span className="sr-only">{t("tile.description")}</span>
            </span>
          )}
          {(card.comments ?? 0) > 0 && (
            <span className="inline-flex items-center gap-0.5" title={t("tile.comments", { count: card.comments })}>
              <MessageSquareIcon className="size-3.5" aria-hidden="true" />
              {card.comments}
              <span className="sr-only">{t("tile.comments", { count: card.comments })}</span>
            </span>
          )}
          {(card.attachments ?? 0) > 0 && (
            <span className="inline-flex items-center gap-0.5" title={t("tile.attachments", { count: card.attachments })}>
              <PaperclipIcon className="size-3.5" aria-hidden="true" />
              {card.attachments}
              <span className="sr-only">{t("tile.attachments", { count: card.attachments })}</span>
            </span>
          )}
          {checklist > 0 && (
            <span
              className={cn(
                "inline-flex items-center gap-0.5 rounded px-1 py-0.5",
                card.checklist_done === checklist && "bg-moss/15 text-emerald-900 dark:text-emerald-200",
              )}
              data-testid="tile-checklist"
            >
              <CheckSquareIcon className="size-3.5" aria-hidden="true" />
              {card.checklist_done ?? 0}/{checklist}
              <span className="sr-only">{t("tile.checklist")}</span>
            </span>
          )}
          {more}
          {assignees.length > 0 && (
            <span className="ms-auto flex -space-x-1.5 rtl:space-x-reverse" data-testid="tile-assignees">
              {assignees.slice(0, 3).map((p) => (
                <span
                  key={p.id}
                  title={p.display_name}
                  className="grid size-6 place-items-center rounded-full bg-primary text-[10px] font-semibold text-primary-foreground ring-2 ring-card"
                >
                  <span aria-hidden="true">{initials(p.display_name)}</span>
                  <span className="sr-only">{p.display_name}</span>
                </span>
              ))}
              {assignees.length > 3 && (
                <span className="grid size-6 place-items-center rounded-full bg-muted text-[10px] font-semibold ring-2 ring-card">
                  +{assignees.length - 3}
                </span>
              )}
            </span>
          )}
        </div>
      )}
    </>
  );
}

/** The visual card tile (also used inside the drag overlay). */
export function CardTileView({ card, lifted, pending }: TileProps) {
  return (
    <div
      className={cn(
        "relative rounded-md border border-transparent bg-card px-3 py-2.5 text-tile text-card-foreground shadow-tile transition-colors",
        "before:absolute before:inset-y-2 before:start-0 before:w-[3px] before:rounded-full before:bg-primary/60",
        !lifted && "group-hover:border-primary/30",
        lifted && "rotate-[2deg] cursor-grabbing border-primary/40 shadow-lifted rtl:-rotate-[2deg]",
        pending && "opacity-70",
        card.due_complete && "opacity-90",
      )}
    >
      <Badges card={card} />
    </div>
  );
}

interface SortableProps {
  card: Card;
  disabled: boolean;
  pending: boolean;
  onOpen: (cardId: string) => void;
  /** True right after a drag ended, so the click that ends a drag does not open the card. */
  suppressOpen: () => boolean;
}

/**
 * A list item wrapping the card control: the `<li>` keeps list semantics for
 * assistive technology; the inner element is the focusable drag handle that also
 * opens the card (click, or Enter — Space is reserved for keyboard dragging).
 */
export const SortableCard = memo(function SortableCard({ card, disabled, pending, onOpen, suppressOpen }: SortableProps) {
  const { t } = useTranslation();
  const { labels, people, selecting, selected, toggleSelected, dragLocked } = useBoardMeta();
  const isSelected = !!selected?.has(card.id);
  // The tile is one button: its name carries the badges for screen readers.
  const summary = [
    t("card.open", { card: card.title }),
    ...(priorityOf(card.priority) > 0 ? [t(`priority.${PRIORITY_KEY[priorityOf(card.priority)]}`)] : []),
    ...(card.labels ?? []).map((id) => labels.get(id)).filter((l) => l !== undefined).map((l) => `${t("tile.label")} ${l.name || t(`labels.color.${l.color}`)}`),
    ...(card.due_at ? [`${t(`due.${dueState(card.due_at, card.due_complete) ?? "later"}`)} ${shortDate(card.due_at)}`] : []),
    ...((card.checklist_total ?? 0) > 0 ? [t("tile.checklistOf", { done: card.checklist_done ?? 0, total: card.checklist_total })] : []),
    ...((card.comments ?? 0) > 0 ? [t("tile.comments", { count: card.comments })] : []),
    ...((card.attachments ?? 0) > 0 ? [t("tile.attachments", { count: card.attachments })] : []),
    ...((card.assignees ?? []).length > 0
      ? [t("tile.assignedTo", { names: (card.assignees ?? []).map((id) => people.get(id)?.display_name).filter(Boolean).join(", ") })]
      : []),
  ].join(". ");
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: card.id,
    disabled: disabled || !!dragLocked || !!selecting,
    data: { type: "card", listId: card.list_id },
  });
  const open = () => {
    if (pending || suppressOpen()) return;
    if (selecting) toggleSelected?.(card.id);
    else onOpen(card.id);
  };
  const locked = disabled || !!dragLocked || !!selecting;
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    listeners?.onKeyDown?.(e);
    if (e.key === "Enter" && !e.defaultPrevented) {
      e.preventDefault();
      open();
    }
  };
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn("group", isDragging && "opacity-35")}
    >
      <div
        className={cn(
          "relative touch-manipulation rounded-md outline-none select-none focus-visible:ring-2 focus-visible:ring-ring",
          locked ? "cursor-pointer" : "cursor-grab",
          isSelected && "ring-2 ring-primary ring-offset-1 ring-offset-lane",
        )}
        data-testid="card"
        data-card-id={card.id}
        data-card-title={card.title}
        {...attributes}
        {...listeners}
        // A read-only card cannot be dragged but can still be opened: it is not
        // "disabled", and it is only announced as sortable when it is.
        aria-disabled={undefined}
        aria-roledescription={locked ? undefined : attributes["aria-roledescription"]}
        aria-describedby={locked ? undefined : attributes["aria-describedby"]}
        aria-pressed={selecting ? isSelected : undefined}
        data-selected={isSelected || undefined}
        role="button"
        tabIndex={0}
        aria-label={selecting ? t("select.card", { card: summary }) : summary}
        onKeyDown={onKeyDown}
        onClick={(e: MouseEvent) => {
          e.preventDefault();
          open();
        }}
      >
        <CardTileView card={card} pending={pending} />
        {selecting && (
          <span
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute end-1.5 top-1.5 grid size-5 place-items-center rounded-full border-2 bg-card",
              isSelected ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/50",
            )}
          >
            {isSelected && (
              <svg viewBox="0 0 12 12" className="size-3" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M2.5 6.5 5 9l4.5-6" />
              </svg>
            )}
          </span>
        )}
      </div>
    </li>
  );
});
