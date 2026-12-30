// An import an AI client prepared. The person gets the website's own import,
// with its columns, preview and warnings; the client only hears how it went.
import "@/lib/i18n-extra";
import { lazy, Suspense, useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileUpIcon, Loader2Icon } from "lucide-react";
import { errorMessage } from "@/app/errors";
import { useBoard } from "@/app/queries";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useText } from "@/features/v3/text";
import { ApiError } from "@/lib/api";
import { handoffs, type Handoff } from "@/lib/api-approvals";
import { formatDateTime } from "@/lib/i18n";
import { Link, navigate } from "@/lib/router";
import ImportWorkspaceDialog from "./ImportWorkspace";

const ImportCsvDialog = lazy(() => import("./ImportCsvDialog"));

export default function ImportHandoffPage({ id }: { id: string }) {
  const { t, tt } = useText();
  const query = useQuery({ queryKey: ["handoff", id], queryFn: () => handoffs.get(id), staleTime: 0, gcTime: 0, retry: false });
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const data = query.data;

  useEffect(() => {
    document.title = `${tt("handoff.pageTitle", "Import")} · Kanban Craft`;
  }, [tt]);

  async function decline() {
    setError(null);
    try {
      await handoffs.decline(id);
    } catch (err) {
      setError(errorMessage(t, err));
    }
    await query.refetch();
  }

  if (query.isPending) {
    return (
      <div className="mx-auto w-full max-w-lg p-4 sm:p-6" aria-hidden="true">
        <Skeleton className="h-60" />
      </div>
    );
  }
  if (!data) {
    return (
      <div className="mx-auto grid w-full max-w-lg gap-3 p-4 sm:p-6" data-testid="handoff-bad">
        <h1 className="text-xl font-semibold tracking-tight">{tt("handoff.badTitle", "This import has ended")}</h1>
        <p role="alert" className="text-sm">
          {query.error instanceof ApiError && query.error.status === 404
            ? tt("handoff.bad", "An import waits for 30 minutes and only for the person it was made for. Ask your assistant to start it again, or import the file from the board or workspace menu yourself.")
            : errorMessage(t, query.error)}
        </p>
      </div>
    );
  }
  const cards = data.kind === "cards";
  const close = () => {
    setOpen(false);
    void query.refetch();
  };
  return (
    <div className="mx-auto grid w-full max-w-lg grid-cols-1 gap-4 p-4 sm:p-6" data-testid="handoff" data-ended={data.ended ?? ""}>
      <header className="grid gap-1.5">
        <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
          <FileUpIcon className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
          {cards ? tt("handoff.cards", "Import cards from a CSV file") : tt("handoff.workspace", "Import a workspace")}
        </h1>
        <p className="text-sm text-muted-foreground wrap-anywhere">
          {cards ? <Where handoff={data} /> : tt("handoff.new", "{{client}} prepared this. It becomes a new workspace; your other workspaces don’t change.", { client: data.via })}
        </p>
      </header>
      <div role="status">
        {data.ended && (
          <p className="text-sm font-medium" data-testid="handoff-ended">
            {data.ended === "imported" ? tt("handoff.imported", "This import is done.") : tt("handoff.declined", "You didn’t import this. Nothing was added.")}
          </p>
        )}
      </div>
      {!data.ended && (
        <>
          <p className="text-sm">
            {data.file || data.import_id
              ? tt("handoff.hasFile", "The file is here. You see what it would add, and nothing is added before you say so.")
              : tt("handoff.noFile", "Choose the file yourself. You see what it would add, and nothing is added before you say so.")}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button className="pointer-coarse:h-11" onClick={() => setOpen(true)} data-testid="handoff-open">
              {data.file || data.import_id ? tt("handoff.look", "Look at the file") : tt("handoff.choose", "Choose a file")}
            </Button>
            <Button variant="outline" className="pointer-coarse:h-11" onClick={() => void decline()} data-testid="handoff-decline">
              {tt("handoff.dont", "Don’t import")}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">{tt("handoff.until", "This page works until {{time}}.", { time: formatDateTime(data.expires_at) })}</p>
        </>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {cards && (
        <Link to={`/w/${data.workspace_id}/b/${data.board_id}`} className="w-fit text-sm underline underline-offset-4">
          {tt("handoff.toBoard", "Open the board")}
        </Link>
      )}
      {open && cards && <CardsImport handoff={data} onClose={close} />}
      {open && !cards && <ImportWorkspaceDialog handoff={data} onClose={close} />}
    </div>
  );
}

function Where({ handoff }: { handoff: Handoff }) {
  const { tt } = useText();
  const board = useBoard(handoff.workspace_id!, handoff.board_id!).data?.board;
  return <>{tt("handoff.into", "{{client}} prepared this for the board “{{board}}”. Cards that are there already don’t change.", { client: handoff.via, board: board?.title ?? "…" })}</>;
}

/** The website's CSV import, with the file the client sent (if it did). */
function CardsImport({ handoff, onClose }: { handoff: Handoff; onClose: () => void }) {
  const { t } = useText();
  const board = useBoard(handoff.workspace_id!, handoff.board_id!);
  const file = useQuery({
    queryKey: ["handoff-file", handoff.id],
    queryFn: () => handoffs.file(handoff.id, handoff.file!.name),
    enabled: !!handoff.file,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const error = board.error ?? file.error;
  if (error) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {errorMessage(t, error)}
      </p>
    );
  }
  if (!board.data || (handoff.file && !file.data)) return <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />;
  return (
    <Suspense fallback={null}>
      <ImportCsvDialog
        workspaceId={handoff.workspace_id!}
        board={board.data.board}
        handoff={{ id: handoff.id, file: file.data, list: handoff.list_id }}
        onClose={onClose}
        onOpenBoard={() => navigate(`/w/${handoff.workspace_id}/b/${handoff.board_id}`)}
      />
    </Suspense>
  );
}
