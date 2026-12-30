// "Instance administration": what the administrator of an installation can see
// and decide. Making reset links happens on the server's own computer, never
// over the network, so here it is only explained.
import { useId, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { ArchiveIcon, HistoryIcon, KeyRoundIcon, SparklesIcon } from "lucide-react";
import { useReason } from "@/features/ai/parts";
import { OrganizationClaude, UseClaudeDesktop } from "@/features/ai/Providers";
import { errorMessage } from "@/app/errors";
import { useMe } from "@/app/queries";
import { FormField } from "@/components/FormField";
import { Button } from "@/components/ui/button";
import { HelpLink } from "@/features/help/HelpLink";
import { useText } from "@/features/v3/text";
import { installation, type Installation } from "@/lib/api-account";
import { ai } from "@/lib/api-ai";
import { Backups } from "./Backups";
import { RetentionOverview } from "./RetentionOverview";
import { Busy, Facts, Failed, Loading, Panel, Problem, SettingsPages, Tick } from "./parts";
import { SecurityLog } from "./SecurityLog";

const KEY = ["installation"];

export default function InstallationPage() {
  const { tt } = useText();
  const me = useMe().data;
  const title = tt("admin.title", "Instance administration");
  if (!me?.is_instance_admin)
    return (
      <div className="mx-auto grid w-full max-w-xl gap-2 p-6 text-center" data-testid="admin-only">
        <h1 className="text-xl font-semibold">{title}</h1>
        <p className="text-sm text-muted-foreground">{tt("admin.only", "Only administrators of this installation can open this page.")}</p>
      </div>
    );
  return (
    <SettingsPages
      base="/admin"
      title={title}
      intro={tt("admin.intro", "For everyone on this installation of Kanban Craft. Only its administrators see these pages.")}
      sections={[
        {
          id: "activity",
          title: tt("account.activity", "Security activity"),
          icon: <HistoryIcon aria-hidden="true" />,
          page: () => (
            <>
              <SecurityLog
                name="all"
                load={installation.events}
                intro={tt("log.everyone", "Signing in, passwords, access and integrations of every account, newest first. Names of workspaces you are not a member of are left out.")}
              />
              <KeepLog />
            </>
          ),
        },
        { id: "recovery", title: tt("admin.recovery", "Password recovery"), icon: <KeyRoundIcon aria-hidden="true" />, page: () => <Recovery /> },
        {
          id: "ai",
          title: tt("admin.providers", "AI providers"),
          icon: <SparklesIcon aria-hidden="true" />,
          page: () => (
            <>
              <OrganizationClaude />
              <UseClaudeDesktop />
              <PersonalAi />
            </>
          ),
        },
        { id: "data", title: tt("admin.data", "Backups and retention"), icon: <ArchiveIcon aria-hidden="true" />, page: () => (
            <>
              <Backups />
              <RetentionOverview />
            </>
          ) },
      ]}
    />
  );
}

const useInstallation = () => useQuery({ queryKey: KEY, queryFn: installation.show });

function KeepLog() {
  const query = useInstallation();
  if (query.isPending) return <Loading />;
  if (query.error) return <Failed error={query.error} onRetry={() => void query.refetch()} />;
  return <KeepLogForm data={query.data} />;
}

function KeepLogForm({ data }: { data: Installation }) {
  const { t, tt } = useText();
  const qc = useQueryClient();
  const [days, setDays] = useState(String(data.security_log_days));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [min, max] = data.security_log_range;
  const n = Number(days);
  const valid = Number.isInteger(n) && n >= min && n <= max;

  async function save(e: FormEvent) {
    e.preventDefault();
    if (n < data.security_log_days && !window.confirm(tt("admin.shorter", "Entries older than {{n}} days are deleted for good within an hour. Continue?", { n }))) return;
    setBusy(true);
    setError(undefined);
    try {
      qc.setQueryData(KEY, await installation.save(n));
      void qc.invalidateQueries({ queryKey: ["security-events"] });
      toast.success(tt("admin.saved", "Saved."));
    } catch (err) {
      setError(errorMessage(t, err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Panel title={tt("admin.keepLog", "How long the security log is kept")} testId="keep-log">
      <form className="flex flex-wrap items-end gap-3" onSubmit={save} noValidate>
        <div className="w-56">
          <FormField
            label={tt("admin.keepDays", "Days to keep entries")}
            type="number"
            inputMode="numeric"
            min={min}
            max={max}
            value={days}
            onChange={(e) => (setDays(e.target.value), setError(undefined))}
            hint={tt("admin.range", "From {{min}} to {{max}} days", { min, max })}
            error={error ?? (days !== "" && !valid ? tt("admin.range", "From {{min}} to {{max}} days", { min, max }) : undefined)}
            data-testid="log-days"
          />
        </div>
        <Button type="submit" className="mb-5.5 h-10" disabled={busy || !valid || n === data.security_log_days} data-testid="save-log-days">
          <Busy on={busy} />
          {tt("admin.save", "Save")}
        </Button>
      </form>
    </Panel>
  );
}

function Command({ children }: { children: string }) {
  const id = useId();
  return (
    <pre id={id} tabIndex={0} dir="ltr" className="overflow-x-auto rounded-lg border bg-muted/50 p-3 font-mono text-xs whitespace-pre-wrap outline-none wrap-anywhere focus-visible:ring-2 focus-visible:ring-ring">
      {children}
    </pre>
  );
}

function Recovery() {
  const { tt } = useText();
  const query = useInstallation();
  if (query.isPending) return <Loading />;
  if (query.error) return <Failed error={query.error} onRetry={() => void query.refetch()} />;
  const { method, from, site } = query.data.recovery;
  const title = tt("admin.recovery", "Password recovery");
  return (
    <Panel title={title} action={<HelpLink to="reset-links" about={title} />} testId="admin-recovery">
      <Facts
        items={[
          {
            name: tt("admin.method", "How people get a link"),
            value: method === "email" ? tt("admin.byEmail", "By email, on their own") : tt("admin.byAdmin", "From you: no email server is set up"),
            testId: "recovery-method",
          },
          ...(from ? [{ name: tt("admin.sender", "Sent from"), value: <span dir="ltr">{from}</span> }] : []),
          { name: tt("admin.site", "Links lead to"), value: <span dir="ltr">{site}</span> },
        ]}
      />
      {method === "administrator" && (
        <p className="max-w-prose text-sm text-muted-foreground">
          {tt("admin.waiting", "Whoever uses “Forgot password?” shows up in the security activity. Make sure it is really them, for example by calling, before you give them a link.")}
        </p>
      )}
      <div className="grid gap-2 text-sm">
        <h3 className="font-medium">{tt("admin.makeLink", "Make a reset link yourself")}</h3>
        <p className="max-w-prose text-muted-foreground">
          {tt("admin.makeLinkHow", "On the computer Kanban Craft runs on, open PowerShell in its folder and run this with the person’s email address. The link works once, for 30 minutes, and is shown only there.")}
        </p>
        <Command>{"powershell -ExecutionPolicy Bypass -File scripts\\admin.ps1 reset-link --email name@example.com"}</Command>
      </div>
    </Panel>
  );
}

/** Whether, never who: administrators don't see or use anybody's connection. */
function PersonalAi() {
  const { t, tt } = useText();
  const qc = useQueryClient();
  const query = useInstallation();
  const reason = useReason();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  if (query.isPending) return <Loading />;
  if (query.error) return <Failed error={query.error} onRetry={() => void query.refetch()} />;
  const { allowed, impossible } = query.data.personal_ai;
  const title = tt("admin.personalAi", "ChatGPT plans of your people");

  async function save(on: boolean) {
    setBusy(true);
    setError(undefined);
    try {
      await ai.allow(on);
      toast.success(tt("admin.saved", "Saved."));
    } catch (err) {
      setError(errorMessage(t, err));
    } finally {
      await qc.invalidateQueries({ queryKey: KEY });
      setBusy(false);
    }
  }
  return (
    <Panel title={title} action={<HelpLink to="crafty" about={title} />} testId="admin-ai">
      <p className="max-w-prose text-sm text-muted-foreground">
        {tt("admin.personalAiHow", "People can connect their own ChatGPT plan and ask Crafty about boards they can open. What they ask about goes to OpenAI. You can switch this off for everyone, but you can’t see, test or use anybody’s connection.")}
      </p>
      {impossible && (
        <p className="rounded-lg border bg-muted/40 p-3 text-sm" data-testid="admin-ai-impossible">
          {reason(impossible)}
        </p>
      )}
      <Tick checked={allowed} disabled={busy} onChange={(on) => void save(on)} testId="admin-ai-allowed">
        {tt("admin.personalAiAllow", "Let people use their own ChatGPT plan here")}
      </Tick>
      <Problem text={error} />
    </Panel>
  );
}
