// "Instance administration > Backups and retention": making, checking, loading
// and scheduling backups without leaving the page (ADR-0044).
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClockIcon, CheckIcon, CircleAlertIcon, CircleCheckIcon, DownloadIcon, FolderIcon, HardDriveDownloadIcon, HistoryIcon, Loader2Icon, ShieldCheckIcon, Trash2Icon } from "lucide-react";
import { errorMessage } from "@/app/errors";
import { FormField } from "@/components/FormField";
import { PasswordField } from "@/components/PasswordFields";
import { TimeField } from "@/components/TimeField";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { HelpLink } from "@/features/help/HelpLink";
import { useText } from "@/features/v3/text";
import { ApiError } from "@/lib/api";
import { backups as api, type Backup, type BackupPlan, type Backups as Data, type BackupsHere, type BackupStep } from "@/lib/api-backups";
import { copyText } from "@/lib/clipboard";
import { formatDateTime } from "@/lib/i18n";
import { fileSize } from "@/lib/size";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { Busy, Failed, Loading, Panel, Problem, Tick } from "./parts";

const KEY = ["backups"];
const HELP = "backups";

export function Backups() {
  const { tt } = useText();
  const query = useQuery({
    queryKey: KEY,
    queryFn: api.show,
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: (q) => (q.state.data?.available && q.state.data.running ? 1000 : 60_000),
  });
  const title = tt("admin.backups", "Backups");
  /** Since when a restore is being followed; it stays on screen while the server restarts. */
  const [restoring, setRestoring] = useState<{ since: string } | null>(null);
  const running = query.data?.available ? query.data.running : null;
  const since = restoring?.since ?? (running?.kind === "restore" ? running.started_at : null);
  if (since) return <Restoring since={since} onKeep={() => !restoring && setRestoring({ since })} onClose={() => (setRestoring(null), void query.refetch())} />;
  if (query.error && !query.data) return <Failed error={query.error} onRetry={() => void query.refetch()} />;
  if (!query.data) return <Loading />;
  if (!query.data.available)
    return (
      <Panel title={title} action={<HelpLink to={HELP} about={title} />} testId="admin-backups">
        <p className="max-w-prose text-sm text-muted-foreground" data-testid="backups-elsewhere">
          {query.data.reason === "off"
            ? tt("backup.off", "Backups from this page are switched off in the settings of this server. Whoever runs the server takes care of them.")
            : tt("backup.notHere", "Backups can be made from this page when Kanban Craft runs on Windows with its own database, started with “Start Kanban Craft”. This server is set up differently, so whoever runs it takes care of backups.")}
        </p>
      </Panel>
    );
  const s = query.data.schedule;
  return (
    <>
      <Now data={query.data} />
      <Plan key={[s.every, s.minute, s.weekday, s.keep].join()} data={query.data} />
      <List data={query.data} onRestore={(from) => setRestoring({ since: from })} />
    </>
  );
}

