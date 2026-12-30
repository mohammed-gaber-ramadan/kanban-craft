// What is kept about a person, and deleting the account. What stands in the
// way, and what goes, is looked up first and shown before anything is asked.
import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { OctagonAlertIcon } from "lucide-react";
import { errorMessage, fieldOf } from "@/app/errors";
import { forget } from "@/app/queries";
import { PasswordField } from "@/components/PasswordFields";
import { Button, buttonVariants } from "@/components/ui/button";
import { HelpLink } from "@/features/help/HelpLink";
import { useText } from "@/features/v3/text";
import { account, type AssessedWorkspace, type Assessment } from "@/lib/api-account";
import { Link, navigate, setGuard } from "@/lib/router";
import { Busy, Facts, Failed, Loading, Panel, Problem, Tick } from "./parts";

const KEY = ["deletion"];

export function Privacy() {
  const { tt } = useText();
  const query = useQuery({ queryKey: KEY, queryFn: account.assess, staleTime: 0, refetchOnWindowFocus: true });
  const a = query.data;
  return (
    <>
      <Panel title={tt("privacy.kept", "What is kept about you")} action={<HelpLink to="privacy" about={tt("account.privacy", "Privacy and data")} />} testId="privacy-kept">
        <p className="max-w-prose text-sm text-muted-foreground">
          {tt("privacy.where", "Everything is stored on this installation. Kanban Craft sends nothing about you or your work to a cloud service, and nobody is tracking what you do. AI apps see only what you allow when you connect them yourself, and Crafty sends a board to the AI service it is set up with only when you ask it something.")}
        </p>
        {query.isPending && <Loading />}
        {query.error && <Failed error={query.error} onRetry={() => void query.refetch()} />}
        {a && (
          <Facts
            testId="privacy-counts"
            items={[
              { name: tt("privacy.workspaces", "Workspaces you are in"), value: a.workspaces.length },
              { name: tt("privacy.cards", "Cards you created"), value: a.cards_created },
              { name: tt("privacy.assigned", "Cards assigned to you"), value: a.assignments },
              { name: tt("privacy.comments", "Comments"), value: a.comments },
              { name: tt("privacy.files", "Files you uploaded"), value: a.files },
              { name: tt("privacy.templates", "Personal templates"), value: a.personal_templates },
              { name: tt("privacy.automations", "Automations you set up"), value: a.automations },
              { name: tt("privacy.devices", "Signed-in devices"), value: a.sessions },
              { name: tt("privacy.tokens", "Access tokens"), value: a.tokens },
              { name: tt("privacy.connections", "Connected AI apps"), value: a.connections },
            ]}
          />
        )}
        <p className="max-w-prose text-sm text-muted-foreground">
          {tt("privacy.export", "Owners and admins can download a whole workspace from its settings, under “Export workspace”. That copy holds the workspace’s shared content, not your private account settings.")}
        </p>
      </Panel>
      {a && <DeleteAccount assessment={a} />}
    </>
  );
}

