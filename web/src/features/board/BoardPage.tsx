import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import {
  ArchiveIcon,
  ChevronLeftIcon,
  EllipsisIcon,
  EyeIcon,
  LockIcon,
  Settings2Icon,
  StarIcon,
  UsersIcon,
} from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api, ApiError, type BoardData } from "@/lib/api";
import {
  historyState,
  Link,
  Navigate,
  navigate,
  useParams,
  usePath,
} from "@/lib/router";
import { keys, useBoard, useMe } from "@/app/queries";
import { errorMessage } from "@/app/errors";
import { backgroundOf, surfaceProps } from "@/lib/backgrounds";
import {
  activeFilterCount,
  parseView,
  serializeView,
  type BoardViewState,
} from "@/lib/view-state";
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
const BoardMenu = lazy(() => import("./BoardMenu"));
const AskCrafty = lazy(() => import("@/features/ai/AskCrafty"));
const AgentPanel = lazy(() => import("@/features/ai/AgentPanel"));
// The view switcher and filter bar arrive with the board data (on demand, to keep
// the first board load small).
const BoardToolbar = lazy(() => import("./BoardToolbar"));
const FilterSheet = lazy(() => import("@/features/views/FilterSheet"));
const InsightsSheet = lazy(() => import("@/features/views/InsightsSheet"));
const ActivitySheet = lazy(() => import("@/features/views/ActivitySheet"));
const BulkBar = lazy(() => import("@/features/views/BulkBar"));
const TableView = lazy(() => import("@/features/views/TableView"));
const CalendarView = lazy(() => import("@/features/views/CalendarView"));
// v0.3.0: timeline, dashboard and map views; fields, automation, extensions
// and templates (two on-demand modules).
const MoreViews = lazy(() => import("@/features/views/MoreViews"));
const BoardTools = lazy(() => import("@/features/v3/BoardTools"));

