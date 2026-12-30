// The security log: one's own, or the whole installation's for administrators.
// The database decides which entries each may see (ADR-0034).
import { useState, type ReactNode } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { CircleCheckIcon, TriangleAlertIcon } from "lucide-react";
import { DateField } from "@/components/DateField";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { HelpLink } from "@/features/help/HelpLink";
import { useText, type TT } from "@/features/v3/text";
import type { EventGroup, EventPage, EventQuery, SecurityEvent } from "@/lib/api-account";
import { addDays } from "@/lib/calendar";
import { fromLocalParts } from "@/lib/dates";
import { formatDateTime } from "@/lib/i18n";
import { Busy, Failed, Loading, Panel } from "./parts";

const roleName = (tt: TT, role: unknown) =>
  ({
    owner: tt("log.roleOwner", "owner"),
    admin: tt("log.roleAdmin", "admin"),
    member: tt("log.roleMember", "member"),
    viewer: tt("log.roleViewer", "viewer"),
    guest: tt("log.roleGuest", "guest"),
  })[String(role)] ?? String(role);

/** What happened, in a sentence, and details worth knowing. */
export function describeEvent(tt: TT, e: SecurityEvent): { what: string; more: string[] } {
  const d = e.data;
  const ok = e.outcome === "success";
  const name = String(d.name ?? "");
  const more: string[] = [];
  const count = (n: unknown, text: (n: number) => string) => typeof n === "number" && n > 0 && more.push(text(n));
  const consequences = () => {
    count(d.sessions, (n) => tt("log.devices", "Devices signed out: {{n}}", { n }));
    count(d.integrations, (n) => tt("log.integrations", "Integrations revoked: {{n}}", { n }));
  };
  const days = (n: unknown) => (typeof n === "number" ? tt("log.days", "{{n}} days", { n }) : tt("log.never", "never"));
  let what: string;
  switch (e.kind) {
    case "sign_in":
      what = ok
        ? tt("log.signIn", "Signed in")
        : d.unknown
          ? tt("log.signInUnknown", "Someone tried to sign in with an email address that has no account")
          : tt("log.signInFailed", "Someone tried to sign in with a wrong password");
      break;
    case "account_created":
      what = d.admin ? tt("log.createdAdmin", "Account created, as administrator") : tt("log.created", "Account created");
      break;
    case "password_changed":
      what = ok ? tt("log.passwordChanged", "Password changed") : tt("log.passwordFailed", "A password change was refused: the current password was wrong");
      consequences();
      break;
    case "password_reset_requested":
      what = !ok
        ? tt("log.resetNotSent", "A reset link was asked for, but the email could not be sent")
        : d.method === "email"
          ? tt("log.resetEmail", "A reset link was asked for and sent by email")
          : tt("log.resetWaiting", "A reset link was asked for. An administrator has to make one");
      break;
    case "password_reset_link":
      what = tt("log.resetLink", "The administrator made a reset link");
      break;
    case "password_reset_completed":
      what = tt("log.resetDone", "New password set with a reset link");
      consequences();
      break;
    case "session_ended":
      what = tt("log.sessionEnded", "A device was signed out");
      if (d.ended) more.push(tt("log.sessionWhich", "Signed out: {{device}}", { device: d.ended }));
      break;
    case "sessions_ended":
      what = tt("log.othersEnded", "All other devices were signed out");
      count(d.count, (n) => tt("log.devices", "Devices signed out: {{n}}", { n }));
      break;
    case "signed_out_everywhere":
      what = tt("log.everywhere", "Signed out everywhere");
      count(d.count, (n) => tt("log.devices", "Devices signed out: {{n}}", { n }));
      break;
    case "account_deleted":
      what = tt("log.deleted", "Account deleted");
      break;
    case "admin_granted":
      what = tt("log.adminGranted", "Became an administrator of this installation");
      break;
    case "registration_changed":
      what = d.open ? tt("log.regOpen", "Anyone who can open this installation may create an account now") : tt("log.regClosed", "Only invited people can create an account now");
      break;
    case "role_changed":
      what = tt("log.role", "Workspace role changed from {{from}} to {{to}}", { from: roleName(tt, d.from), to: roleName(tt, d.to) });
      break;
    case "member_removed":
      what = d.left ? tt("log.left", "Left a workspace") : tt("log.removed", "Removed from a workspace");
      break;
    case "ownership_transferred":
      what = tt("log.ownership", "Became the owner of a workspace");
      break;
    case "retention_changed":
      what = tt("log.retention", "Data retention of a workspace changed");
      more.push(tt("log.retentionArchived", "Delete archived items after: {{days}}", { days: days(d.archived_days) }));
      more.push(tt("log.retentionActivity", "Delete activity after: {{days}}", { days: days(d.activity_days) }));
      break;
    case "token_created":
      what = tt("log.tokenCreated", "Access token created: {{name}}", { name });
      break;
    case "token_revoked":
      what = tt("log.tokenRevoked", "Access token revoked: {{name}}", { name });
      break;
    case "app_connected":
      what = tt("log.appConnected", "App connected: {{name}}", { name });
      break;
    case "app_disconnected":
      what = tt("log.appDisconnected", "App disconnected: {{name}}", { name });
      break;
    case "integrations_revoked":
      what = tt("log.integrationsRevoked", "All access tokens and connected apps were revoked");
      count(d.count, (n) => tt("log.integrations", "Integrations revoked: {{n}}", { n }));
      break;
    case "security_log_changed":
      what = tt("log.keptChanged", "The security log is now kept for {{days}}", { days: days(d.to) });
      break;
    case "ai_key_set":
      what = d.replaced ? tt("log.aiKeyReplaced", "The key of Organization Claude was replaced") : tt("log.aiKeySet", "A key for Organization Claude was added");
      break;
    case "ai_key_removed":
      what = tt("log.aiKeyRemoved", "The key of Organization Claude was removed");
      break;
    case "ai_provider_changed":
      what = d.on ? tt("log.aiOn", "Organization Claude was set up: {{model}}", { model: String(d.model) }) : tt("log.aiOff", "Organization Claude was switched off");
      if (d.on) count(d.workspaces, (n) => tt("log.aiWorkspaces", "Workspaces that may use it: {{n}}", { n }));
      break;
    case "ai_provider_tested":
      what = ok ? tt("log.aiTested", "Organization Claude was tested") : tt("log.aiTestFailed", "A test of Organization Claude failed");
      break;
    case "backup_made":
      what = ok ? tt("log.backupMade", "A backup was made") : tt("log.backupFailed", "A backup failed");
      break;
    case "backup_downloaded":
      what = tt("log.backupDownloaded", "A backup was downloaded");
      break;
    case "backup_deleted":
      what = tt("log.backupDeleted", "A backup was deleted");
      break;
    case "backup_schedule_changed":
      what = tt("log.backupPlan", "The automatic backups were changed");
      break;
    case "backup_restored":
      what = tt("log.restored", "This installation was restored from a backup");
      consequences();
      break;
    default:
      what = e.kind.replaceAll("_", " ");
  }
  return { what, more };
}

