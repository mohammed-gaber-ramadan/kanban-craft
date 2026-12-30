// Brings an exported workspace in as a new one: choose the file, see what is in
// it, then import. The work happens on the server, so closing the window
// doesn't stop it; opening it again shows how far it is.
import { HelpLink } from "@/features/help/HelpLink";
import "@/lib/i18n-extra";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleAlertIcon, LoaderIcon } from "lucide-react";
import { errorMessage } from "@/app/errors";
import { keys } from "@/app/queries";
import { FormField } from "@/components/FormField";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { useText } from "@/features/v3/text";
import { handoffs, type Handoff } from "@/lib/api-approvals";
import { imports as api, type ImportJob, type ImportPreview } from "@/lib/api-imports";
import { formatDateTime } from "@/lib/i18n";
import { navigate } from "@/lib/router";
import { fileSize } from "@/lib/size";
import { FileDrop } from "./FileDrop";
import { startOf } from "./startOf";
import { Amounts, ImportReport, Warnings } from "./ImportReport";
import { codeOf, problemText, refusalPlace, refusalText } from "./importText";

const KEY = ["workspace-imports"];
const moving = (j?: ImportJob) => j?.status === "checking" || j?.status === "importing";

interface Props {
  onClose: () => void;
  onDone?: () => void;
  /** Prepared by an AI client, maybe with the file. */
  handoff?: Handoff;
}

export default function ImportWorkspaceDialog(props: Props) {
  const { onClose } = props;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="import-workspace-dialog">
        <ImportWorkspace {...props} />
      </DialogContent>
    </Dialog>
  );
}

/** The inside of the dialog, for a window that is open already. */
export function ImportWorkspace({ onClose, onDone, handoff }: Props) {
  const { t, tt } = useText();
  const qc = useQueryClient();
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { data, error } = useQuery({
    queryKey: KEY,
    queryFn: api.mine,
    staleTime: 0,
    refetchInterval: (q) => (q.state.data?.imports.some(moving) ? 700 : false),
  });
  const [sent, setSent] = useState(handoff?.import_id ?? null);
  // For a prepared import only its own file counts, not one looked at earlier.
  const job = handoff ? data?.imports.find((j) => j.id === sent) : data?.imports[0];
  const status = sending ? "sending" : job?.status;

  // The new workspace shows in the menu as soon as it is there.
  useEffect(() => {
    if (status === "done") void qc.invalidateQueries({ queryKey: keys.workspaces });
  }, [status, qc]);

  // The button that led to a step is gone with the step before it.
  const step = useRef<HTMLDivElement>(null);
  const before = useRef(status);
  useEffect(() => {
    if (status !== before.current && data) startOf(step.current);
    before.current = status;
  }, [status, data]);

  async function act(what: () => Promise<unknown>) {
    setProblem(null);
    try {
      await what();
      return true;
    } catch (err) {
      setProblem(problemText(tt, codeOf(err)) ?? errorMessage(t, err));
      return false;
    } finally {
      await qc.invalidateQueries({ queryKey: KEY });
    }
  }
  const forget = () => Promise.all((data?.imports ?? []).map((j) => api.remove(j.id)));

  async function send(file: File) {
    if (data && file.size > data.max_bytes) return setProblem(problemText(tt, "import_file_too_large"));
    setSending(true);
    await act(async () => {
      await forget();
      const { id } = await api.send(file);
      if (!handoff) return;
      await handoffs.attach(handoff.id, id);
      setSent(id);
    });
    setSending(false);
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{tt("import.title", "Import workspace")}</DialogTitle>
        <DialogDescription>{tt("import.intro", "Make a new workspace from a file that “Export workspace” made. Your other workspaces don't change.")}</DialogDescription>
        <HelpLink to="import-workspace" about={tt("import.title", "Import workspace")} className="-ms-2.5 w-fit" />
      </DialogHeader>
      <div ref={step} tabIndex={-1} className="grid gap-4 outline-none" aria-live="polite" data-testid="import-step" data-status={status ?? "choose"}>
        {!data && !error && <Working text={tt("import.opening", "One moment…")} />}
        {sending && <Working text={tt("import.sending", "Sending the file…")} />}
        {!sending && data && !job && (
          <div className="grid gap-3 text-sm">
            <FileDrop
              accept=".zip,.json,application/zip,application/json"
              label={tt("import.choose", "Choose file")}
              hint={tt("import.chooseHint", "or drop it here. A .zip or .json file")}
              onFile={(f) => void send(f)}
              testId="import-file"
            />
            <ul className="grid list-disc gap-1 ps-5 text-xs text-muted-foreground">
              <li>{tt("import.zipWhat", "ZIP: everything, with the uploaded files.")}</li>
              <li>{tt("import.jsonWhat", "JSON: the data only. Uploaded files come in as names.")}</li>
              <li>{tt("import.looksFirst", "You see what is in the file before anything is added.")}</li>
            </ul>
          </div>
        )}
        {!sending && job && moving(job) && <Progress job={job} onCancel={() => void act(() => api.remove(job.id))} />}
        {!sending && job?.status === "ready" && job.preview && (
          <Preview
            key={job.id}
            job={job}
            preview={job.preview}
            onStart={(name, me) => act(() => api.start(job.id, name, me))}
            onCancel={() => void act(forget).then((ok) => ok && onClose())}
          />
        )}
        {!sending && job && (job.status === "refused" || job.status === "failed") && (
          <div className="grid gap-3 text-sm" data-testid="import-stopped">
            <div role="alert" className="grid gap-1 rounded-md bg-destructive/10 px-3 py-2 text-red-800 dark:text-red-200">
              <p className="flex items-start gap-2 font-medium">
                <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                {job.refusal ? refusalText(tt, job.refusal) : (problemText(tt, job.error ?? "") ?? t("errors.generic"))}
              </p>
              {job.refusal && refusalPlace(tt, job.refusal) && <p className="ps-6 text-xs">{refusalPlace(tt, job.refusal)}</p>}
            </div>
            <p className="text-muted-foreground">{tt("import.nothing", "Nothing was added. You can try again as often as you like.")}</p>
            <Button className="h-10 justify-self-start" onClick={() => void act(forget)} data-testid="import-again">
              {tt("import.another", "Choose another file")}
            </Button>
          </div>
        )}
        {!sending && job?.status === "done" && job.result && (
          <>
            <ImportReport
              result={job.result}
              onLeave={() => {
                onClose();
                onDone?.();
              }}
            />
            <p className="text-xs text-muted-foreground">
              {tt("import.again", "This result stays in the settings of the new workspace. Importing the same file again makes another workspace.")}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                className="h-auto min-h-10 whitespace-normal wrap-anywhere"
                onClick={() => {
                  const to = `/w/${job.result!.workspace_id}`;
                  void act(forget);
                  onClose();
                  onDone?.();
                  navigate(to);
                }}
                data-testid="import-open"
              >
                {tt("import.open", "Open “{{name}}”", { name: job.result.name })}
              </Button>
              <Button variant="ghost" className="h-10" onClick={() => void act(forget)}>
                {tt("import.oneMore", "Import another file")}
              </Button>
            </div>
          </>
        )}
        {(problem || error) && (
          <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-red-800 dark:text-red-200" data-testid="import-problem">
            {problem ?? errorMessage(t, error)}
          </p>
        )}
      </div>
    </>
  );
}

