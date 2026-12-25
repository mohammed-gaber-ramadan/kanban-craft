import { lazy, memo, Suspense, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useDroppable } from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { EyeIcon, GripVerticalIcon, MoreHorizontalIcon, PinIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Card, List } from "@/lib/api";
import { cn } from "@/lib/utils";
import { SortableCard } from "./CardTile";
import { Composer } from "./Composer";
import { isTemp } from "./useBoardActions";

// The actions menu (Base UI Menu + floating-ui) loads when a list menu is first opened.
import { useBoardMeta } from "./boardMeta";

const ListMenu = lazy(() => import("./ListMenu"));

export const LIST_PREFIX = "list:";
export const listSortId = (id: string) => `${LIST_PREFIX}${id}`;

interface Props {
  list: List;
  cards: Card[];
  readOnly: boolean;
  onAddCard: (listId: string, title: string) => Promise<void>;
  onOpenCard: (cardId: string) => void;
  onRename: (listId: string, title: string, version: number) => Promise<void>;
  onArchive: (listId: string, title: string) => void;
  suppressOpen: () => boolean;
  workspaceId: string;
  boardId: string;
  onRefresh: () => void;
}

/** List header: title (inline rename), card count, drag handle and actions menu. */
function LaneHeader({
  list,
  count,
  readOnly,
  handle,
  onRename,
  onArchive,
  workspaceId,
  boardId,
  onRefresh,
  onAddCard,
}: {
  list: List;
  count: number;
  readOnly: boolean;
  handle: ReactNode;
  onRename: Props["onRename"];
  onArchive: Props["onArchive"];
  workspaceId: string;
  boardId: string;
  onRefresh: () => void;
  onAddCard: () => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const { extras } = useBoardMeta();
  const [value, setValue] = useState(list.title);
  const inputRef = useRef<HTMLInputElement>(null);
  const headingId = `lane-${list.id}-title`;
  const [menuLoaded, setMenuLoaded] = useState(false);
  const menuButton = (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={t("list.actions", { list: list.title })}
      aria-haspopup="menu"
      aria-expanded={false}
      data-testid="list-menu"
      onClick={() => setMenuLoaded(true)}
    >
      <MoreHorizontalIcon aria-hidden="true" />
    </Button>
  );

  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const title = value.trim();
    if (!title || title === list.title) {
      setEditing(false);
      setValue(list.title);
      return;
    }
    try {
      await onRename(list.id, title, list.version);
      setEditing(false);
    } catch {
      inputRef.current?.focus();
    }
  }

  return (
    <header className="flex items-center gap-1 px-2 pt-2 pb-1.5">
      {handle}
      {editing ? (
        <form onSubmit={submit} className="min-w-0 flex-1">
          <Input
            ref={inputRef}
            aria-label={t("list.renameLabel")}
            value={value}
            maxLength={120}
            dir="auto"
            className="h-8 bg-card text-sm font-semibold"
            onChange={(e) => setValue(e.target.value)}
            onBlur={(e) => void submit(e as unknown as FormEvent)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                setEditing(false);
                setValue(list.title);
              }
            }}
          />
        </form>
      ) : (
        <h2
          id={headingId}
          className={cn("min-w-0 flex-1 truncate px-1 text-sm font-semibold", !readOnly && "cursor-text")}
          dir="auto"
          onDoubleClick={() => !readOnly && setEditing(true)}
        >
          {list.title}
        </h2>
      )}
      {list.pinned && (
        <span title={t("listMenu.pinnedBadge")} className="shrink-0 text-muted-foreground" data-testid="list-pinned">
          <PinIcon className="size-3.5" aria-hidden="true" />
          <span className="sr-only">{t("listMenu.pinnedBadge")}</span>
        </span>
      )}
      {list.watching && (
        <span title={t("listMenu.watchingBadge")} className="shrink-0 text-muted-foreground" data-testid="list-watching">
          <EyeIcon className="size-3.5" aria-hidden="true" />
          <span className="sr-only">{t("listMenu.watchingBadge")}</span>
        </span>
      )}
      <span className="shrink-0 rounded-full bg-background/70 px-2 py-0.5 text-xs text-muted-foreground tabular-nums">
        {t("board.cardCount", { count })}
      </span>
      {extras?.wip(list, count)}
      {!readOnly && (menuLoaded ? (
        <Suspense fallback={menuButton}>
          <ListMenu
            list={list}
            workspaceId={workspaceId}
            boardId={boardId}
            cardCount={count}
            defaultOpen
            onAddCard={onAddCard}
            onRename={() => setEditing(true)}
            onArchive={() => onArchive(list.id, list.title)}
            onRefresh={onRefresh}
          />
        </Suspense>
      ) : (
        menuButton
      ))}
    </header>
  );
}

