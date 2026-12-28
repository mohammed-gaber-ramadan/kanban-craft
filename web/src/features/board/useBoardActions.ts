// Optimistic board mutations with rollback (FR-COL-02).
import { useCallback, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "@/lib/toast";
import { api, ApiError, type BoardData, type BoardDetail, type Card } from "@/lib/api";
import { appendCard, applyListMove, applyMove } from "@/lib/board-model";
import { keyBetween } from "@/lib/position";
import { keys } from "@/app/queries";
import { errorMessage } from "@/app/errors";

export interface MoveRequest {
  cardId: string;
  toListId: string;
  prevId: string | null;
  nextId: string | null;
}

export interface ListMoveRequest {
  listId: string;
  prevId: string | null;
  nextId: string | null;
}

/** How long Undo stays available after archiving (PRD §4.5). */
export const UNDO_MS = 6000;

let tempCounter = 0;
const tempId = (kind: string) => `temp-${kind}-${Date.now()}-${tempCounter++}`;
export const isTemp = (id: string) => id.startsWith("temp-");

export function useBoardActions(workspaceId: string, boardId: string) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const key = keys.board(workspaceId, boardId);
  const pending = useRef(0);

  const update = useCallback(
    (fn: (b: BoardDetail) => BoardDetail) =>
      qc.setQueryData<BoardData>(key, (old) => (old ? { ...old, board: fn(old.board) } : old)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [qc, workspaceId, boardId],
  );

  const refresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: key });
    void qc.invalidateQueries({ queryKey: keys.archived(workspaceId, boardId) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qc, workspaceId, boardId]);

  /** Updates (or inserts) a card row in the cached board, keeping its badges. */
  const putCard = useCallback(
    (card: Card) =>
      update((b) => ({
        ...b,
        cards: b.cards.some((c) => c.id === card.id)
          ? b.cards.map((c) => (c.id === card.id ? { ...c, ...card } : c))
          : [...b.cards, card],
      })),
    [update],
  );

  const moveCard = useCallback(
    (req: MoveRequest) => {
      const snapshot = qc.getQueryData<BoardData>(key);
      if (!snapshot) return;
      update((b) => applyMove(b, req.cardId, req.toListId, req.prevId, req.nextId));
      pending.current += 1;
      api
        .moveCard(workspaceId, boardId, req.cardId, {
          to_list_id: req.toListId,
          prev_card_id: req.prevId,
          next_card_id: req.nextId,
        })
        .then(putCard)
        .catch((err: unknown) => {
          // Roll back to the state before this move when it was the only one in
          // flight; otherwise resynchronise from the server.
          if (pending.current === 1 && !(err instanceof ApiError && err.status === 409)) {
            qc.setQueryData(key, snapshot);
          } else {
            refresh();
          }
          toast.error(t("board.moveFailed"), {
            description: errorMessage(t, err),
            action: { label: t("board.retry"), onClick: () => moveCard(req) },
          });
        })
        .finally(() => {
          pending.current -= 1;
        });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [qc, update, putCard, refresh, workspaceId, boardId, t],
  );

  const moveList = useCallback(
    (req: ListMoveRequest) => {
      const snapshot = qc.getQueryData<BoardData>(key);
      if (!snapshot) return;
      update((b) => applyListMove(b, req.listId, req.prevId, req.nextId));
      api
        .moveList(workspaceId, boardId, req.listId, { prev_list_id: req.prevId, next_list_id: req.nextId })
        .then((list) => update((b) => ({ ...b, lists: b.lists.map((l) => (l.id === list.id ? { ...l, ...list } : l)) })))
        .catch((err: unknown) => {
          if (err instanceof ApiError && err.status === 409) refresh();
          else qc.setQueryData(key, snapshot);
          toast.error(t("board.listsMoveFailed"), { description: errorMessage(t, err) });
        });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [qc, update, refresh, workspaceId, boardId, t],
  );

  const createCard = useCallback(
    async (listId: string, title: string) => {
      const id = tempId("card");
      update((b) => appendCard(b, { id, list_id: listId, title, version: 0 }));
      try {
        const card = await api.createCard(workspaceId, boardId, listId, title);
        update((b) => ({ ...b, cards: b.cards.map((c) => (c.id === id ? card : c)) }));
      } catch (err) {
        update((b) => ({ ...b, cards: b.cards.filter((c) => c.id !== id) }));
        toast.error(t("board.createFailed"), { description: errorMessage(t, err) });
        throw err;
      }
    },
    [update, workspaceId, boardId, t],
  );

  const createList = useCallback(
    async (title: string) => {
      const id = tempId("list");
      update((b) => {
        const last = [...b.lists].sort((x, y) => (x.position < y.position ? -1 : 1)).at(-1);
        return { ...b, lists: [...b.lists, { id, title, version: 0, position: keyBetween(last?.position ?? null, null) }] };
      });
      try {
        const list = await api.createList(workspaceId, boardId, title);
        update((b) => ({ ...b, lists: b.lists.map((l) => (l.id === id ? list : l)) }));
      } catch (err) {
        update((b) => ({ ...b, lists: b.lists.filter((l) => l.id !== id) }));
        toast.error(t("board.createFailed"), { description: errorMessage(t, err) });
        throw err;
      }
    },
    [update, workspaceId, boardId, t],
  );

  const renameList = useCallback(
    async (listId: string, title: string, version: number) => {
      try {
        const list = await api.renameList(workspaceId, boardId, listId, title, version);
        update((b) => ({ ...b, lists: b.lists.map((l) => (l.id === list.id ? { ...l, ...list } : l)) }));
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) refresh();
        toast.error(errorMessage(t, err));
        throw err;
      }
    },
    [update, refresh, workspaceId, boardId, t],
  );

  /** Reports a restore that someone (or an earlier click) already did. */
  const alreadyRestored = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.code === "not_archived") {
        refresh();
        toast.info(t("archived.alreadyRestored"));
        return true;
      }
      return false;
    },
    [refresh, t],
  );

  const restoreList = useCallback(
    async (listId: string, title: string) => {
      try {
        const list = await api.restoreList(workspaceId, boardId, listId);
        update((b) => ({ ...b, lists: [...b.lists.filter((l) => l.id !== list.id), list] }));
        // The list's cards were hidden with it: reload the board so they come back.
        void qc.invalidateQueries({ queryKey: keys.archived(workspaceId, boardId) });
        await qc.invalidateQueries({ queryKey: key });
        toast.success(t("list.restored", { list: title }));
        return true;
      } catch (err) {
        if (!alreadyRestored(err)) toast.error(errorMessage(t, err));
        return false;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [qc, update, alreadyRestored, workspaceId, boardId, t],
  );

  const archiveList = useCallback(
    async (listId: string, title: string) => {
      const snapshot = qc.getQueryData<BoardData>(key);
      update((b) => ({ ...b, lists: b.lists.filter((l) => l.id !== listId) }));
      try {
        await api.archiveList(workspaceId, boardId, listId);
        void qc.invalidateQueries({ queryKey: keys.archived(workspaceId, boardId) });
        toast.success(t("list.archived", { list: title }), {
          duration: UNDO_MS,
          action: { label: t("list.undo"), onClick: () => void restoreList(listId, title) },
        });
      } catch (err) {
        if (snapshot) qc.setQueryData(key, snapshot);
        toast.error(errorMessage(t, err));
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [qc, update, restoreList, workspaceId, boardId, t],
  );

  const restoreCard = useCallback(
    async (cardId: string, toListId?: string) => {
      try {
        const card = await api.restoreCard(workspaceId, boardId, cardId, toListId);
        putCard(card);
        refresh();
        void qc.invalidateQueries({ queryKey: keys.card(workspaceId, boardId, cardId) });
        const list = qc.getQueryData<BoardData>(key)?.board.lists.find((l) => l.id === card.list_id);
        toast.success(t("card.restored", { list: list?.title ?? "" }));
        return card;
      } catch (err) {
        if (!alreadyRestored(err)) toast.error(errorMessage(t, err));
        return null;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [qc, putCard, refresh, alreadyRestored, workspaceId, boardId, t],
  );

  const archiveCard = useCallback(
    async (cardId: string) => {
      const snapshot = qc.getQueryData<BoardData>(key);
      update((b) => ({ ...b, cards: b.cards.filter((c) => c.id !== cardId) }));
      try {
        await api.archiveCard(workspaceId, boardId, cardId);
        void qc.invalidateQueries({ queryKey: keys.archived(workspaceId, boardId) });
        void qc.invalidateQueries({ queryKey: keys.card(workspaceId, boardId, cardId) });
        toast.success(t("card.archived"), {
          duration: UNDO_MS,
          action: { label: t("card.undo"), onClick: () => void restoreCard(cardId) },
        });
        return true;
      } catch (err) {
        if (snapshot) qc.setQueryData(key, snapshot);
        toast.error(errorMessage(t, err));
        return false;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [qc, update, restoreCard, workspaceId, boardId, t],
  );

  return { moveCard, moveList, createCard, createList, renameList, archiveList, restoreList, archiveCard, restoreCard, putCard, refresh };
}

export type BoardActions = ReturnType<typeof useBoardActions>;
