// A copy of a workspace's data, for owners and admins (FR-PRV-01): choose the
// kind, watch it being made, download it, and see who made copies before. It
// goes on when the window is closed.
import { HelpLink } from "@/features/help/HelpLink";
import "@/lib/i18n-extra";
import { useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CircleAlertIcon, CircleCheckIcon, DownloadIcon, FileArchiveIcon, FileJsonIcon, LoaderIcon } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { errorMessage } from "@/app/errors";
import { useText, type TT } from "@/features/v3/text";
import { ApiError } from "@/lib/api";
import { exports as api, type ExportEntry, type ExportFormat } from "@/lib/api-exports";
import { cn } from "@/lib/utils";

const size = (bytes: number, lang: string) => {
  const [n, unit] = bytes < 1024 ? [bytes, "byte"] : bytes < 1024 ** 2 ? [bytes / 1024, "kilobyte"] : bytes < 1024 ** 3 ? [bytes / 1024 ** 2, "megabyte"] : [bytes / 1024 ** 3, "gigabyte"];
  return new Intl.NumberFormat(lang, { style: "unit", unit: unit as string, unitDisplay: "short", maximumFractionDigits: 1 }).format(n as number);
};

function why(tt: TT, code: string | null) {
  switch (code) {
    case "export_disk_full":
      return tt("export.diskFull", "The disk is full. Make room, then try again.");
    case "export_interrupted":
      return tt("export.interrupted", "Kanban Craft was stopped meanwhile. Export again.");
    case "export_running":
      return tt("export.running", "This workspace is being exported already.");
    case "export_busy":
      return tt("export.busy", "Two other exports are running. Try again in a moment.");
    default:
      return tt("export.failedWhy", "Something went wrong while it was made. Your data is unchanged. Try again.");
  }
}

