import "@/lib/i18n-extra";
import { lazy, Suspense, useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  GlobeIcon,
  LayoutGridIcon,
  LockIcon,
  PlusIcon,
  SearchIcon,
  Settings2Icon,
  StarIcon,
  Trash2Icon,
  UsersIcon,
  LayoutTemplateIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { FormField } from "@/components/FormField";
import { api, ApiError, type BoardSummary, type Visibility } from "@/lib/api";
import { Link, Navigate, useNavigate, useParams } from "@/lib/router";
import { keys, useBoards, useWorkspaces } from "@/app/queries";
import { errorMessage } from "@/app/errors";
import { formatDate } from "@/lib/i18n";
import { surfaceProps } from "@/lib/backgrounds";
import { cn } from "@/lib/utils";
import { CreateWorkspaceForm } from "./CreateWorkspaceForm";

const WorkspaceSettingsDialog = lazy(() => import("./WorkspaceSettingsDialog"));
const TemplatesDialog = lazy(() => import("@/features/v3/TemplatesDialog"));
const DeleteBoardDialog = lazy(() => import("./DeleteBoardDialog"));

export function HomeRedirect() {
  const { t } = useTranslation();
  const { data, isPending } = useWorkspaces();
  useEffect(() => {
    document.title = t("page.home");
  }, [t]);
  if (isPending) return <PageSkeleton />;
  const first = data?.find((w) => !w.archived) ?? data?.[0];
  if (first) return <Navigate to={`/w/${first.id}`} replace />;
  return (
    <div className="board-canvas flex flex-1 items-center justify-center p-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>
            <h1 className="text-lg font-semibold">{t("workspace.welcomeTitle")}</h1>
          </CardTitle>
          <CardDescription>{t("workspace.welcomeBody")}</CardDescription>
        </CardHeader>
        <CardContent>
          <CreateWorkspaceForm />
        </CardContent>
      </Card>
    </div>
  );
}

function PageSkeleton() {
  return (
    <div className="grid gap-4 p-6">
      <Skeleton className="h-8 w-56" />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Skeleton className="h-28" />
        <Skeleton className="h-28" />
      </div>
    </div>
  );
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(id);
  }, [value, ms]);
  return v;
}

function BoardTile({ board, workspaceId, onToggleStar }: { board: BoardSummary; workspaceId: string; onToggleStar: (b: BoardSummary) => void }) {
  const { t } = useTranslation();
  return (
    <li className="group relative" data-testid="board-tile" data-board-title={board.title}>
      <Link
        to={`/w/${workspaceId}/b/${board.id}`}
        className="block overflow-hidden rounded-xl border bg-card shadow-tile transition hover:-translate-y-0.5 hover:shadow-lifted focus-visible:-translate-y-0.5"
      >
        <div className="board-surface h-16" {...surfaceProps(board.background)} aria-hidden="true" />
        <div className="p-4 pe-12">
          <h2 className="flex items-center gap-1.5 font-medium" dir="auto">
            <span className="truncate">{board.title}</span>
            {board.visibility === "private" && (
              <span className="shrink-0" data-testid="tile-private">
                <LockIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                <span className="sr-only">{t("workspace.private")}</span>
              </span>
            )}
          </h2>
          <p className="mt-1 line-clamp-1 text-xs text-muted-foreground" dir="auto">
            {board.description || formatDate(board.created_at)}
          </p>
        </div>
      </Link>
      <Button
        variant="ghost"
        size="icon"
        className="absolute end-2 bottom-3"
        aria-pressed={board.favorite}
        aria-label={`${board.favorite ? t("board.unstar") : t("board.star")}: ${board.title}`}
        onClick={() => onToggleStar(board)}
        data-testid="tile-star"
      >
        <StarIcon className={cn(board.favorite && "fill-amber text-amber")} aria-hidden="true" />
      </Button>
    </li>
  );
}