const Working = ({ text }: { text: string }) => (
  <p className="flex items-center gap-2 text-sm wrap-anywhere">
    <LoaderIcon className="size-4 shrink-0 motion-safe:animate-spin" aria-hidden="true" />
    {text}
  </p>
);

function Progress({ job, onCancel }: { job: ImportJob; onCancel: () => void }) {
  const { tt } = useText();
  const { step, done, total } = job.progress;
  const text =
    job.status === "checking"
      ? tt("import.checking", "Looking at what is in {{file}}…", { file: job.file_name })
      : step === "files"
        ? tt("import.copying", "Copying uploaded files…")
        : tt("import.saving", "Adding boards and cards…");
  return (
    <div className="grid gap-2 rounded-lg border p-3 text-sm" data-testid="import-running">
      <Working text={text} />
      <progress
        className="h-2 w-full accent-primary"
        max={100}
        value={total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0}
        aria-label={tt("import.progress", "Progress of the import")}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">{tt("export.goesOn", "You can close this window; it goes on.")}</span>
        <Button variant="outline" size="sm" className="pointer-coarse:h-11" onClick={onCancel} data-testid="import-cancel">
          {tt("common.cancel", "Cancel")}
        </Button>
      </div>
    </div>
  );
}

function Preview({
  job,
  preview,
  onStart,
  onCancel,
}: {
  job: ImportJob;
  preview: ImportPreview;
  onStart: (name: string, me: string | null) => Promise<boolean>;
  onCancel: () => void;
}) {
  const { tt, i18n } = useText();
  const ids = useId();
  const [name, setName] = useState(preview.name);
  const [me, setMe] = useState(preview.me ?? "");
  const [busy, setBusy] = useState(false);
  const s = preview.summary;
  const others = s.people.filter((p) => p.id !== me && p.cards + p.items > 0);
  const open = others.reduce((n, p) => n + p.cards + p.items, 0);
  const warnings = s.warnings.reduce((n, w) => n + w.count, 0) + s.unsupported.length;
  const known = s.people.find((p) => p.id === me);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    await onStart(name.trim(), me || null);
    setBusy(false);
  }

  return (
    <form className="grid gap-4 text-sm" onSubmit={submit} data-testid="import-preview">
      <div className="grid gap-3 rounded-lg border p-3">
        <div>
          <p className="font-medium wrap-anywhere" dir="auto">
            {s.head.workspace_name}
          </p>
          <p className="text-xs text-muted-foreground">
            {[
              s.head.exported_at && tt("import.exportedAt", "exported {{time}}", { time: formatDateTime(s.head.exported_at) }),
              s.head.app_version && tt("import.fromVersion", "from Kanban Craft {{version}}", { version: s.head.app_version }),
              fileSize(job.bytes, i18n.language),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <Amounts summary={s} />
        {s.files.listed > 0 && (
          <p className="text-xs" data-testid="import-files">
            {preview.with_files
              ? tt("import.filesIn", "{{n}} of {{total}} uploaded files are included ({{size}}).", {
                  n: s.files.included,
                  total: s.files.listed,
                  size: fileSize(s.files.bytes, i18n.language),
                })
              : tt("import.filesOut", "This file holds data only: {{count}} uploads come in as names, without something to open. To bring them too, export the workspace as ZIP.", {
                  one: "This file holds data only: {{count}} upload comes in as a name, without something to open. To bring it too, export the workspace as ZIP.",
                  count: s.files.listed,
                })}
          </p>
        )}
      </div>

      {preview.earlier && (
        <p className="flex items-start gap-2 rounded-md bg-amber-500/10 px-3 py-2" data-testid="import-earlier">
          <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {tt("import.earlier", "You imported this file before, as “{{name}}”. Importing it again makes a second workspace.", { name: preview.earlier.name })}
        </p>
      )}

      <FormField
        label={tt("import.name", "Name of the new workspace")}
        value={name}
        maxLength={100}
        required
        dir="auto"
        onChange={(e) => setName(e.target.value)}
        data-testid="import-name"
      />

      {s.people.length > 0 && (
        <div className="grid gap-1.5">
          <Label htmlFor={`${ids}-me`}>{tt("import.me", "Who are you in this file?")}</Label>
          <SelectField
            id={`${ids}-me`}
            value={me}
            onValueChange={setMe}
            options={[
              { value: "", label: tt("import.nobody", "None of these people") },
              ...s.people.map((p) => ({ value: p.id, label: p.email ? `${p.name} (${p.email})` : p.name })),
            ]}
            className="w-full"
            data-testid="import-me"
          />
          <p className="text-xs text-muted-foreground">
            {known
              ? tt("import.meHint", "What is assigned to {{name}} will be assigned to you.", { name: known.name })
              : tt("import.meNone", "Choose yourself to keep the cards that are assigned to you.")}
          </p>
        </div>
      )}

      <div className="grid gap-1">
        {s.people_total > 0 && (
          <details data-testid="import-people">
            <summary className="cursor-pointer font-medium pointer-coarse:py-2">
              {tt("import.people", "People and permissions")}
              {open > 0 && ` (${tt("import.openAssignments", "{{count}} assignments stay open", { one: "{{count}} assignment stays open", count: open })})`}
            </summary>
            <div className="mt-2 grid gap-2 text-xs text-muted-foreground">
              <p>{tt("import.peopleHint", "You become the owner. Nobody else gets in: no accounts are made and no invitations are sent. Private boards stay private.")}</p>
              <p>{tt("import.authorsHint", "Comments and history keep the names they had, marked “imported”. They don't belong to anyone's account here.")}</p>
              {others.length > 0 && (
                <>
                  <p className="text-foreground">{tt("import.othersHint", "Work of these people comes in without an assignee, and you get a list of it:")}</p>
                  <ul className="grid max-h-40 gap-0.5 overflow-y-auto" tabIndex={0} aria-label={tt("import.others", "People whose work stays open")}>
                    {others.map((p) => (
                      <li key={p.id} className="flex justify-between gap-2">
                        <span className="wrap-anywhere" dir="auto">
                          {p.name}
                        </span>
                        <span className="shrink-0 tabular-nums">{p.cards + p.items}</span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          </details>
        )}
        {warnings > 0 && (
          <details data-testid="import-preview-warnings">
            <summary className="cursor-pointer font-medium pointer-coarse:py-2">
              {tt("import.warnings", "Warnings")} ({warnings})
            </summary>
            <div className="mt-2">
              <Warnings summary={s} />
            </div>
          </details>
        )}
        <details>
          <summary className="cursor-pointer font-medium pointer-coarse:py-2">{tt("import.notIn", "What doesn't come along")}</summary>
          <ul className="mt-2 grid list-disc gap-1 ps-5 text-xs text-muted-foreground">
            <li>{tt("import.notSecrets", "Passwords, access tokens, connections and invitation links. An export never holds them.")}</li>
            <li>{tt("import.notPersonal", "Notifications, favorites and saved searches. They are personal.")}</li>
            <li>{tt("import.notRunning", "Automations come in turned off, and automatic cleanup stays off.")}</li>
            <li>{tt("import.format", "Export format: version {{version}}", { version: s.head.format_version })}</li>
          </ul>
        </details>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="h-10" disabled={busy || !name.trim()} aria-busy={busy} data-testid="import-start">
          {tt("import.start", "Import")}
        </Button>
        <Button type="button" variant="ghost" className="h-10" onClick={onCancel} data-testid="import-preview-cancel">
          {tt("common.cancel", "Cancel")}
        </Button>
      </div>
    </form>
  );
}