export function BoardPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { workspaceId = "", boardId = "", cardId } = useParams();
  const path = usePath();
  const query = useBoard(workspaceId, boardId);
  const actions = useBoardActions(workspaceId, boardId);
  const me = useMe().data?.id ?? null;
  useBoardSync(workspaceId, boardId, cardId);
  const boardPath = `/w/${workspaceId}/b/${boardId}`;

  // Filters, view sort and view live in the address (after "?").
  const search = path.includes("?") ? path.slice(path.indexOf("?")) : "";
  // Without "Dependencies and blockers" nothing is blocked, whatever a saved
  // filter or an address says.
  const blocking = !query.data || !!query.data.board.extensions?.dependencies;
  const view = useMemo(() => {
    const v = parseView(search);
    return blocking ? v : { ...v, relations: v.relations.filter((r) => r !== "blocked" && r !== "blocking") };
  }, [search, blocking]);
  const setView = useCallback(
    (next: Partial<BoardViewState>) => {
      const s = serializeView({ ...parseView(search), ...next });
      navigate(`${boardPath}${cardId ? `/c/${cardId}` : ""}${s}`, {
        replace: true,
        state: historyState() ?? undefined,
      });
    },
    [boardPath, cardId, search],
  );

  // Keyword filter: titles match here; descriptions are searched on the server.
  const q = view.q.trim();
  const textSearch = useQuery({
    queryKey: keys.boardSearch(workspaceId, boardId, q),
    queryFn: () => api.boardSearch(workspaceId, boardId, q),
    enabled: q.length >= 2,
    staleTime: 15_000,
  });
  const textMatches = useMemo(
    () => (textSearch.data ? new Set(textSearch.data) : null),
    [textSearch.data],
  );

  const data = query.data;
  const allCards = data?.board.cards;
  // The matching and sorting code loads the first time a filter or sort is used.
  const [engine, setEngine] = useState<typeof import("@/lib/filters") | null>(
    null,
  );
  const needsEngine = activeFilterCount(view) > 0 || view.sort !== "manual";
  useEffect(() => {
    if (needsEngine && !engine) void import("@/lib/filters").then(setEngine);
  }, [needsEngine, engine]);
  const shownCards = useMemo(
    () =>
      !allCards
        ? []
        : needsEngine && engine
          ? engine.visibleCards(allCards, view, {
              me,
              textMatches,
              fields: data?.board.fields,
              dependencies: blocking,
            })
          : allCards,
    [allCards, view, me, textMatches, needsEngine, engine, data?.board.fields, blocking],
  );
  const shownBoard = useMemo(
    () => (data ? { ...data.board, cards: shownCards } : undefined),
    [data, shownCards],
  );

  // Selecting cards for bulk changes.
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const toggleSelected = useCallback((id: string) => {
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const stopSelecting = useCallback(() => {
    setSelecting(false);
    setSelected(new Set());
  }, []);
  // Cards that disappeared (moved away, archived, filtered out) leave the selection.
  useEffect(() => {
    const ids = new Set(shownCards.map((c) => c.id));
    setSelected((s) => {
      const kept = [...s].filter((id) => ids.has(id));
      return kept.length === s.size ? s : new Set(kept);
    });
  }, [shownCards]);

  // v0.3.0 tile badges and list marks load only for boards that use them.
  const [v3, setV3] = useState<typeof import("@/features/v3/tileExtras") | null>(null);
  const needsExtras =
    !!data &&
    ((data.board.fields ?? []).some((f) => f.show_on_card) ||
      Object.keys(data.board.extensions ?? {}).length > 0);
  useEffect(() => {
    if (needsExtras && !v3) void import("@/features/v3/tileExtras").then(setV3);
  }, [needsExtras, v3]);
  const extras = useMemo(
    () => (v3 && data && needsExtras ? v3.makeExtras(data.board, (k, o) => String(t(k, o as never))) : undefined),
    [v3, data, needsExtras, t],
  );
  const boardLabels = data?.board.labels;
  const boardPeople = data?.board.people;
  const meta = useMemo(
    () => ({
      labels: new Map((boardLabels ?? []).map((l) => [l.id, l])),
      people: new Map((boardPeople ?? []).map((p) => [p.id, p])),
      selecting,
      selected,
      toggleSelected,
      dragLocked: view.sort !== "manual",
      extras,
      extensions: data?.board.extensions,
    }),
    [
      boardLabels,
      boardPeople,
      selecting,
      selected,
      toggleSelected,
      view.sort,
      extras,
      data?.board.extensions,
    ],
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [accessOpen, setAccessOpen] = useState(false);
  const [menuLoaded, setMenuLoaded] = useState(false);
  const boardMenuTrigger = useRef<HTMLButtonElement>(null);
  // Null until it is first opened; its conversation lasts while the board is open.
  const [agentOpen, setAgentOpen] = useState<boolean | null>(null);
  const [panel, setPanel] = useState<
    | "filters"
    | "insights"
    | "activity"
    | "fields"
    | "automation"
    | "extensions"
    | "templates"
    | "save-template"
    | "import-csv"
    | null
  >(null);
  // A prepared automation (list-menu shortcuts) and the list a template card goes to.
  const [automationDraft, setAutomationDraft] = useState<unknown>(null);
  const [templateList, setTemplateList] = useState<string | null>(null);
  // Background shown while the settings panel previews a choice (not saved yet).
  const [previewBackground, setPreviewBackground] = useState<string | null>(
    null,
  );
  const lastOpened = useRef<string | null>(null);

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
      navigate(`${boardPath}/c/${id}${search}`, { state: { fromBoard: true } });
    },
    [boardPath, search],
  );

  const closeCard = useCallback(() => {
    // Return to the board without piling up history entries; the effect below
    // gives focus back to the card.
    if (historyState()?.fromBoard) window.history.back();
    else navigate(`${boardPath}${search}`, { replace: true });
  }, [boardPath, search]);

  // However the panel closed (Escape, close button, browser Back), focus goes
  // back to the card that was open, without scrolling the board.
  const openCardId = useRef(cardId);
  useEffect(() => {
    const closed = openCardId.current;
    openCardId.current = cardId;
    // Crafty takes it back itself.
    if (!closed || cardId || agentOpen) return;
    const id = lastOpened.current ?? closed;
    const timer = window.setTimeout(() => {
      document
        .querySelector<HTMLElement>(`[data-card-id="${id}"]`)
        ?.focus({ preventScroll: true });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [cardId, agentOpen]);

  async function toggleFavorite() {
    if (!data) return;
    const favorite = !data.board.favorite;
    qc.setQueryData<BoardData>(keys.board(workspaceId, boardId), (old) =>
      old ? { ...old, board: { ...old.board, favorite } } : old,
    );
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

  if (query.error instanceof ApiError && query.error.status === 404)
    return <Navigate to={`/w/${workspaceId}`} replace />;

  const shownBackground = previewBackground ?? data?.board.background;
  // The menu itself loads when it is first opened, like the lists' menus.
  const menuButton = (
    <Button
      variant="ghost"
      size="icon"
      className="size-9"
      aria-label={t("board.more")}
      aria-haspopup="menu"
      onClick={() => setMenuLoaded(true)}
      data-testid="board-menu"
    >
      <EllipsisIcon aria-hidden="true" />
    </Button>
  );

  return (
    <div
      // A fixed height (not flex-grow): long lists scroll inside their lane
      // instead of making the whole page taller.
      className="board-canvas flex min-h-0 flex-none flex-col"
      style={{ height: "calc(100dvh - 3.5rem)" }}
    >
      <div className="flex items-center gap-1.5 border-b bg-background px-3 py-2 sm:px-5">
        <Link
          to={`/w/${workspaceId}`}
          className={cn(
            buttonVariants({ variant: "ghost", size: "sm" }),
            "h-9 gap-1 text-muted-foreground",
          )}
        >
          <ChevronLeftIcon className="rtl:rotate-180" aria-hidden="true" />
          <span className="max-sm:sr-only">{t("board.back")}</span>
        </Link>
        {data ? (
          <>
            <span
              aria-hidden="true"
              className="size-3 shrink-0 rounded-full ring-1 ring-foreground/15"
              style={{ background: backgroundOf(shownBackground).swatch }}
            />
            <h1
              className="min-w-0 truncate text-lg font-semibold tracking-tight"
              dir="auto"
            >
              {data.board.title}
            </h1>
            {isPrivate && (
              <span
                className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground"
                data-testid="board-private"
              >
                <LockIcon className="size-3" aria-hidden="true" />
                {t("workspace.private")}
              </span>
            )}
            <Button
              variant="ghost"
              size="icon"
              aria-pressed={data.board.favorite}
              aria-label={
                data.board.favorite ? t("board.unstar") : t("board.star")
              }
              onClick={() => void toggleFavorite()}
              data-testid="board-star"
            >
              <StarIcon
                className={cn(data.board.favorite && "fill-amber text-amber")}
                aria-hidden="true"
              />
            </Button>
          </>
        ) : (
          <Skeleton className="h-6 w-48" />
        )}
        <div className="ms-auto flex items-center gap-1">
          {readOnly && data && (
            <span className="me-1 hidden items-center gap-1 text-xs text-muted-foreground sm:inline-flex">
              <EyeIcon className="size-3.5" aria-hidden="true" />
              {data.workspace_archived
                ? t("errors.workspace_archived")
                : t("board.readOnly")}
            </span>
          )}
          {data && (
            <Button
              variant="ghost"
              size="sm"
              className="h-9"
              onClick={() => setAccessOpen(true)}
              data-testid="open-board-access"
            >
              <UsersIcon aria-hidden="true" />
              <span className="hidden md:inline">{t("access.button")}</span>
              <span className="sr-only md:hidden">{t("access.button")}</span>
            </Button>
          )}
          {data && (
            <Button
              variant="ghost"
              size="sm"
              className={cn("h-9", !readOnly && "max-sm:hidden")}
              onClick={() => setArchivedOpen(true)}
              data-testid="open-archived"
            >
              <ArchiveIcon aria-hidden="true" />
              <span className="hidden md:inline">
                {t("board.archivedItems")}
              </span>
              <span className="sr-only md:hidden">
                {t("board.archivedItems")}
              </span>
            </Button>
          )}
          {data?.board.can_manage && (
            <Button
              variant="ghost"
              size="sm"
              className="h-9"
              onClick={() => setSettingsOpen(true)}
              data-testid="open-board-settings"
            >
              <Settings2Icon aria-hidden="true" />
              <span className="hidden md:inline">{t("board.settings")}</span>
              <span className="sr-only md:hidden">{t("board.settings")}</span>
            </Button>
          )}
          {data && (
            <Suspense fallback={menuButton}>
              {menuLoaded ? (
                <BoardMenu
                  triggerRef={boardMenuTrigger}
                  canEdit={!readOnly}
                  onAgent={() => setAgentOpen(true)}
                  onArchived={() => setArchivedOpen(true)}
                  onSaveTemplate={() => setPanel("save-template")}
                  onImportCsv={() => setPanel("import-csv")}
                />
              ) : (
                menuButton
              )}
            </Suspense>
          )}
        </div>
      </div>
      {data && (
        <BoardMetaContext.Provider value={meta}>
          <Suspense
            fallback={
              <div
                className="h-11 border-b bg-background/95"
                aria-hidden="true"
              />
            }
          >
            <BoardToolbar
              state={view}
              onChange={setView}
              shown={shownCards.length}
              total={data.board.cards.length}
              selecting={selecting}
              canEdit={!readOnly}
              onFilters={() => setPanel("filters")}
              onSelect={() =>
                selecting ? stopSelecting() : setSelecting(true)
              }
              onInsights={() => setPanel("insights")}
              onActivity={() => setPanel("activity")}
              workspaceId={workspaceId}
              boardId={boardId}
              applyPreferred={!search}
              onStartSelecting={() => setSelecting(true)}
              onFields={() => setPanel("fields")}
              onAutomation={(draft) => {
                setAutomationDraft(draft ?? null);
                setPanel("automation");
              }}
              onExtensions={() => setPanel("extensions")}
              onTemplates={(listId) => {
                setTemplateList(listId ?? null);
                setPanel("templates");
              }}
              buttons={data.board.buttons ?? []}
              fields={data.board.fields}
              onRefresh={actions.refresh}
            />
          </Suspense>
        </BoardMetaContext.Provider>
      )}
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
      {data && shownBoard && (
        <div
          className={cn(
            "board-surface flex min-h-0 flex-1 flex-col",
            // The last lists stay in reach beside the assistant.
            agentOpen && !cardId && "lg:pe-[27.5rem] lg:[--beside:27rem]",
          )}
          data-testid="board-surface"
          {...surfaceProps(shownBackground)}
        >
          <BoardMetaContext.Provider value={meta}>
            {view.view === "board" && (
              <>
                <BoardCanvas
                  board={shownBoard}
                  workspaceId={workspaceId}
                  readOnly={readOnly}
                  onMove={actions.moveCard}
                  onMoveList={actions.moveList}
                  onAddCard={actions.createCard}
                  onAddList={actions.createList}
                  onOpenCard={openCard}
                  onRenameList={actions.renameList}
                  onArchiveList={(id, title) =>
                    void actions.archiveList(id, title)
                  }
                  onRefresh={actions.refresh}
                />
              </>
            )}
            <Suspense
              fallback={
                <p className="p-6 text-sm text-muted-foreground">
                  {t("app.loading")}
                </p>
              }
            >
              {view.view === "table" && (
                <TableView
                  workspaceId={workspaceId}
                  board={shownBoard}
                  allCards={data.board.cards}
                  canEdit={!readOnly}
                  sort={view.sort}
                  onSort={(sort) => setView({ sort })}
                  onOpenCard={openCard}
                  onRefresh={actions.refresh}
                />
              )}
              {(view.view === "timeline" ||
                view.view === "dashboard" ||
                view.view === "map") && (
                <MoreViews
                  view={view.view}
                  workspaceId={workspaceId}
                  board={shownBoard}
                  allCards={data.board.cards}
                  canEdit={!readOnly}
                  me={me}
                  onOpenCard={openCard}
                  onRefresh={actions.refresh}
                  onFilter={(next) => setView({ ...next, view: "board" })}
                />
              )}
              {view.view === "calendar" && (
                <CalendarView
                  workspaceId={workspaceId}
                  board={shownBoard}
                  canEdit={!readOnly}
                  onOpenCard={openCard}
                  onRefresh={actions.refresh}
                />
              )}
            </Suspense>
          </BoardMetaContext.Provider>
        </div>
      )}
      <Suspense fallback={null}>
        {selecting && data && shownBoard && (
          <BulkBar
            workspaceId={workspaceId}
            board={data.board}
            selected={selected}
            onSelectAll={() =>
              setSelected(new Set(shownCards.map((c) => c.id)))
            }
            onClear={() => setSelected(new Set())}
            onClose={stopSelecting}
            onDone={actions.refresh}
          />
        )}
        {panel === "filters" && data && (
          <BoardMetaContext.Provider value={meta}>
            <FilterSheet
              workspaceId={workspaceId}
              board={data.board}
              state={view}
              onChange={setView}
              shown={shownCards.length}
              onClose={() => setPanel(null)}
            />
          </BoardMetaContext.Provider>
        )}
        {panel === "insights" && data && (
          <InsightsSheet
            board={data.board}
            me={me}
            onFilter={(next) => setView(next)}
            onClose={() => setPanel(null)}
          />
        )}
        {panel === "activity" && data && (
          <ActivitySheet
            workspaceId={workspaceId}
            boardId={boardId}
            onOpenCard={openCard}
            onClose={() => setPanel(null)}
          />
        )}
        {(panel === "fields" ||
          panel === "automation" ||
          panel === "extensions" ||
          panel === "templates" ||
          panel === "save-template" ||
          panel === "import-csv") &&
          data && (
            <BoardTools
              boardMenuTrigger={boardMenuTrigger}
              tool={panel}
              workspaceId={workspaceId}
              board={data.board}
              canEdit={!readOnly}
              draft={automationDraft}
              listId={templateList}
              onChanged={actions.refresh}
              onCreatedCard={(id) => {
                actions.refresh();
                setPanel(null);
                openCard(id);
              }}
              onClose={() => {
                setAutomationDraft(null);
                setPanel(null);
              }}
            />
          )}
        {!agentOpen && !cardId && !selecting && data && (
          <AskCrafty onOpen={() => setAgentOpen(true)} />
        )}
        {agentOpen !== null && data && (
          <AgentPanel
            workspaceId={workspaceId}
            boardId={boardId}
            open={agentOpen}
            behind={!!cardId}
            onOpenCard={openCard}
            onChanged={actions.refresh}
            onClose={() => setAgentOpen(false)}
          />
        )}
        {cardId && data && (
          <CardDetailsPanel
            key={cardId}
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
        {accessOpen && data && (
          <BoardAccessSheet
            workspaceId={workspaceId}
            board={data.board}
            onClose={() => setAccessOpen(false)}
          />
        )}
        {archivedOpen && data && (
          <ArchivedSheet
            workspaceId={workspaceId}
            boardId={boardId}
            lists={[...data.board.lists].sort((x, y) =>
              x.position < y.position ? -1 : x.position > y.position ? 1 : 0,
            )}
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