interface Props {
  name: "me" | "all";
  load: (q: EventQuery) => Promise<EventPage>;
  intro: string;
  extra?: ReactNode;
}

const nothing = { group: "", from: null as string | null, to: null as string | null };

export function SecurityLog({ name, load, intro, extra }: Props) {
  const { t, tt } = useText();
  const [filter, setFilter] = useState(nothing);
  const filtered = !!(filter.group || filter.from || filter.to);
  const query = useInfiniteQuery({
    queryKey: ["security-events", name, filter],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      load({
        group: filter.group as EventGroup | "",
        from: filter.from && fromLocalParts(filter.from, "00:00"),
        // The chosen day belongs to it, so up to the start of the next one.
        to: filter.to && fromLocalParts(addDays(filter.to, 1), "00:00"),
        before: pageParam,
      }),
    getNextPageParam: (last) => last.next,
    staleTime: 0,
  });
  const events = query.data?.pages.flatMap((p) => p.events) ?? [];
  const kept = query.data?.pages[0]?.kept_days;
  const title = tt("account.activity", "Security activity");
  const groups = [
    { value: "all", label: tt("log.all", "Everything") },
    { value: "sign_in", label: tt("log.groupSignIn", "Signing in") },
    { value: "password", label: tt("log.groupPassword", "Password") },
    { value: "sessions", label: tt("log.groupSessions", "Devices") },
    { value: "account", label: tt("log.groupAccount", "Accounts") },
    { value: "workspaces", label: tt("log.groupWorkspaces", "Workspace access") },
    { value: "integrations", label: tt("log.groupIntegrations", "Integrations") },
    { value: "installation", label: tt("log.groupInstallation", "Installation") },
  ];

  return (
    <Panel title={title} action={<HelpLink to="security-activity" about={title} />} testId="security-log">
      <p className="max-w-prose text-sm text-muted-foreground">
        {intro} {kept !== undefined && tt("log.kept", "Entries are deleted after {{n}} days.", { n: kept })}
      </p>
      {extra}
      <div className="flex flex-wrap items-end gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor={`log-${name}-group`}>{tt("log.show", "Show")}</Label>
          <SelectField
            id={`log-${name}-group`}
            className="h-9 w-44 pointer-coarse:h-11"
            value={filter.group || "all"}
            options={groups}
            onValueChange={(v) => setFilter({ ...filter, group: v === "all" ? "" : v })}
            data-testid="log-group"
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`log-${name}-from`}>{tt("log.from", "From")}</Label>
          <DateField id={`log-${name}-from`} label={tt("log.from", "From")} className="h-9" value={filter.from} placeholder={tt("log.anyDay", "Any day")} onSave={(from) => setFilter({ ...filter, from })} data-testid="log-from" />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`log-${name}-to`}>{tt("log.to", "Until")}</Label>
          <DateField id={`log-${name}-to`} label={tt("log.to", "Until")} className="h-9" value={filter.to} placeholder={tt("log.anyDay", "Any day")} onSave={(to) => setFilter({ ...filter, to })} data-testid="log-to" />
        </div>
        {filtered && (
          <Button variant="ghost" className="h-9 pointer-coarse:h-11" onClick={() => setFilter(nothing)} data-testid="log-clear">
            {tt("log.clear", "Clear filters")}
          </Button>
        )}
      </div>
      {query.isPending && <Loading />}
      {query.error && <Failed error={query.error} onRetry={() => void query.refetch()} />}
      {query.data && events.length === 0 && (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground" role="status">
          {filtered ? tt("log.noMatch", "Nothing matches these filters.") : tt("log.empty", "Nothing has been recorded yet.")}
        </p>
      )}
      {events.length > 0 && (
        <ol className="grid divide-y rounded-lg border" data-testid="log-entries">
          {events.map((e) => (
            <Entry key={e.id} event={e} everyone={name === "all"} />
          ))}
        </ol>
      )}
      {query.hasNextPage && (
        <Button variant="outline" className="h-10 justify-self-center" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()} data-testid="log-more">
          <Busy on={query.isFetchingNextPage} />
          {tt("log.more", "Show older entries")}
        </Button>
      )}
      <span className="sr-only" role="status">
        {query.isFetching ? t("app.loading") : ""}
      </span>
    </Panel>
  );
}

