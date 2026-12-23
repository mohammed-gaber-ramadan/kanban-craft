import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArchiveIcon, ChevronLeftIcon, EyeIcon, LockIcon, Settings2Icon, StarIcon, UsersIcon } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api, ApiError, type BoardData } from "@/lib/api";
import { historyState, Link, Navigate, navigate, useParams } from "@/lib/router";
import { keys, useBoard } from "@/app/queries";
import { errorMessage } from "@/app/errors";
import { backgroundOf, surfaceProps } from "@/lib/backgrounds";
import { cn } from "@/lib/utils";
import { BoardCanvas } from "./BoardCanvas";
import { BoardMetaContext } from "./boardMeta";
import { useBoardActions } from "./useBoardActions";
import { useBoardSync } from "./useBoardSync";

// Loaded on demand: none of these are needed to view or drag on the board.
const CardDetailsPanel = lazy(() => import("@/features/card/CardDetailsPanel"));
const BoardSettingsDialog = lazy(() => import("./BoardSettingsDialog"));
const ArchivedSheet = lazy(() => import("./ArchivedSheet"));
const BoardAccessSheet = lazy(() => import("./BoardAccessSheet"));

export function BoardPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { workspaceId = "", boardId = "", cardId } = useParams();
  const query = useBoard(workspaceId, boardId);
  const actions = useBoardActions(workspaceId, boardId);
  useBoardSync(workspaceId, boardId, cardId);
  const boardLabels = query.data?.board.labels;
  const boardPeople = query.data?.board.people;
  const meta = useMemo(
    () => ({
      labels: new Map((boardLabels ?? []).map((l) => [l.id, l])),
      people: new Map((boardPeople ?? []).map((p) => [p.id, p])),
    }),
    [boardLabels, boardPeople],
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [accessOpen, setAccessOpen] = useState(false);
  // Background shown while the settings panel previews a choice (not saved yet).
  const [previewBackground, setPreviewBackground] = useState<string | null>(null);
  const boardPath = `/w/${workspaceId}/b/${boardId}`;
  const lastOpened = useRef<string | null>(null);

  const data = query.data;
  // Board-level rights (board role and visibility); older servers only report
  // the workspace-level permission.
  const readOnly = !(data?.board.can_edit ?? data?.permissions.edit_content);
  const isPrivate = data?.board.visibility === "private";

  useEffect(() => {
    if (data) document.title = t("page.board", { board: data.board.title });
  }, [data, t]);

  const openCard = useCallback(
    (id: string) => {
      lastOpened.current = id;
      navigate(`${boardPath}/c/${id}`, { state: { fromBoard: true } });
    },
    [boardPath],
  );

  const closeCard = useCallback(() => {
    // Return to the board without piling up history entries; the effect below
    // gives focus back to the card.
    if (historyState()?.fromBoard) window.history.back();
    else navigate(boardPath, { replace: true });
  }, [boardPath]);

  // However the panel closed (Escape, close button, browser Back), focus goes
  // back to the card that was open, without scrolling the board.
  const openCardId = useRef(cardId);
  useEffect(() => {
    const closed = openCardId.current;
    openCardId.current = cardId;
    if (!closed || cardId) return;
    const id = lastOpened.current ?? closed;
    const timer = window.setTimeout(() => {
      document.querySelector<HTMLElement>(`[data-card-id="${id}"]`)?.focus({ preventScroll: true });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [cardId]);

  async function toggleFavorite() {
    if (!data) return;
    const favorite = !data.board.favorite;
    qc.setQueryData<BoardData>(keys.board(workspaceId, boardId), (old) => (old ? { ...old, board: { ...old.board, favorite } } : old));
    try {
      await api.setFavorite(workspaceId, boardId, favorite);
      void qc.invalidateQueries({ queryKey: keys.boardsAll(workspaceId) });
    } catch (err) {
      qc.setQueryData<BoardData>(keys.board(workspaceId, boardId), (old) =>
        old ? { ...old, board: { ...old.board, favorite: !favorite } } : old,
      );
      toast.error(errorMessage(t, err));
    }
  }

  if (query.error instanceof ApiError && query.error.status === 404) return <Navigate to={`/w/${workspaceId}`} replace />;

  const shownBackground = previewBackground ?? data?.board.background;

  return (
    <div
      // A fixed height (not flex-grow): long lists scroll inside their lane
      // instead of making the whole page taller.
      className="board-canvas flex min-h-0 flex-none flex-col"
      style={{ height: "calc(100dvh - 3.5rem)" }}
    >
      <div className="flex items-center gap-1.5 border-b bg-background px-3 py-2 sm:px-5">
        <Link to={`/w/${workspaceId}`} className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "h-9 gap-1 text-muted-foreground")}>
          <ChevronLeftIcon className="rtl:rotate-180" aria-hidden="true" />
          <span className="hidden sm:inline">{t("board.back")}</span>
        </Link>
        {data ? (
          <>
            <span aria-hidden="true" className="size-3 shrink-0 rounded-full ring-1 ring-foreground/15" style={{ background: backgroundOf(shownBackground).swatch }} />
            <h1 className="min-w-0 truncate text-lg font-semibold tracking-tight" dir="auto">
              {data.board.title}
            </h1>
            {isPrivate && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground" data-testid="board-private">
                <LockIcon className="size-3" aria-hidden="true" />
                {t("workspace.private")}
              </span>
            )}
            <Button
              variant="ghost"
              size="icon"
              aria-pressed={data.board.favorite}
              aria-label={data.board.favorite ? t("board.unstar") : t("board.star")}
              onClick={() => void toggleFavorite()}
              data-testid="board-star"
            >
              <StarIcon className={cn(data.board.favorite && "fill-amber text-amber")} aria-hidden="true" />
            </Button>
          </>
        ) : (
          <Skeleton className="h-6 w-48" />
        )}
        <div className="ms-auto flex items-center gap-1">
          {readOnly && data && (
            <span className="me-1 hidden items-center gap-1 text-xs text-muted-foreground sm:inline-flex">
              <EyeIcon className="size-3.5" aria-hidden="true" />
              {data.workspace_archived ? t("errors.workspace_archived") : t("board.readOnly")}
            </span>
          )}
          {data && (
            <Button variant="ghost" size="sm" className="h-9" onClick={() => setAccessOpen(true)} data-testid="open-board-access">
              <UsersIcon aria-hidden="true" />
              <span className="hidden md:inline">{t("access.button")}</span>
              <span className="sr-only md:hidden">{t("access.button")}</span>
            </Button>
          )}
          {data && (
            <Button variant="ghost" size="sm" className="h-9" onClick={() => setArchivedOpen(true)} data-testid="open-archived">
              <ArchiveIcon aria-hidden="true" />
              <span className="hidden md:inline">{t("board.archivedItems")}</span>
              <span className="sr-only md:hidden">{t("board.archivedItems")}</span>
            </Button>
          )}
          {data?.board.can_manage && (
            <Button variant="ghost" size="sm" className="h-9" onClick={() => setSettingsOpen(true)} data-testid="open-board-settings">
              <Settings2Icon aria-hidden="true" />
              <span className="hidden md:inline">{t("board.settings")}</span>
              <span className="sr-only md:hidden">{t("board.settings")}</span>
            </Button>
          )}
        </div>
      </div>
      {query.error && !data && (
        <p role="alert" className="p-6 text-sm text-destructive">
          {errorMessage(t, query.error)}
        </p>
      )}
      {!data && !query.error && (
        <div className="flex gap-3 p-6">
          <Skeleton className="h-64 w-68" />
          <Skeleton className="h-48 w-68" />
        </div>
      )}
      {data && (
        <div className="board-surface flex min-h-0 flex-1 flex-col" data-testid="board-surface" {...surfaceProps(shownBackground)}>
          <BoardMetaContext.Provider value={meta}>
            <BoardCanvas
              board={data.board}
              workspaceId={workspaceId}
              readOnly={readOnly}
              onMove={actions.moveCard}
              onMoveList={actions.moveList}
              onAddCard={actions.createCard}
              onAddList={actions.createList}
              onOpenCard={openCard}
              onRenameList={actions.renameList}
              onArchiveList={(id, title) => void actions.archiveList(id, title)}
              onRefresh={actions.refresh}
            />
          </BoardMetaContext.Provider>
        </div>
      )}
      <Suspense fallback={null}>
        {cardId && data && (
          <CardDetailsPanel
            workspaceId={workspaceId}
            boardId={boardId}
            cardId={cardId}
            board={data.board}
            canEdit={!readOnly}
            actions={actions}
            onClose={closeCard}
          />
        )}
        {settingsOpen && data && (
          <BoardSettingsDialog
            workspaceId={workspaceId}
            board={data.board}
            onPreview={setPreviewBackground}
            onClose={() => {
              setPreviewBackground(null);
              setSettingsOpen(false);
            }}
          />
        )}
        {accessOpen && data && <BoardAccessSheet workspaceId={workspaceId} board={data.board} onClose={() => setAccessOpen(false)} />}
        {archivedOpen && data && (
          <ArchivedSheet
            workspaceId={workspaceId}
            boardId={boardId}
            lists={[...data.board.lists].sort((x, y) => (x.position < y.position ? -1 : x.position > y.position ? 1 : 0))}
            canEdit={!readOnly}
            actions={actions}
            onClose={() => setArchivedOpen(false)}
          />
        )}
      </Suspense>
    </div>
  );
}

export default BoardPage;
