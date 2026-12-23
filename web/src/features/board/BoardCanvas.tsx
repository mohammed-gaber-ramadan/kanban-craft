import { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  closestCenter,
  closestCorners,
  DndContext,
  DragOverlay,
  getFirstCollision,
  KeyboardSensor,
  MouseSensor,
  pointerWithin,
  rectIntersection,
  TouchSensor,
  useSensor,
  useSensors,
  type Active,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type KeyboardCoordinateGetter,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import { arrayMove, horizontalListSortingStrategy, SortableContext, sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import type { BoardDetail } from "@/lib/api";
import { cardsByList, findList, moveInColumns, neighbours, toColumns, type Columns } from "@/lib/board-model";
import { CardTileView } from "./CardTile";
import { Composer } from "./Composer";
import { Lane, LaneOverlay, LIST_PREFIX, listSortId } from "./Lane";
import type { ListMoveRequest, MoveRequest } from "./useBoardActions";

interface Props {
  board: BoardDetail;
  readOnly: boolean;
  onMove: (req: MoveRequest) => void;
  onMoveList: (req: ListMoveRequest) => void;
  onAddCard: (listId: string, title: string) => Promise<void>;
  onAddList: (title: string) => Promise<void>;
  onOpenCard: (cardId: string) => void;
  onRenameList: (listId: string, title: string, version: number) => Promise<void>;
  onArchiveList: (listId: string, title: string) => void;
  workspaceId: string;
  /** Reloads the board after a list action that changed many cards. */
  onRefresh: () => void;
}

const isListDrag = (active: Active | null | undefined) => active?.data.current?.type === "list";
const listIdOf = (id: UniqueIdentifier) => String(id).slice(LIST_PREFIX.length);

/**
 * Lanes with drag and drop for cards and lists (mouse, touch long-press,
 * keyboard). Cards drag by the whole tile; lists drag by the handle in their
 * header, so the two never compete. While dragging a card a local copy of the
 * column order is updated; on drop the move is committed optimistically with the
 * card's (or list's) new neighbours.
 */
export function BoardCanvas(props: Props) {
  const { board, readOnly, onMove, onMoveList, onAddCard, onAddList, onOpenCard, onRenameList, onArchiveList, workspaceId, onRefresh } = props;
  const { t } = useTranslation();
  const baseColumns = useMemo(() => toColumns(board), [board]);
  const [dragColumns, setDragColumns] = useState<Columns | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [activeListId, setActiveListId] = useState<string | null>(null);
  const columns = dragColumns ?? baseColumns;
  const columnsRef = useRef(columns);
  columnsRef.current = columns;
  const grouped = useMemo(() => cardsByList(board, columns), [board, columns]);
  // Pinned lists come first, then the board order.
  const lists = useMemo(
    () => [...board.lists].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || (a.position < b.position ? -1 : 1)),
    [board.lists],
  );
  const listOrder = useRef<string[]>([]);
  listOrder.current = lists.map((l) => l.id);
  const listTitle = useCallback((id: string | undefined) => board.lists.find((l) => l.id === id)?.title ?? "", [board.lists]);
  const itemTitle = useCallback(
    (id: UniqueIdentifier) =>
      String(id).startsWith(LIST_PREFIX) ? listTitle(listIdOf(id)) : (board.cards.find((c) => c.id === id)?.title ?? ""),
    [board.cards, listTitle],
  );

  // The click that ends a mouse drag must not open the card underneath.
  const lastDragEnd = useRef(0);
  const suppressOpen = useCallback(() => Date.now() - lastDragEnd.current < 300, []);

  const isRtl = () => document.documentElement.dir === "rtl";

  // Keyboard: Up/Down reorder cards within a lane (dnd-kit's sortable
  // coordinates); Left/Right move a card to the neighbouring lane, or move a
  // list one place — mirrored in right-to-left layouts.
  const coordinateGetter: KeyboardCoordinateGetter = useCallback((event, args) => {
    const { active, collisionRect, droppableRects } = args.context;
    const horizontal = event.code === "ArrowLeft" || event.code === "ArrowRight";
    if (isListDrag(active)) {
      if (!horizontal) {
        if (event.code === "ArrowUp" || event.code === "ArrowDown") event.preventDefault();
        return undefined;
      }
      event.preventDefault();
      const order = listOrder.current;
      const current = active ? listIdOf(active.id) : "";
      const step = (event.code === "ArrowRight") !== isRtl() ? 1 : -1;
      const target = order[order.indexOf(current) + step];
      const rect = target ? droppableRects.get(listSortId(target)) : undefined;
      return rect ? { x: rect.left, y: rect.top } : undefined;
    }
    if (!horizontal) return sortableKeyboardCoordinates(event, args);
    event.preventDefault();
    if (!active || !collisionRect) return undefined;
    const cols = columnsRef.current;
    const order = listOrder.current;
    const current = findList(cols, String(active.id));
    const step = (event.code === "ArrowRight") !== isRtl() ? 1 : -1;
    const target = current ? order[order.indexOf(current) + step] : undefined;
    if (!target) return undefined;
    const candidates = (cols[target] ?? []).filter((id) => id !== String(active.id));
    let rect = droppableRects.get(target);
    let best = Infinity;
    for (const id of candidates) {
      const r = droppableRects.get(id);
      if (r && Math.abs(r.top - collisionRect.top) < best) {
        best = Math.abs(r.top - collisionRect.top);
        rect = r;
      }
    }
    return rect ? { x: rect.left, y: rect.top } : undefined;
  }, []);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    // Space picks up and drops; Enter is kept for opening a card.
    useSensor(KeyboardSensor, {
      coordinateGetter,
      keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space"] },
    }),
  );

  // Lists collide only with lists. Cards: prefer the card under the pointer; over
  // a lane's empty space, the nearest card in that lane; an empty lane last.
  // Keyboard dragging has no pointer and uses closest corners.
  const collisionDetection: CollisionDetection = useCallback((args) => {
    if (isListDrag(args.active)) {
      return closestCenter({
        ...args,
        droppableContainers: args.droppableContainers.filter((c) => c.data.current?.type === "list"),
      });
    }
    const cardArgs = { ...args, droppableContainers: args.droppableContainers.filter((c) => c.data.current?.type !== "list") };
    if (!args.pointerCoordinates) return closestCorners(cardArgs);
    const within = pointerWithin(cardArgs);
    const hits = within.length > 0 ? within : rectIntersection(cardArgs);
    const first = getFirstCollision(hits, "id");
    if (first == null) return closestCorners(cardArgs);
    const laneCards = columnsRef.current[String(first)];
    if (laneCards) {
      if (laneCards.length > 0) {
        const inner = closestCenter({
          ...cardArgs,
          droppableContainers: cardArgs.droppableContainers.filter((c) => laneCards.includes(String(c.id))),
        });
        if (inner.length > 0) return inner;
      }
      return [{ id: first }];
    }
    return [{ id: first }];
  }, []);

  const resolveList = (cols: Columns, overId: string) => (cols[overId] ? overId : findList(cols, overId));

  function onDragStart(e: DragStartEvent) {
    if (isListDrag(e.active)) {
      setActiveListId(listIdOf(e.active.id));
      return;
    }
    setActiveId(String(e.active.id));
    setDragColumns(baseColumns);
  }

  function onDragOver({ active, over }: DragOverEvent) {
    if (!over || isListDrag(active)) return;
    setDragColumns((cols) => {
      const current = cols ?? baseColumns;
      const activeKey = String(active.id);
      const overKey = String(over.id);
      const from = findList(current, activeKey);
      const to = resolveList(current, overKey);
      if (!from || !to || from === to) return current;
      const targetIds = current[to]!;
      let index = targetIds.length;
      if (!current[overKey]) {
        const overIndex = targetIds.indexOf(overKey);
        const activeRect = active.rect.current.translated;
        const below = activeRect && activeRect.top > over.rect.top + over.rect.height / 2;
        index = overIndex + (below ? 1 : 0);
      }
      return moveInColumns(current, activeKey, to, index);
    });
  }

  function endListDrag({ active, over }: DragEndEvent) {
    setActiveListId(null);
    if (!over || !String(over.id).startsWith(LIST_PREFIX)) return;
    const from = listIdOf(active.id);
    const to = listIdOf(over.id);
    if (from === to) return;
    const order = listOrder.current;
    const next = arrayMove(order, order.indexOf(from), order.indexOf(to));
    const i = next.indexOf(from);
    onMoveList({ listId: from, prevId: i > 0 ? next[i - 1]! : null, nextId: i < next.length - 1 ? next[i + 1]! : null });
  }

  function onDragEnd(e: DragEndEvent) {
    lastDragEnd.current = Date.now();
    if (isListDrag(e.active)) {
      endListDrag(e);
      return;
    }
    const { active, over } = e;
    const cardId = String(active.id);
    let final = dragColumns ?? baseColumns;
    if (over) {
      const overKey = String(over.id);
      const list = findList(final, cardId);
      const overList = resolveList(final, overKey);
      if (list && list === overList && overKey !== cardId && !final[overKey]) {
        const ids = final[list]!;
        final = { ...final, [list]: arrayMove(ids, ids.indexOf(cardId), ids.indexOf(overKey)) };
      }
    }
    setActiveId(null);
    setDragColumns(null);
    if (!over) return;
    const toList = findList(final, cardId);
    const fromList = findList(baseColumns, cardId);
    if (!toList || !fromList) return;
    const unchanged = toList === fromList && baseColumns[fromList]!.indexOf(cardId) === final[toList]!.indexOf(cardId);
    if (unchanged) return;
    const { prev_card_id, next_card_id } = neighbours(final, toList, cardId);
    onMove({ cardId, toListId: toList, prevId: prev_card_id, nextId: next_card_id });
  }

  function onDragCancel() {
    lastDragEnd.current = Date.now();
    setActiveId(null);
    setActiveListId(null);
    setDragColumns(null);
  }

  const position = (cols: Columns, id: UniqueIdentifier) => {
    if (String(id).startsWith(LIST_PREFIX)) {
      const order = listOrder.current;
      return { list: "", position: order.indexOf(listIdOf(id)) + 1, total: order.length };
    }
    const list = findList(cols, String(id));
    const ids = list ? cols[list]! : [];
    return { list: listTitle(list), position: ids.indexOf(String(id)) + 1, total: ids.length };
  };

  const announcements: Announcements = {
    onDragStart: ({ active }) => t("dnd.picked", { card: itemTitle(active.id) }),
    onDragOver: ({ active, over }) => {
      if (isListDrag(active)) {
        const order = listOrder.current;
        const target = over ? order.indexOf(listIdOf(over.id)) + 1 : order.indexOf(listIdOf(active.id)) + 1;
        return t("dnd.listOver", { card: itemTitle(active.id), position: target, total: order.length });
      }
      return t("dnd.over", { card: itemTitle(active.id), ...position(columns, active.id) });
    },
    onDragEnd: ({ active, over }) => {
      if (isListDrag(active)) {
        const order = listOrder.current;
        const target = over ? order.indexOf(listIdOf(over.id)) + 1 : order.indexOf(listIdOf(active.id)) + 1;
        return t("dnd.listDropped", { card: itemTitle(active.id), position: target, total: order.length });
      }
      return t("dnd.dropped", { card: itemTitle(active.id), ...position(columns, active.id) });
    },
    onDragCancel: ({ active }) => t("dnd.cancelled", { card: itemTitle(active.id) }),
  };

  const activeCard = activeId ? board.cards.find((c) => c.id === activeId) : undefined;
  const activeList = activeListId ? board.lists.find((l) => l.id === activeListId) : undefined;

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collisionDetection}
      // Narrow edge zones so a finger resting over the next lane's visible edge
      // on a phone doesn't race the board to its far end.
      autoScroll={{ threshold: { x: 0.08, y: 0.12 }, acceleration: 6 }}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={onDragCancel}
      accessibility={{ announcements, screenReaderInstructions: { draggable: t("dnd.instructions") } }}
    >
      <div
        className="flex min-h-0 flex-1 snap-x snap-mandatory items-start gap-3 overflow-x-auto overscroll-x-contain px-4 pt-4 pb-6 select-none sm:snap-none sm:px-6 [&_input]:select-text [&_textarea]:select-text"
        data-testid="board-canvas"
        data-dnd-state={activeId || activeListId ? "dragging" : "idle"}
      >
        <SortableContext items={lists.map((l) => listSortId(l.id))} strategy={horizontalListSortingStrategy}>
          {lists.map((list) => (
            <Lane
              key={list.id}
              list={list}
              cards={grouped[list.id] ?? []}
              readOnly={readOnly}
              onAddCard={onAddCard}
              onOpenCard={onOpenCard}
              onRename={onRenameList}
              onArchive={onArchiveList}
              suppressOpen={suppressOpen}
              workspaceId={workspaceId}
              boardId={board.id}
              onRefresh={onRefresh}
            />
          ))}
        </SortableContext>
        {!readOnly && (
          <div className="w-[min(85vw,20rem)] shrink-0 snap-start rounded-xl bg-lane/90 p-2 shadow-sm ring-1 ring-black/5 sm:w-68 dark:ring-white/5">
            <Composer
              openLabel={t("board.addList")}
              inputLabel={t("board.listTitle")}
              placeholder={t("board.listPlaceholder")}
              submitLabel={t("board.saveList")}
              maxLength={120}
              onSubmit={onAddList}
              testId="add-list"
            />
          </div>
        )}
        {lists.length === 0 && readOnly && <p className="rounded-lg bg-background/95 px-3 py-2 text-sm text-muted-foreground">{t("board.emptyBoard")}</p>}
      </div>
      {/* No drop animation: a new drag can start the instant the previous one ends. */}
      <DragOverlay dropAnimation={null}>
        {activeCard ? <CardTileView card={activeCard} lifted /> : null}
        {activeList ? <LaneOverlay list={activeList} count={(grouped[activeList.id] ?? []).length} /> : null}
      </DragOverlay>
    </DndContext>
  );
}