/** Starts something and shows what the server then says. */
function useRun() {
  const { t } = useText();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function run(work: () => Promise<Data>) {
    setBusy(true);
    setError(undefined);
    try {
      qc.setQueryData(KEY, await work());
      void qc.invalidateQueries({ queryKey: ["security-events"] });
      return true;
    } catch (err) {
      setError(errorMessage(t, err));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run };
}

function useWords() {
  const { tt } = useText();
  return {
    step: (step: BackupStep) =>
      ({
        saving: tt("backup.saving", "Copying the data and the uploaded files"),
        verifying: tt("backup.verifying", "Loading the copy once, to be sure it works"),
        checking: tt("backup.checking", "Checking that the backup is complete"),
        loading: tt("backup.loading", "Loading it beside your data"),
        updating: tt("backup.updating", "Bringing it up to this version and comparing it"),
        exchanging: tt("backup.exchanging", "Putting it in place"),
        starting: tt("backup.starting", "Starting Kanban Craft again"),
      })[step],
    why: (problem: string) =>
      (
        ({
          disk_full: tt("backup.whyDisk", "The disk is full. Make room, then try again."),
          newer_version: tt("backup.whyNewer", "This backup was made by a newer version of Kanban Craft. Update Kanban Craft first."),
          damaged: tt("backup.whyDamaged", "The files of this backup are damaged, so it can’t be used. Choose another one."),
          files_missing: tt("backup.whyFiles", "Uploaded files that belong to this backup are missing."),
          foreign: tt("backup.whyForeign", "This file is a backup of another program."),
          in_use: tt("backup.whyInUse", "Another program or a second copy of Kanban Craft is using the data. Close it, then try again."),
          busy: tt("backup.whyBusy", "Another restore was running."),
          safety_backup: tt("backup.whySafety", "Your present data couldn’t be backed up first, so nothing was replaced."),
        }) as Record<string, string>
      )[problem] ?? tt("backup.whyOther", "Something unexpected went wrong. The technical details help whoever looks after this computer."),
  };
}

const WEEK = 8 * 24 * 3600_000;

function Now({ data }: { data: BackupsHere }) {
  const { tt } = useText();
  const words = useWords();
  const { busy, error, run } = useRun();
  const title = tt("admin.backups", "Backups");
  const { running, last, schedule } = data;
  const newest = data.backups.find((b) => !b.files_missing);
  const failed = !running && last?.problem ? last : null;
  // The time of the last look is as good as now, and doesn't change while drawing.
  const [now] = useState(() => Date.now());
  const old = !newest || now - Date.parse(newest.created_at) > WEEK;
  return (
    <Panel title={title} action={<HelpLink to={HELP} about={title} />} testId="admin-backups">
      <p className="max-w-prose text-sm text-muted-foreground">
        {tt("backup.intro", "A backup is a complete copy of this installation: every workspace, account, comment and uploaded file. People can go on working while one is made.")}
      </p>
      <div className={cn("flex flex-wrap items-center gap-4 rounded-xl border p-4", old && !running ? "border-amber-600/40 bg-amber-500/10" : "bg-muted/40")}>
        <span className={cn("grid size-11 shrink-0 place-items-center rounded-full", old && !running ? "bg-amber-500/20 text-amber-800 dark:text-amber-200" : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300")}>
          {running ? <Loader2Icon className="size-5 animate-spin" aria-hidden="true" /> : old ? <CircleAlertIcon className="size-5" aria-hidden="true" /> : <ShieldCheckIcon className="size-5" aria-hidden="true" />}
        </span>
        <div className="min-w-0 flex-1 basis-56" role="status" data-testid="backup-status">
          {running ? (
            <>
              <p className="font-medium">
                {running.kind === "check"
                  ? tt("backup.isChecking", "A backup is being checked")
                  : running.kind === "tidy"
                    ? tt("backup.isTidying", "Old copies are being removed")
                    : tt("backup.isMaking", "A backup is being made")}
              </p>
              {running.kind !== "tidy" && <p className="text-sm text-muted-foreground">{words.step(running.step ?? (running.kind === "backup" ? "saving" : "checking"))}…</p>}
            </>
          ) : (
            <>
              <p className="font-medium">{newest ? tt("backup.lastAt", "Last backup: {{when}}", { when: formatDateTime(newest.created_at) }) : tt("backup.never", "There is no backup yet")}</p>
              <p className="text-sm text-muted-foreground">
                {schedule.next
                  ? tt("backup.nextAt", "The next automatic one is due {{when}}.", { when: formatDateTime(schedule.next) })
                  : tt("backup.noPlan", "Automatic backups are off. Switch them on below, and you don’t have to remember.")}
              </p>
            </>
          )}
        </div>
        <Button className="h-10 pointer-coarse:h-11" disabled={busy || !!running} onClick={() => void run(api.start)} data-testid="backup-now">
          {busy ? <Busy on /> : <HardDriveDownloadIcon aria-hidden="true" />}
          {tt("backup.now", "Back up now")}
        </Button>
      </div>
      <Problem text={error} />
      {failed && (
        <Trouble
          title={
            failed.kind === "check"
              ? tt("backup.checkFailed", "The backup you checked can’t be used")
              : failed.kind === "restore"
                ? tt("backup.restoreFailed", "The backup was not loaded. Your data is as it was before.")
                : failed.kind === "tidy"
                  ? tt("backup.tidyFailed", "The old copies could not be removed")
                  : failed.automatic
                    ? tt("backup.autoFailed", "The last automatic backup failed ({{when}})", { when: formatDateTime(failed.at) })
                    : tt("backup.failed", "The last backup failed ({{when}})", { when: formatDateTime(failed.at) })
          }
          why={words.why(failed.problem!)}
          detail={failed.detail}
        />
      )}
      {!running && !failed && last && Date.parse(last.at) > now - 600_000 && (
        <p className="flex items-center gap-2 text-sm" data-testid="backup-done">
          <CircleCheckIcon className="size-4 shrink-0 text-emerald-700 dark:text-emerald-300" aria-hidden="true" />
          {last.kind === "check"
            ? tt("backup.checkDone", "Checked: this backup is complete and can be loaded.")
            : last.kind === "restore"
              ? tt("backup.restoreDone", "The backup was loaded. You are working with its data now.")
              : last.kind === "tidy"
                ? tt("backup.tidyDone", "The old copies are removed.")
                : tt("backup.done", "The backup is made, and was loaded once to be sure it works.")}
        </p>
      )}
    </Panel>
  );
}

function Trouble({ title, why, detail }: { title: string; why: string; detail: string | null }) {
  const { tt } = useText();
  return (
    <div role="alert" className="grid gap-1.5 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm" data-testid="backup-problem">
      <p className="flex items-start gap-2 font-medium">
        <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
        {title}
      </p>
      <p className="ps-6">{why}</p>
      {detail && (
        <details className="ps-6">
          <summary className="cursor-pointer text-xs text-muted-foreground pointer-coarse:py-2">{tt("backup.details", "Technical details")}</summary>
          <pre tabIndex={0} dir="ltr" className="mt-1.5 max-h-48 overflow-auto rounded-md bg-background p-2 text-xs whitespace-pre-wrap wrap-anywhere">
            {detail}
          </pre>
        </details>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ automatic

const device = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const two = (n: number) => String(n).padStart(2, "0");

function Plan({ data }: { data: BackupsHere }) {
  const { tt, i18n } = useText();
  const { busy, error, run } = useRun();
  const id = useId();
  const was = data.schedule;
  const [every, setEvery] = useState(was.every);
  const [weekday, setWeekday] = useState(was.weekday);
  const [time, setTime] = useState(`${two(Math.floor(was.minute / 60))}:${two(was.minute % 60)}`);
  const [keep, setKeep] = useState(String(was.keep));
  const zone = was.every === "off" ? device() : was.timezone;
  const [h, m] = time.split(":").map(Number);
  const minute = (h ?? 0) * 60 + (m ?? 0);
  const n = Number(keep);
  const inRange = Number.isInteger(n) && n >= 1 && n <= 365;
  const valid = every === "off" || (time !== "" && inRange);
  const plan: BackupPlan = { every, weekday, minute: time ? minute : was.minute, timezone: zone, keep: every === "off" ? was.keep : n };
  const dirty = every !== was.every || (every !== "off" && (minute !== was.minute || n !== was.keep || (every === "week" && weekday !== was.weekday)));
  // 1 January 2024 was a Monday.
  const days = Array.from({ length: 7 }, (_, i) => ({ value: String(i + 1), label: new Intl.DateTimeFormat(i18n.language, { weekday: "long", timeZone: "UTC" }).format(Date.UTC(2024, 0, i + 1)) }));
  const title = tt("backup.plan", "Automatic backups");

  async function save(e: FormEvent) {
    e.preventDefault();
    if (await run(() => api.schedule(plan))) toast.success(every === "off" ? tt("backup.planOff", "Saved. Backups are made only when you ask for one.") : tt("backup.planOn", "Saved. Kanban Craft makes your backups now."));
  }
  return (
    <Panel title={title} testId="backup-plan">
      <form className="grid gap-4" onSubmit={save} noValidate>
        <div role="radiogroup" aria-label={title} className="grid gap-2 sm:grid-cols-3">
          {(
            [
              ["off", tt("backup.planNever", "Off"), tt("backup.planNeverHint", "Only when you ask for one")],
              ["day", tt("backup.daily", "Every day"), tt("backup.dailyHint", "Recommended: at most a day is lost")],
              ["week", tt("backup.weekly", "Every week"), tt("backup.weeklyHint", "For installations that change little")],
            ] as const
          ).map(([value, name, hint]) => (
            <label
              key={value}
              className={cn(
                "flex cursor-pointer items-start gap-2 rounded-lg border p-3 text-sm has-focus-visible:ring-2 has-focus-visible:ring-ring",
                every === value ? "border-primary bg-primary/5" : "hover:bg-muted/50",
              )}
            >
              <input type="radio" name={id} className="mt-0.5 size-4 shrink-0 accent-primary" checked={every === value} onChange={() => setEvery(value)} data-testid={`backup-every-${value}`} />
              <span>
                <span className="block font-medium">{name}</span>
                <span className="block text-xs text-muted-foreground">{hint}</span>
              </span>
            </label>
          ))}
        </div>
        {every !== "off" && (
          <div className="flex flex-wrap items-start gap-x-6 gap-y-4">
            {every === "week" && (
              <div className="grid gap-1.5">
                <Label htmlFor={`${id}-day`}>{tt("backup.weekday", "On")}</Label>
                <SelectField id={`${id}-day`} className="h-10 w-40" value={String(weekday)} options={days} onValueChange={(v) => setWeekday(Number(v))} data-testid="backup-weekday" />
              </div>
            )}
            <div className="grid gap-1.5">
              <span className="text-sm leading-none font-medium">{tt("backup.time", "At")}</span>
              <TimeField label={tt("backup.timeOf", "Time of the backup")} value={time} onChange={setTime} data-testid="backup-time" />
              <span className="text-xs text-muted-foreground">{tt("backup.zone", "Time zone: {{zone}}", { zone: zone.replaceAll("_", " ") })}</span>
            </div>
            <div className="w-64">
              <FormField
                label={tt("backup.keep", "Automatic backups to keep")}
                type="number"
                inputMode="numeric"
                min={1}
                max={365}
                value={keep}
                onChange={(e) => setKeep(e.target.value)}
                hint={tt("backup.keepHint", "The oldest automatic one makes room. Backups you make yourself always stay.")}
                error={inRange ? undefined : tt("backup.keepRange", "From 1 to 365")}
                data-testid="backup-keep"
              />
            </div>
          </div>
        )}
        <Problem text={error} />
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" className="h-10 pointer-coarse:h-11" disabled={busy || !dirty || !valid} data-testid="backup-plan-save">
            <Busy on={busy} />
            {tt("admin.save", "Save")}
          </Button>
          {every !== "off" && (
            <p className="flex min-w-0 flex-1 basis-60 items-center gap-1.5 text-xs text-muted-foreground">
              <CalendarClockIcon className="size-4 shrink-0" aria-hidden="true" />
              {tt("backup.missed", "If the computer is off at that time, the backup is made when Kanban Craft runs again.")}
            </p>
          )}
        </div>
      </form>
    </Panel>
  );
}

// ----------------------------------------------------------------------- list

const FIRST = 8;

function List({ data, onRestore }: { data: BackupsHere; onRestore: (since: string) => void }) {
  const { tt } = useText();
  const { busy, error, run } = useRun();
  const [all, setAll] = useState(false);
  const [asking, setAsking] = useState<{ what: "restore" | "download"; backup: Backup } | null>(null);
  const shown = all ? data.backups : data.backups.slice(0, FIRST);
  const off = busy || !!data.running;
  const remove = (b: Backup) => {
    if (window.confirm(tt("backup.removeSure", "Delete the backup of {{when}} for good? Your present data stays.", { when: formatDateTime(b.created_at) }))) void run(() => api.remove(b.name));
  };
  return (
    <Panel title={tt("backup.yours", "Your backups")} testId="backup-list">
      {data.backups.length === 0 ? (
        <p className="text-sm text-muted-foreground">{tt("backup.none", "Backups appear here, with a way to check, download and load each one.")}</p>
      ) : (
        <ul className="grid gap-2">
          {shown.map((b) => (
            <Row
              key={b.name}
              backup={b}
              off={off}
              checking={data.running?.kind === "check" && data.running.name === b.name}
              onCheck={() => void run(() => api.check(b.name))}
              onDownload={() => setAsking({ what: "download", backup: b })}
              onRestore={() => setAsking({ what: "restore", backup: b })}
              onRemove={() => remove(b)}
            />
          ))}
        </ul>
      )}
      {data.backups.length > FIRST && !all && (
        <Button variant="outline" className="h-9 justify-self-start pointer-coarse:h-11" onClick={() => setAll(true)}>
          {tt("backup.more", "Show all {{n}}", { n: data.backups.length })}
        </Button>
      )}
      <Problem text={error} />
      {data.kept > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/40 p-3 text-sm" data-testid="backup-kept">
          <p className="min-w-0 flex-1 basis-60">
            {tt("backup.kept", "Your data from before {{count}} earlier restores is still kept on this computer, in case you need it.", { one: "Your data from before the last restore is still kept on this computer, in case you need it.", count: data.kept })}
          </p>
          <Button
            variant="outline"
            className="h-9 pointer-coarse:h-11"
            disabled={off}
            onClick={() => {
              if (window.confirm(tt("backup.keptSure", "Remove these older copies for good? Your present data and your backups stay."))) void run(api.removeKept);
            }}
          >
            {tt("backup.keptRemove", "Free the space")}
          </Button>
        </div>
      )}
      <Elsewhere folder={data.folder} />
      {asking?.what === "download" && <DownloadDialog backup={asking.backup} onClose={() => setAsking(null)} />}
      {asking?.what === "restore" && <RestoreDialog backup={asking.backup} onClose={() => setAsking(null)} onStarted={onRestore} />}
    </Panel>
  );
}

interface RowProps {
  backup: Backup;
  off: boolean;
  checking: boolean;
  onCheck: () => void;
  onDownload: () => void;
  onRestore: () => void;
  onRemove: () => void;
}

function Row({ backup: b, off, checking, onCheck, onDownload, onRestore, onRemove }: RowProps) {
  const { tt, i18n } = useText();
  const when = formatDateTime(b.created_at);
  const of = <span className="sr-only">: {when}</span>;
  const c = b.contents;
  const holds = [
    c?.cards !== undefined && tt("backup.cards", "{{count}} cards", { one: "{{count}} card", count: c.cards }),
    c?.boards !== undefined && tt("backup.boards", "{{count}} boards", { one: "{{count}} board", count: c.boards }),
    c?.users !== undefined && tt("backup.people", "{{count}} accounts", { one: "{{count}} account", count: c.users }),
    b.files > 0 && tt("backup.files", "{{count}} uploaded files", { one: "{{count}} uploaded file", count: b.files }),
    fileSize(b.bytes, i18n.language),
  ].filter(Boolean);
  const small = "h-9 pointer-coarse:h-11";
  const good = <CircleCheckIcon className="size-3.5 shrink-0 text-emerald-700 dark:text-emerald-300" aria-hidden="true" />;
  const bad = <CircleAlertIcon className="size-3.5 shrink-0 text-destructive" aria-hidden="true" />;
  return (
    <li className="grid gap-2.5 rounded-lg border p-3" data-testid="backup" data-name={b.name}>
      <div className="grid min-w-0 gap-1">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <span className="font-medium">{when}</span>
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
            {
              {
                person: tt("backup.byYou", "Made by hand"),
                automatic: tt("backup.byItself", "Automatic"),
                before_update: tt("backup.beforeUpdate", "Before an update"),
                before_restore: tt("backup.beforeRestore", "Before a restore"),
              }[b.made_by]
            }
          </span>
        </p>
        <p className="text-xs text-muted-foreground">{holds.join(" · ")}</p>
        <p className="flex items-center gap-1.5 text-xs" data-testid="backup-health">
          {b.files_missing ? (
            <>
              {bad}
              {tt("backup.incomplete", "Its uploaded files are missing from the backups folder")}
            </>
          ) : b.checked?.ok === false ? (
            <>
              {bad}
              {tt("backup.unusable", "Can’t be used: the last check failed")}
            </>
          ) : b.checked ? (
            <>
              {good}
              {tt("backup.checkedAt", "Checked {{when}}: it can be loaded", { when: formatDateTime(b.checked.at) })}
            </>
          ) : b.verified ? (
            <>
              {good}
              {tt("backup.verified", "Tested when it was made")}
            </>
          ) : (
            tt("backup.unchecked", "Not checked yet")
          )}
        </p>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <Button variant="outline" className={small} disabled={off || b.files_missing} onClick={onRestore} data-testid="backup-restore">
          <HistoryIcon aria-hidden="true" />
          {tt("backup.restore", "Restore…")}
          {of}
        </Button>
        <Button variant="outline" className={small} disabled={off} onClick={onDownload} data-testid="backup-download">
          <DownloadIcon aria-hidden="true" />
          {tt("backup.download", "Download")}
          {of}
        </Button>
        <Button variant="outline" className={small} disabled={off} onClick={onCheck} data-testid="backup-check">
          {checking ? <Busy on /> : <ShieldCheckIcon aria-hidden="true" />}
          {tt("backup.check", "Check")}
          {of}
        </Button>
        <Button variant="ghost" className={cn(small, "text-red-700 dark:text-red-300")} disabled={off} onClick={onRemove} data-testid="backup-remove">
          <Trash2Icon aria-hidden="true" />
          {tt("backup.remove", "Delete")}
          {of}
        </Button>
      </div>
    </li>
  );
}

function Elsewhere({ folder }: { folder: string }) {
  const { tt } = useText();
  return (
    <details className="rounded-lg border p-3 text-sm">
      <summary className="cursor-pointer font-medium pointer-coarse:py-2">{tt("backup.elsewhere", "Keep a copy somewhere else, or move to another computer")}</summary>
      <div className="mt-2 grid max-w-prose gap-2 text-muted-foreground">
        <p>{tt("backup.elsewhere1", "A backup on the same disk doesn’t help when that disk breaks. Download one now and then, and keep it in a safe place, such as an external drive. It holds everything people wrote, so keep it private.")}</p>
        <p>{tt("backup.elsewhere2", "To load a downloaded backup here or on another computer, unpack the ZIP file into the backups folder of that installation, so that its files lie directly in that folder. It then appears in this list, ready to check and restore.")}</p>
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex min-w-0 items-center gap-1.5 rounded-md bg-muted px-2 py-1 text-xs text-foreground">
            <FolderIcon className="size-4 shrink-0" aria-hidden="true" />
            <span dir="ltr" className="wrap-anywhere" data-testid="backup-folder">
              {folder}
            </span>
          </span>
          <Button
            variant="outline"
            size="sm"
            className="pointer-coarse:h-11"
            onClick={() => void copyText(folder).then((ok) => ok && toast.success(tt("backup.copied", "Copied. Paste it into the address bar of the File Explorer.")))}
          >
            {tt("backup.copyFolder", "Copy the folder’s name")}
          </Button>
        </div>
      </div>
    </details>
  );
}

// -------------------------------------------------------------------- dialogs

/** A wrong password is shown at its field, any other reason below the form. */
function useAsked() {
  const { t } = useText();
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState<string>();
  const [error, setError] = useState<string>();
  async function ask(work: () => Promise<void>) {
    setBusy(true);
    setWrong(undefined);
    setError(undefined);
    try {
      await work();
    } catch (err) {
      (err instanceof ApiError && err.code === "wrong_password" ? setWrong : setError)(errorMessage(t, err));
    } finally {
      setBusy(false);
    }
  }
  return { busy, wrong, error, ask, forget: () => setWrong(undefined) };
}

function DownloadDialog({ backup, onClose }: { backup: Backup; onClose: () => void }) {
  const { t, tt } = useText();
  const [password, setPassword] = useState("");
  const { busy, wrong, error, ask, forget } = useAsked();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void ask(async () => {
      const link = document.createElement("a");
      link.href = await api.download(backup.name, password);
      link.download = "";
      link.click();
      toast.success(tt("backup.downloading", "The download starts. Keep the file private."));
      onClose();
    });
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="sm:max-w-md" data-testid="backup-download-dialog">
        <DialogHeader>
          <DialogTitle className="pe-8">{tt("backup.downloadTitle", "Download this backup")}</DialogTitle>
          <DialogDescription>
            {tt("backup.downloadHow", "One ZIP file with everything from {{when}}: also private boards, and everybody’s protected passwords. Enter your password to go on.", { when: formatDateTime(backup.created_at) })}
          </DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={submit}>
          <PasswordField label={tt("backup.password", "Your password")} autoComplete="current-password" value={password} onChange={(e) => (setPassword(e.target.value), forget())} error={wrong} autoFocus data-testid="backup-password" />
          <Problem text={error} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" className="h-10 pointer-coarse:h-11" disabled={busy} onClick={onClose}>
              {t("board.cancel")}
            </Button>
            <Button type="submit" className="h-10 pointer-coarse:h-11" disabled={busy || !password} data-testid="backup-download-start">
              <Busy on={busy} />
              {tt("backup.download", "Download")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RestoreDialog({ backup, onClose, onStarted }: { backup: Backup; onClose: () => void; onStarted: (since: string) => void }) {
  const { t, tt } = useText();
  const [password, setPassword] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [end, setEnd] = useState(false);
  const { busy, wrong, error, ask, forget } = useAsked();
  const when = formatDateTime(backup.created_at);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void ask(async () => {
      const now = await api.restore(backup.name, { password, acknowledged: agreed, end_integrations: end });
      const since = now.available ? (now.running?.started_at ?? now.last?.at) : undefined;
      onClose();
      onStarted(since ?? new Date().toISOString());
    });
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="backup-restore-dialog">
        <DialogHeader>
          <DialogTitle className="pe-8">{tt("backup.restoreTitle", "Go back to {{when}}", { when })}</DialogTitle>
          <DialogDescription>{tt("backup.restoreHow", "This replaces everything in this installation, for everybody, with what was there at that time.")}</DialogDescription>
        </DialogHeader>
        <ul className="grid gap-1.5 rounded-lg bg-muted/50 p-3 text-sm">
          {[
            tt("backup.restore1", "The backup is checked and loaded beside your data first. If anything is wrong with it, nothing changes."),
            tt("backup.restore2", "Your present data is backed up before it is replaced, so you can come back to it."),
            tt("backup.restore3", "Kanban Craft restarts. Then everybody signs in again, with the password they had at that time."),
          ].map((x) => (
            <li key={x} className="flex gap-2">
              <CheckIcon className="mt-0.5 size-4 shrink-0 text-emerald-700 dark:text-emerald-300" aria-hidden="true" />
              {x}
            </li>
          ))}
        </ul>
        <form className="grid gap-4" onSubmit={submit}>
          <Tick checked={agreed} onChange={setAgreed} testId="backup-agree">
            {tt("backup.agree", "I understand: what anybody entered after {{when}} will no longer be there.", { when })}
          </Tick>
          <Tick checked={end} onChange={setEnd} testId="backup-end-integrations">
            {tt("backup.endIntegrations", "Also end all access tokens and connected apps from that time")}
          </Tick>
          <PasswordField label={tt("backup.password", "Your password")} autoComplete="current-password" value={password} onChange={(e) => (setPassword(e.target.value), forget())} error={wrong} data-testid="backup-password" />
          <Problem text={error} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" className="h-10 pointer-coarse:h-11" disabled={busy} onClick={onClose}>
              {t("board.cancel")}
            </Button>
            <Button type="submit" variant="destructive" className="h-10 pointer-coarse:h-11" disabled={busy || !password || !agreed} data-testid="backup-restore-start">
              <Busy on={busy} />
              {tt("backup.restoreStart", "Replace the data and restart")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- the restore

const STEPS: BackupStep[] = ["checking", "loading", "updating", "exchanging", "starting"];
type End = { problem: string | null; detail: string | null };

/** Follows a restore, also while the server is stopped and started again. */
function Restoring({ since, onKeep, onClose }: { since: string; onKeep: () => void; onClose: () => void }) {
  const { tt } = useText();
  const words = useWords();
  const [step, setStep] = useState<BackupStep>("checking");
  const [end, setEnd] = useState<End | null>(null);
  const keep = useRef(onKeep);
  useEffect(() => {
    // Found running when the page was opened: stay here until it has ended.
    keep.current();
    let timer: ReturnType<typeof setTimeout>;
    let over = false;
    const look = async () => {
      try {
        const now = await api.show();
        if (over || !now.available) return;
        const last = now.last;
        if (now.running?.kind === "restore") {
          const at = now.running.step;
          // The safety backup is made while the data is exchanged.
          if (at) setStep(at === "saving" || at === "verifying" ? "exchanging" : at);
        } else if (last?.kind === "restore" && Date.parse(last.at) >= Date.parse(since)) {
          setEnd(last);
          return;
        }
      } catch (err) {
        if (over) return;
        // Everybody is signed out by a restore that worked.
        if (err instanceof ApiError && err.status === 401) {
          setEnd({ problem: null, detail: null });
          return;
        }
        // It is stopped at the moment.
        setStep("starting");
      }
      timer = setTimeout(() => void look(), 1500);
    };
    void look();
    return () => {
      over = true;
      clearTimeout(timer);
    };
  }, [since]);
  const at = STEPS.indexOf(step);
  return (
    <Panel title={tt("backup.restoring", "Restoring a backup")} testId="restoring">
      {!end ? (
        <div className="grid gap-3 text-sm">
          <p className="max-w-prose text-muted-foreground">{tt("backup.stay", "Keep this page open; it says when Kanban Craft is ready. Please don’t switch off the computer.")}</p>
          <ol className="grid gap-2" aria-live="polite">
            {STEPS.map((s, i) => (
              <Step key={s} state={i < at ? "done" : i === at ? "now" : "later"}>
                {words.step(s)}
              </Step>
            ))}
          </ol>
        </div>
      ) : end.problem ? (
        <div className="grid justify-items-start gap-3">
          <div className="w-full">
            <Trouble title={tt("backup.restoreFailed", "The backup was not loaded. Your data is as it was before.")} why={words.why(end.problem)} detail={end.detail} />
          </div>
          <Button variant="outline" className="h-10 pointer-coarse:h-11" onClick={onClose}>
            {tt("backup.back", "Back to the backups")}
          </Button>
        </div>
      ) : (
        <div className="grid justify-items-start gap-3 text-sm" role="status" data-testid="restore-done">
          <p className="flex items-center gap-2 font-medium">
            <CircleCheckIcon className="size-5 shrink-0 text-emerald-700 dark:text-emerald-300" aria-hidden="true" />
            {tt("backup.isBack", "Done. Kanban Craft runs with the data of your backup.")}
          </p>
          <p className="max-w-prose text-muted-foreground">
            {tt("backup.signInAgain", "Everybody signs in again now, with the password from the time of the backup. Your data from before is in the list of backups, too.")}
          </p>
          <Button className="h-10 pointer-coarse:h-11" onClick={() => window.location.assign("/")} data-testid="restore-go">
            {tt("backup.goOn", "Go to Kanban Craft")}
          </Button>
        </div>
      )}
    </Panel>
  );
}

function Step({ state, children }: { state: "done" | "now" | "later"; children: ReactNode }) {
  return (
    <li className={cn("flex items-center gap-2.5", state === "later" && "text-muted-foreground", state === "now" && "font-medium")} aria-current={state === "now" ? "step" : undefined}>
      <span className={cn("grid size-6 shrink-0 place-items-center rounded-full border", state === "done" && "border-emerald-600/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300")}>
        {state === "done" ? <CheckIcon className="size-3.5" aria-hidden="true" /> : state === "now" ? <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" /> : null}
      </span>
      {children}
    </li>
  );
}