function Entry({ event: e, everyone }: { event: SecurityEvent; everyone: boolean }) {
  const { tt } = useText();
  const { what, more } = describeEvent(tt, e);
  const ok = e.outcome === "success";
  const person = e.user_name ?? (e.user_id ? tt("log.gone", "An account that no longer exists") : null);
  const facts = [
    everyone && person && tt("log.person", "Account: {{name}}", { name: e.user_email ? `${person} (${e.user_email})` : person }),
    e.actor_id !== e.user_id && e.actor_name && tt("log.by", "By: {{name}}", { name: e.actor_name }),
    !everyone && e.user_id !== e.actor_id && e.kind !== "sign_in" && person && tt("log.person", "Account: {{name}}", { name: person }),
    e.workspace_name && tt("log.workspace", "Workspace: {{name}}", { name: e.workspace_name }),
    ...more,
    e.device && tt("log.device", "Device: {{device}}", { device: e.device }),
  ].filter((x): x is string => !!x);
  const Icon = ok ? CircleCheckIcon : TriangleAlertIcon;
  return (
    <li className="flex min-w-0 items-start gap-3 p-3 text-sm" data-testid="log-entry" data-kind={e.kind} data-outcome={e.outcome}>
      <Icon className={ok ? "mt-0.5 size-4 shrink-0 text-emerald-700 dark:text-emerald-400" : "mt-0.5 size-4 shrink-0 text-red-700 dark:text-red-400"} aria-hidden="true" />
      <div className="grid min-w-0 flex-1 gap-0.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <p className="min-w-0 font-medium wrap-anywhere">
            {what}
            {!ok && <span className="ms-2 rounded bg-red-700/10 px-1.5 py-0.5 text-xs font-medium text-red-700 dark:bg-red-400/15 dark:text-red-300">{tt("log.failed", "Failed")}</span>}
          </p>
          <time dateTime={e.at} className="shrink-0 text-xs text-muted-foreground">
            {formatDateTime(e.at)}
          </time>
        </div>
        {facts.map((f) => (
          <p key={f} className="text-xs text-muted-foreground wrap-anywhere" dir="auto">
            {f}
          </p>
        ))}
      </div>
    </li>
  );
}