export default function WorkspaceExport({ workspaceId }: { workspaceId: string }) {
  const { t, tt, i18n } = useText();
  const ids = useId();
  const qc = useQueryClient();
  const [format, setFormat] = useState<ExportFormat>("zip");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const key = ["exports", workspaceId];
  const { data } = useQuery({
    queryKey: key,
    queryFn: () => api.list(workspaceId),
    refetchInterval: (q) => (q.state.data?.exports.some((e) => e.status === "running") ? 700 : false),
  });
  const list = data?.exports ?? [];
  const running = list.find((e) => e.status === "running");
  const latest = list[0];
  const time = (iso: string) => new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));

  async function act(what: () => Promise<unknown>) {
    setBusy(true);
    setProblem(null);
    try {
      await what();
    } catch (err) {
      setProblem(err instanceof ApiError && err.code.startsWith("export_") ? why(tt, err.code) : errorMessage(t, err));
    } finally {
      await qc.invalidateQueries({ queryKey: key });
      setBusy(false);
    }
  }

  const kinds = [
    { value: "zip", icon: FileArchiveIcon, title: tt("export.zip", "Everything (ZIP)"), hint: tt("export.zipHint", "All data, and the uploaded files") },
    { value: "json", icon: FileJsonIcon, title: tt("export.json", "Data only (JSON)"), hint: tt("export.jsonHint", "One file; uploads are listed, not included") },
  ] as const;

  return (
    <section className="grid gap-3" aria-labelledby={`${ids}-h`} data-testid="workspace-export">
      <h3 id={`${ids}-h`} className="text-sm font-semibold">
        {tt("export.title", "Export workspace")}
      </h3>
      <p className="text-xs text-muted-foreground">
        {tt("export.intro", "Download a copy of this workspace: boards, cards, archived items, comments, history, members, templates and automations. Nothing here changes. Passwords, access tokens and invitation links are never included.")}
      </p>
      <HelpLink to="export" about={tt("export.title", "Export workspace")} className="-ms-2.5 w-fit" />
      <fieldset className="grid gap-2 sm:grid-cols-2" disabled={busy || !!running}>
        <legend className="sr-only">{tt("export.kind", "What to export")}</legend>
        {kinds.map((k) => (
          <label
            key={k.value}
            className={cn("flex cursor-pointer items-start gap-2 rounded-lg border p-3 text-sm has-focus-visible:ring-2 has-focus-visible:ring-ring", format === k.value && "border-primary bg-primary/5")}
          >
            <input type="radio" name={`${ids}-kind`} className="mt-0.5 size-4 accent-primary" checked={format === k.value} onChange={() => setFormat(k.value)} data-testid={`export-${k.value}`} />
            <span className="grid gap-0.5">
              <span className="flex items-center gap-1.5 font-medium">
                <k.icon className="size-4" aria-hidden="true" />
                {k.title}
              </span>
              <span className="text-xs text-muted-foreground">{k.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="grid gap-2" aria-live="polite">
        {running ? (
          <Running tt={tt} entry={running} onCancel={() => void act(() => api.remove(workspaceId, running.id))} busy={busy} />
        ) : (
          <Button className="h-10 justify-self-start" disabled={busy} onClick={() => void act(() => api.start(workspaceId, format))} data-testid="export-start">
            <DownloadIcon aria-hidden="true" />
            {tt("export.start", "Export")}
          </Button>
        )}
        {latest?.status === "done" && latest.available_until && (
          <div className="grid gap-2 rounded-lg border border-emerald-600/40 bg-emerald-500/5 p-3 text-sm" data-testid="export-ready">
            <p className="flex items-center gap-2 font-medium">
              <CircleCheckIcon className="size-4 shrink-0 text-emerald-800 dark:text-emerald-300" aria-hidden="true" />
              {tt("export.ready", "Your export is ready: {{size}}.", { size: size(latest.size_bytes ?? 0, i18n.language) })}
            </p>
            <a href={api.file(workspaceId, latest.id)} download={latest.file_name} className={cn(buttonVariants(), "h-auto min-h-10 justify-self-start py-2 whitespace-normal wrap-anywhere")} data-testid="export-download">
              <DownloadIcon aria-hidden="true" />
              {tt("export.download", "Download {{file}}", { file: latest.file_name })}
            </a>
            {latest.problems > 0 && (
              <p className="flex items-start gap-2" data-testid="export-problems">
                <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                {tt("export.problems", "{{n}} uploaded files are missing or changed on this computer. manifest.json in the export names them.", { n: latest.problems })}
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              {tt("export.until", "It stays here until {{time}}, only for you, and is then removed. Keep your copy private: it holds everything in this workspace.", { time: time(latest.available_until) })}
            </p>
            <details className="text-xs">
              <summary className="cursor-pointer text-muted-foreground">{tt("export.checksum", "Checksum (SHA-256)")}</summary>
              <code className="wrap-anywhere">{latest.sha256}</code>
            </details>
          </div>
        )}
        {latest?.status === "failed" && !running && (
          <p role="alert" className="flex items-start gap-2 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="export-failed">
            <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {tt("export.failed", "The export didn’t finish.")} {why(tt, latest.error)}
          </p>
        )}
        {problem && (
          <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {problem}
          </p>
        )}
      </div>
      {list.length > 0 && (
        <details className="text-sm" data-testid="export-history">
          <summary className="cursor-pointer text-muted-foreground">{tt("export.history", "Earlier exports")}</summary>
          <ul className="mt-2 grid gap-1.5">
            {list.map((e) => (
              <li key={e.id} className="flex flex-wrap items-baseline gap-x-2 text-xs">
                <time dateTime={e.created_at}>{time(e.created_at)}</time>
                <span className="font-medium">{e.by ?? tt("export.someone", "Someone who left")}</span>
                <span className="text-muted-foreground">
                  {e.format.toUpperCase()}
                  {e.size_bytes != null && ` · ${size(e.size_bytes, i18n.language)}`} · {state(tt, e)}
                </span>
                {e.available_until && (
                  <Button
                    variant="link"
                    size="sm"
                    className="h-auto p-0 text-xs"
                    disabled={busy}
                    onClick={() =>
                      void act(async () => {
                        await api.remove(workspaceId, e.id);
                        toast.success(tt("export.removed", "The file was removed from this computer."));
                      })
                    }
                    data-testid="export-remove"
                  >
                    {tt("export.remove", "Remove the file now")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function state(tt: TT, e: ExportEntry) {
  if (e.status === "running") return tt("export.stateRunning", "being made");
  if (e.status === "cancelled") return tt("export.stateCancelled", "cancelled");
  if (e.status === "failed") return tt("export.stateFailed", "didn’t finish");
  return e.downloaded ? tt("export.stateDownloaded", "downloaded") : tt("export.stateDone", "finished");
}

function Running({ tt, entry, busy, onCancel }: { tt: TT; entry: ExportEntry; busy: boolean; onCancel: () => void }) {
  const p = entry.progress;
  const share = p && p.total > 0 ? Math.min(100, Math.round((p.done / p.total) * 100)) : 0;
  const text =
    p?.step === "files" ? tt("export.stepFiles", "Packing files…") : p?.step === "check" ? tt("export.stepCheck", "Computing the checksum…") : tt("export.stepData", "Collecting boards and cards…");
  return (
    <div className="grid gap-2 rounded-lg border p-3 text-sm" data-testid="export-running">
      <p className="flex items-center gap-2">
        <LoaderIcon className="size-4 shrink-0 motion-safe:animate-spin" aria-hidden="true" />
        {text}
      </p>
      <progress className="h-2 w-full accent-primary" max={100} value={share} aria-label={tt("export.progress", "Progress of the export")} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">{tt("export.goesOn", "You can close this window; it goes on.")}</span>
        {entry.mine && (
          <Button variant="outline" size="sm" disabled={busy} onClick={onCancel} data-testid="export-cancel">
            {tt("common.cancel", "Cancel")}
          </Button>
        )}
      </div>
    </div>
  );
}