export const Lane = memo(function Lane({ list, cards, readOnly, onAddCard, onOpenCard, onRename, onArchive, suppressOpen, workspaceId, boardId, onRefresh }: Props) {
  const { t } = useTranslation();
  const [composeRequest, setComposeRequest] = useState(0);
  const temp = isTemp(list.id);
  const sortable = useSortable({ id: listSortId(list.id), data: { type: "list", listId: list.id }, disabled: readOnly || temp });
  const { setNodeRef: setDropRef, isOver } = useDroppable({ id: list.id, data: { type: "lane", listId: list.id } });
  const headingId = `lane-${list.id}-title`;

  const handle = !readOnly ? (
    <button
      type="button"
      ref={sortable.setActivatorNodeRef}
      {...sortable.attributes}
      {...sortable.listeners}
      aria-label={t("list.dragHandle", { list: list.title })}
      aria-roledescription="sortable"
      data-testid="list-handle"
      className="grid size-7 shrink-0 cursor-grab touch-manipulation place-items-center rounded-md text-muted-foreground outline-none hover:bg-background/60 focus-visible:ring-2 focus-visible:ring-ring"
    >
      <GripVerticalIcon className="size-4" aria-hidden="true" />
    </button>
  ) : null;

  return (
    <section
      ref={sortable.setNodeRef}
      style={{ transform: CSS.Translate.toString(sortable.transform), transition: sortable.transition }}
      aria-labelledby={headingId}
      data-testid="lane"
      data-list-title={list.title}
      data-list-id={list.id}
      className={cn(
        "flex max-h-full w-[min(85vw,20rem)] shrink-0 snap-start flex-col rounded-xl bg-lane text-lane-foreground shadow-sm ring-1 ring-black/5 sm:w-68 dark:ring-white/5",
        sortable.isDragging && "opacity-40",
      )}
    >
      <LaneHeader
        list={list}
        count={cards.length}
        readOnly={readOnly}
        handle={handle}
        onRename={onRename}
        onArchive={onArchive}
        workspaceId={workspaceId}
        boardId={boardId}
        onRefresh={onRefresh}
        onAddCard={() => setComposeRequest((n) => n + 1)}
      />
      <SortableContext id={list.id} items={cards.map((c) => c.id)} strategy={verticalListSortingStrategy}>
        <ol
          ref={setDropRef}
          className={cn(
            "flex min-h-14 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2 transition-colors",
            isOver && "rounded-lg bg-primary/5",
          )}
        >
          {cards.map((card) => (
            <SortableCard
              key={card.id}
              card={card}
              disabled={readOnly || isTemp(card.id)}
              pending={isTemp(card.id)}
              onOpen={onOpenCard}
              suppressOpen={suppressOpen}
            />
          ))}
          {cards.length === 0 && (
            <li
              aria-hidden="true"
              className="grid h-14 place-items-center rounded-md border border-dashed border-foreground/15 text-xs text-muted-foreground"
            >
              {t("board.emptyList")}
            </li>
          )}
        </ol>
      </SortableContext>
      {!readOnly && (
        <div className="px-2 pb-2">
          <Composer
            openLabel={t("board.addCard")}
            inputLabel={t("board.cardTitle")}
            placeholder={t("board.cardPlaceholder")}
            submitLabel={t("board.saveCard")}
            maxLength={512}
            disabled={temp}
            onSubmit={(title) => onAddCard(list.id, title)}
            testId="add-card"
            several
            openRequest={composeRequest}
          />
        </div>
      )}
    </section>
  );
});

/** Lightweight lane used inside the drag overlay while a list is being moved. */
export function LaneOverlay({ list, count }: { list: List; count: number }) {
  const { t } = useTranslation();
  return (
    <div className="w-[min(85vw,20rem)] rotate-[1.5deg] rounded-xl bg-lane p-3 shadow-lifted sm:w-68 rtl:-rotate-[1.5deg]">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-semibold" dir="auto">
          {list.title}
        </span>
        <span className="text-xs text-muted-foreground">{t("board.cardCount", { count })}</span>
      </div>
    </div>
  );
}