export function WorkspacePage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { workspaceId = "" } = useParams();
  const [search, setSearch] = useState("");
  const q = useDebounced(search.trim(), 250);
  const [showArchived, setShowArchived] = useState(false);
  const boards = useBoards(workspaceId, false, q);
  const archived = useBoards(workspaceId, true, "");
  const [createOpen, setCreateOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [deleting, setDeleting] = useState<BoardSummary | null>(null);

  const data = boards.data;
  const ws = data?.workspace;
  const perms = data?.permissions;

  useEffect(() => {
    if (ws) document.title = t("page.workspace", { workspace: ws.name });
  }, [ws, t]);

  if (boards.error instanceof ApiError && boards.error.status === 404) return <Navigate to="/" replace />;
  if (!data) return <PageSkeleton />;

  async function toggleStar(board: BoardSummary) {
    try {
      await api.setFavorite(workspaceId, board.id, !board.favorite);
      void qc.invalidateQueries({ queryKey: keys.boardsAll(workspaceId) });
      void qc.invalidateQueries({ queryKey: keys.board(workspaceId, board.id) });
    } catch (err) {
      toast.error(errorMessage(t, err));
    }
  }

  async function restoreBoard(board: BoardSummary) {
    try {
      await api.restoreBoard(workspaceId, board.id);
      void qc.invalidateQueries({ queryKey: keys.boardsAll(workspaceId) });
      toast.success(t("workspace.boardRestored", { title: board.title }));
    } catch (err) {
      toast.error(errorMessage(t, err));
    }
  }

  async function restoreWorkspace() {
    try {
      await api.restoreWorkspace(workspaceId);
      void qc.invalidateQueries({ queryKey: keys.workspaces });
      void qc.invalidateQueries({ queryKey: keys.boardsAll(workspaceId) });
      toast.success(t("workspace.restored"));
    } catch (err) {
      toast.error(errorMessage(t, err));
    }
  }

  const starred = data.boards.filter((b) => b.favorite);
  const archivedBoards = archived.data?.boards ?? [];

  return (
    <div className="flex flex-1 flex-col gap-6 p-4 sm:p-6">
      {ws?.archived && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber/40 bg-amber/10 px-4 py-3 text-sm">
          <span>{t("workspace.archivedBanner")}</span>
          {perms?.archive_workspace && (
            <Button size="sm" variant="outline" onClick={() => void restoreWorkspace()}>
              <ArchiveRestoreIcon aria-hidden="true" />
              {t("workspace.restore")}
            </Button>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-semibold tracking-tight" dir="auto">
            {ws?.name}
          </h1>
          {ws?.description && (
            <p className="mt-1 max-w-2xl text-sm text-muted-foreground" dir="auto">
              {ws.description}
            </p>
          )}
          <div className="mt-1 flex items-center gap-2 text-sm text-muted-foreground">
            <LayoutGridIcon className="size-4" aria-hidden="true" />
            {t("workspace.boards")}
            <Badge variant="secondary">{t(`workspace.role_${data.role}`)}</Badge>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link to={`/w/${workspaceId}/members`} className={cn(buttonVariants({ variant: "outline" }), "h-10")} data-testid="open-members">
            <UsersIcon aria-hidden="true" />
            {t("workspace.members")}
          </Link>
          {(perms?.edit_workspace || perms?.archive_workspace || perms?.export_workspace) && (
            <Button variant="outline" className="h-10" onClick={() => setSettingsOpen(true)} data-testid="open-workspace-settings">
              <Settings2Icon aria-hidden="true" />
              {t("workspace.settings")}
            </Button>
          )}
          <Button variant="outline" className="h-10" onClick={() => setTemplatesOpen(true)} data-testid="open-templates">
            <LayoutTemplateIcon aria-hidden="true" />
            {t("v3.templates.title", { defaultValue: "Templates" })}
          </Button>
          {perms?.create_board && (
            <Button className="h-10" onClick={() => setCreateOpen(true)}>
              <PlusIcon aria-hidden="true" />
              {t("board.new")}
            </Button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-sm">
          <SearchIcon className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input
            type="search"
            aria-label={t("workspace.searchBoards")}
            placeholder={t("workspace.searchPlaceholder")}
            className="h-10 ps-9"
            value={search}
            maxLength={120}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <Button variant="ghost" className="h-10" aria-pressed={showArchived} onClick={() => setShowArchived((v) => !v)} data-testid="toggle-archived-boards">
          <ArchiveIcon aria-hidden="true" />
          {showArchived ? t("workspace.showActive") : `${t("workspace.showArchived")} (${archivedBoards.length})`}
        </Button>
      </div>

      {showArchived ? (
        <section aria-labelledby="archived-boards" className="grid gap-3">
          <h2 id="archived-boards" className="text-sm font-semibold text-muted-foreground">
            {t("workspace.showArchived")}
          </h2>
          {archivedBoards.length === 0 && <p className="text-sm text-muted-foreground">{t("workspace.noArchivedBoards")}</p>}
          <ul className="grid gap-2">
            {archivedBoards.map((b) => (
              <li key={b.id} className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-3" data-testid="archived-board" data-board-title={b.title}>
                <span className="board-surface size-8 shrink-0 rounded-md" {...surfaceProps(b.background)} aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate font-medium" dir="auto">
                  {b.title}
                </span>
                {b.can_manage && (
                  <>
                    <Button size="sm" variant="outline" onClick={() => void restoreBoard(b)}>
                      <ArchiveRestoreIcon aria-hidden="true" />
                      {t("workspace.restoreBoard")}
                    </Button>
                    <Button size="sm" variant="destructive" onClick={() => setDeleting(b)}>
                      <Trash2Icon aria-hidden="true" />
                      {t("workspace.deleteBoard")}
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <>
          {boards.error && <p role="alert" className="text-sm text-destructive">{errorMessage(t, boards.error)}</p>}
          {!q && starred.length > 0 && (
            <section aria-labelledby="starred-boards" className="grid gap-3">
              <h2 id="starred-boards" className="flex items-center gap-1.5 text-sm font-semibold text-muted-foreground">
                <StarIcon className="size-4" aria-hidden="true" />
                {t("workspace.favorites")}
              </h2>
              <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                {starred.map((b) => (
                  <BoardTile key={b.id} board={b} workspaceId={workspaceId} onToggleStar={(x) => void toggleStar(x)} />
                ))}
              </ul>
            </section>
          )}
          <section aria-labelledby="all-boards" className="grid gap-3">
            <h2 id="all-boards" className="text-sm font-semibold text-muted-foreground">
              {t("workspace.allBoards")}
            </h2>
            {data.boards.length === 0 && (
              <div className="grid place-items-center rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">
                {q ? t("workspace.noMatches", { query: q }) : t("workspace.noBoards")}
              </div>
            )}
            <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {data.boards.map((b) => (
                <BoardTile key={b.id} board={b} workspaceId={workspaceId} onToggleStar={(x) => void toggleStar(x)} />
              ))}
            </ul>
          </section>
        </>
      )}

      <CreateBoardDialog workspaceId={workspaceId} open={createOpen} onOpenChange={setCreateOpen} defaultBackground={ws?.theme?.default_background} />
      <Suspense fallback={null}>
        {settingsOpen && ws && perms && (
          <WorkspaceSettingsDialog workspace={ws} permissions={perms} onClose={() => setSettingsOpen(false)} />
        )}
        {deleting && <DeleteBoardDialog workspaceId={workspaceId} board={deleting} onClose={() => setDeleting(null)} />}
        {templatesOpen && (
          <TemplatesDialog workspaceId={workspaceId} canEdit={!!perms?.edit_content} canCreate={!!perms?.create_board} kind="board" onClose={() => setTemplatesOpen(false)} />
        )}
      </Suspense>
    </div>
  );
}

function CreateBoardDialog({
  workspaceId,
  open,
  onOpenChange,
  defaultBackground,
}: {
  workspaceId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The workspace's default look for new boards (branding). */
  defaultBackground?: string;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [title, setTitle] = useState("");
  const [visibility, setVisibility] = useState<Visibility>("workspace");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const board = await api.createBoard(workspaceId, title, visibility, defaultBackground);
      setVisibility("workspace");
      void qc.invalidateQueries({ queryKey: keys.boardsAll(workspaceId) });
      setTitle("");
      onOpenChange(false);
      navigate(`/w/${workspaceId}/b/${board.id}`);
    } catch (err) {
      setError(errorMessage(t, err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("board.createTitle")}</DialogTitle>
          <DialogDescription className="sr-only">{t("board.createTitle")}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={submit}>
          <FormField
            label={t("board.title")}
            placeholder={t("board.titlePlaceholder")}
            value={title}
            maxLength={120}
            required
            autoFocus
            onChange={(e) => setTitle(e.target.value)}
            error={error}
          />
          <fieldset className="grid gap-2">
            <legend className="mb-1.5 text-sm font-medium">{t("board.visibility")}</legend>
            {(["workspace", "private"] as const).map((v) => {
              const Icon = v === "private" ? LockIcon : GlobeIcon;
              return (
                <label
                  key={v}
                  className={cn(
                    "flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors has-focus-visible:ring-2 has-focus-visible:ring-ring",
                    visibility === v ? "border-primary bg-primary/8" : "hover:bg-muted/60",
                  )}
                >
                  <input
                    type="radio"
                    name="visibility"
                    value={v}
                    checked={visibility === v}
                    onChange={() => setVisibility(v)}
                    className="sr-only"
                    data-testid={`create-visibility-${v}`}
                  />
                  <Icon className={cn("mt-0.5 size-4 shrink-0", visibility === v ? "text-primary" : "text-muted-foreground")} aria-hidden="true" />
                  <span className="grid gap-0.5">
                    <span className="text-sm font-medium">{t(`access.${v}`)}</span>
                    <span className="text-xs text-muted-foreground">{t(`access.${v}Hint`)}</span>
                  </span>
                </label>
              );
            })}
          </fieldset>
          <Button type="submit" className="h-10" disabled={busy || title.trim() === ""}>
            {t("board.create")}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default WorkspacePage;
