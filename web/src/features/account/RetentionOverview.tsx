// What is deleted on its own on this installation: every workspace's choice, and
// what would go if it ran now. Owners and admins decide in their workspace.
import { useQuery } from "@tanstack/react-query";
import { InfinityIcon, TimerIcon } from "lucide-react";
import { HelpLink } from "@/features/help/HelpLink";
import { useText } from "@/features/v3/text";
import { backups, type RetentionOverview as Data } from "@/lib/api-backups";
import { formatDateTime } from "@/lib/i18n";
import { Link } from "@/lib/router";
import { Failed, Loading, Panel } from "./parts";

export function RetentionOverview() {
  const { tt } = useText();
  const query = useQuery({ queryKey: ["retention-overview"], queryFn: backups.retention, staleTime: 0 });
  const title = tt("retention.title", "Data retention");
  if (query.error && !query.data) return <Failed error={query.error} onRetry={() => void query.refetch()} />;
  if (!query.data) return <Loading />;
  const { workspaces, security_log_days } = query.data;
  return (
    <Panel title={title} action={<HelpLink to="data-retention" about={title} />} testId="admin-retention">
      <p className="max-w-prose text-sm text-muted-foreground">
        {tt("retention.adminIntro", "Kanban Craft keeps everything unless the owners or admins of a workspace decide otherwise, in that workspace’s settings. Here you see what they chose, and what would be deleted if it ran now. Looking deletes nothing.")}
      </p>
      {workspaces.length === 0 ? (
        <p className="flex items-center gap-2 rounded-lg border bg-muted/40 p-3 text-sm" data-testid="retention-none">
          <InfinityIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          {tt("retention.nobody", "No workspace deletes anything on its own. Everything is kept.")}
        </p>
      ) : (
        <ul className="grid gap-2">
          {workspaces.map((w) => (
            <Workspace key={w.id} w={w} />
          ))}
        </ul>
      )}
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <TimerIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        {tt("retention.log", "Entries in the security activity are kept for {{n}} days.", { n: security_log_days })}
        <Link to="/admin/activity" className="font-medium underline underline-offset-3 pointer-coarse:py-2">
          {tt("retention.logChange", "Change this")}
        </Link>
      </p>
    </Panel>
  );
}

function Workspace({ w }: { w: Data["workspaces"][number] }) {
  const { tt } = useText();
  const after = (days: number | null) => (days === null ? tt("retention.stays", "Kept") : tt("retention.afterDays", "Deleted after {{n}} days", { n: days }));
  const now = [
    w.boards > 0 && tt("backup.boards", "{{count}} boards", { one: "{{count}} board", count: w.boards }),
    w.lists > 0 && tt("retention.goLists", "{{count}} lists", { one: "{{count}} list", count: w.lists }),
    w.cards > 0 && tt("backup.cards", "{{count}} cards", { one: "{{count}} card", count: w.cards }),
    w.files > 0 && tt("backup.files", "{{count}} uploaded files", { one: "{{count}} uploaded file", count: w.files }),
    w.activities > 0 && tt("retention.entries", "{{count}} activity entries", { one: "{{count}} activity entry", count: w.activities }),
  ].filter(Boolean);
  return (
    <li className="grid gap-2 rounded-lg border p-3 text-sm" data-testid="retention-workspace">
      <p className="flex flex-wrap items-center gap-2 font-medium">
        <span className="min-w-0 wrap-anywhere">{w.name ?? tt("org.foreign", "A workspace you’re not in ({{id}})", { id: w.id.slice(-6) })}</span>
        {w.paused && <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-normal text-muted-foreground">{tt("retention.pausedArchived", "Archived, so paused")}</span>}
      </p>
      <dl className="grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
        <Item name={tt("retention.archivedItems", "Archived items")}>{after(w.archived_days)}</Item>
        <Item name={tt("retention.activityName", "Activity")}>{after(w.activity_days)}</Item>
        <Item name={tt("retention.wouldGo", "Would be deleted now")}>{now.length ? now.join(", ") : tt("retention.nothing", "Nothing")}</Item>
        <Item name={tt("retention.nextDeletion", "Next deletion")}>{w.next_run_at && !w.paused ? formatDateTime(w.next_run_at) : "–"}</Item>
        {w.last_success_at && <Item name={tt("retention.lastDeletion", "Last deletion")}>{formatDateTime(w.last_success_at)}</Item>}
      </dl>
    </li>
  );
}

const Item = ({ name, children }: { name: string; children: string }) => (
  <div className="flex flex-wrap gap-x-2">
    <dt className="text-muted-foreground">{name}:</dt>
    <dd>{children}</dd>
  </div>
);