function WorkspaceList({ list, action }: { list: AssessedWorkspace[]; action: (w: AssessedWorkspace) => React.ReactNode }) {
  const { tt } = useText();
  return (
    <ul className="grid gap-2">
      {list.map((w) => (
        <li key={w.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border bg-background p-3 text-sm">
          <div className="min-w-0">
            <p className="font-medium wrap-anywhere" dir="auto">
              {w.name}
            </p>
            <p className="text-xs text-muted-foreground">
              {tt("privacy.size", "Members: {{members}} · Boards: {{boards}}", { members: w.members, boards: w.boards })}
              {w.archived && ` · ${tt("privacy.archived", "archived")}`}
            </p>
          </div>
          {action(w)}
        </li>
      ))}
    </ul>
  );
}

function DeleteAccount({ assessment: a }: { assessment: Assessment }) {
  const { t, tt } = useText();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [gone, setGone] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const blocked = a.workspaces.filter((w) => w.sole_owner && w.members > 1);
  const alone = a.workspaces.filter((w) => w.sole_owner && w.members === 1);
  const stopped = blocked.length > 0 || a.last_admin;
  const ready = !stopped && agreed && password !== "" && alone.every((w) => gone.includes(w.id));
  const title = tt("delete.title", "Delete account");

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!window.confirm(tt("delete.confirm", "Delete your account now? This can’t be undone."))) return;
    setBusy(true);
    setError(null);
    try {
      await account.remove({ password, acknowledged: agreed, delete_workspaces: alone.map((w) => w.id) });
      setGuard(null);
      navigate("/", { replace: true });
      forget(qc);
      toast.success(tt("delete.done", "Your account was deleted."));
    } catch (err) {
      setError({ message: errorMessage(t, err), field: fieldOf(err) });
      // Something may have changed since the page was opened.
      void qc.invalidateQueries({ queryKey: KEY });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title={title} action={<HelpLink to="delete-account" about={title} />} testId="delete-account" danger>
      <p className="max-w-prose text-sm text-muted-foreground">
        {tt("delete.intro", "Your account goes for good. What you wrote on shared boards stays there for the others, without your name.")}
      </p>
      {!open ? (
        <Button variant="outline" className="h-10 justify-self-start text-red-700 dark:text-red-300" onClick={() => setOpen(true)} data-testid="delete-start">
          {tt("delete.start", "Delete my account…")}
        </Button>
      ) : (
        <>
          {stopped && (
            <div className="grid gap-3 rounded-lg border border-amber-600/50 bg-amber-500/10 p-3 text-sm" role="alert" data-testid="delete-blocked">
              <p className="flex items-start gap-2 font-medium">
                <OctagonAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                {tt("delete.blocked", "Your account can’t be deleted yet")}
              </p>
              {blocked.length > 0 && (
                <>
                  <p>{tt("delete.owner", "You are the only owner of these workspaces, and other people work in them. Hand each one to somebody you choose, or remove the others first.")}</p>
                  <WorkspaceList
                    list={blocked}
                    action={(w) => (
                      <Link to={`/w/${w.id}/members`} className={buttonVariants({ variant: "outline", className: "h-9 pointer-coarse:h-11" })} data-testid="delete-transfer">
                        {tt("delete.transfer", "Members and ownership")}
                        <span className="sr-only">: {w.name}</span>
                      </Link>
                    )}
                  />
                </>
              )}
              {a.last_admin && (
                <p data-testid="delete-last-admin">
                  {tt("delete.lastAdmin", "You are the only administrator of this installation, so nobody could look after it. On the computer Kanban Craft runs on, make somebody else an administrator first:")}{" "}
                  <code className="rounded bg-background px-1 py-0.5 text-xs wrap-anywhere" dir="ltr">
                    {"powershell -ExecutionPolicy Bypass -File scripts\\admin.ps1 make-admin --email name@example.com"}
                  </code>
                </p>
              )}
            </div>
          )}
          <div className="grid gap-4 md:grid-cols-2">
            <div className="grid content-start gap-2 text-sm">
              <h3 className="font-medium">{tt("delete.goes", "What is deleted")}</h3>
              <ul className="grid list-disc gap-1 ps-5 text-muted-foreground">
                <li>{tt("delete.goesProfile", "Your name, email address, password and profile settings")}</li>
                <li>{tt("delete.goesAccess", "Every sign-in, access token and connected AI app")}</li>
                <li>{tt("delete.goesMember", "Your membership of every workspace, and your place on cards assigned to you")}</li>
                <li>{tt("delete.goesPrivate", "Your personal templates, saved filters, favourites and notifications")}</li>
                <li>{tt("delete.goesAutomations", "Automations you set up are turned off, because they work with your permissions")}</li>
              </ul>
            </div>
            <div className="grid content-start gap-2 text-sm">
              <h3 className="font-medium">{tt("delete.stays", "What stays")}</h3>
              <ul className="grid list-disc gap-1 ps-5 text-muted-foreground">
                <li>{tt("delete.staysWork", "Cards, comments, files and history on shared boards, shown as from “Former member”")}</li>
                <li>{tt("delete.staysTyped", "Personal details that you or others typed into cards, comments or files. Change those yourself before you go")}</li>
                <li>{tt("delete.staysBackups", "Copies in backups the administrator made earlier, until those are deleted")}</li>
              </ul>
            </div>
          </div>
          {!stopped && (
            <form className="grid gap-4 border-t pt-4" onSubmit={submit} noValidate>
              {alone.length > 0 && (
                <div className="grid gap-2 text-sm" data-testid="delete-workspaces">
                  <p>{tt("delete.alone", "Nobody else is in these workspaces, so they are deleted together with your account, with everything in them. Download a copy first if you want to keep something: open the workspace, then its settings.")}</p>
                  <WorkspaceList
                    list={alone}
                    action={(w) => (
                      <div className="flex flex-wrap items-center gap-3">
                        <Link to={`/w/${w.id}`} className="text-sm underline underline-offset-2">
                          {tt("delete.openWorkspace", "Open")}
                          <span className="sr-only">: {w.name}</span>
                        </Link>
                        <Tick checked={gone.includes(w.id)} onChange={(on) => setGone(on ? [...gone, w.id] : gone.filter((x) => x !== w.id))} testId="delete-workspace">
                          {tt("delete.withIt", "Delete it")}
                          <span className="sr-only">: {w.name}</span>
                        </Tick>
                      </div>
                    )}
                  />
                </div>
              )}
              <div className="max-w-md">
                <PasswordField
                  label={tt("password.current", "Current password")}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => (setPassword(e.target.value), setError(null))}
                  error={error?.field === "password" ? error.message : null}
                  data-testid="delete-password"
                />
              </div>
              <Tick checked={agreed} onChange={setAgreed} testId="delete-agree">
                {tt("delete.agree", "I understand that my account can’t be brought back, and that shared content stays without my name.")}
              </Tick>
              <Problem text={error && error.field !== "password" ? error.message : null} />
              <div className="flex flex-wrap gap-2">
                <Button type="submit" className="h-10 bg-red-700 text-white hover:bg-red-800 dark:bg-red-700 dark:hover:bg-red-800" disabled={busy || !ready} data-testid="delete-confirm">
                  <Busy on={busy} />
                  {tt("delete.now", "Delete my account for good")}
                </Button>
                <Button type="button" variant="ghost" className="h-10" disabled={busy} onClick={() => (setOpen(false), setPassword(""), setAgreed(false), setGone([]), setError(null))}>
                  {t("board.cancel")}
                </Button>
              </div>
            </form>
          )}
        </>
      )}
    </Panel>
  );
}
