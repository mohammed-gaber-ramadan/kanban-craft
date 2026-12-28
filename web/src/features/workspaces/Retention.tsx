// Deleting old archived items and activity on its own (FR-PRV-03, ADR-0035):
// off until an owner or admin turns it on, having seen what would go.
import "@/lib/i18n-extra";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { CircleCheckIcon, TriangleAlertIcon } from "lucide-react";
import { errorMessage } from "@/app/errors";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Busy, Facts, Failed, Problem, Tick } from "@/features/account/parts";
import { HelpLink } from "@/features/help/HelpLink";
import { useText } from "@/features/v3/text";
import { retention as api, type Retention as Data, type RetentionChoice, type RetentionPolicy } from "@/lib/api-account";
import { formatDateTime } from "@/lib/i18n";

export default function Retention({ workspaceId }: { workspaceId: string }) {
  const { tt } = useText();
  const id = useId();
  const query = useQuery({ queryKey: ["retention", workspaceId], queryFn: () => api.show(workspaceId), staleTime: 0 });
  const title = tt("retention.title", "Data retention");
  return (
    <section className="grid min-w-0 grid-cols-1 gap-3" aria-labelledby={id} data-testid="retention">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={id} className="text-sm font-semibold">
          {title}
        </h3>
        <HelpLink to="data-retention" about={title} />
      </div>
      <p className="text-xs text-muted-foreground">
        {tt("retention.intro", "Kanban Craft keeps everything until somebody deletes it. Here you can have old things deleted on their own, for example when your organisation must not keep them longer.")}
      </p>
      {query.isPending && <Skeleton className="h-24" />}
      {query.error && <Failed error={query.error} onRetry={() => void query.refetch()} />}
      {query.data && <Form key={`${query.data.policy.archived_days}/${query.data.policy.activity_days}`} workspaceId={workspaceId} data={query.data} />}
    </section>
  );
}

interface RuleProps {
  title: string;
  hint: string;
  on: boolean;
  onSwitch: (on: boolean) => void;
  days: string;
  onDays: (days: string) => void;
  range: [number, number];
  valid: boolean;
  name: string;
  children?: ReactNode;
}

function Rule({ title, hint, on, onSwitch, days, onDays, range, valid, name }: RuleProps) {
  const { tt } = useText();
  const id = useId();
  const [min, max] = range;
  return (
    <div className="grid gap-2 rounded-lg border p-3">
      <Tick checked={on} onChange={onSwitch} testId={`retention-${name}`}>
        <span className="font-medium">{title}</span>
        <span className="block text-xs text-muted-foreground">{hint}</span>
      </Tick>
      {on && (
        <div className="grid gap-1 ps-6">
          <label htmlFor={id} className="flex flex-wrap items-center gap-2 text-sm">
            {tt("retention.after", "Delete after this many days:")}
            <Input
              id={id}
              type="number"
              inputMode="numeric"
              min={min}
              max={max}
              className="h-9 w-24 pointer-coarse:h-11"
              value={days}
              onChange={(e) => onDays(e.target.value)}
              aria-invalid={!valid || undefined}
              aria-describedby={`${id}-range`}
              data-testid={`retention-${name}-days`}
            />
          </label>
          <p id={`${id}-range`} className={valid ? "text-xs text-muted-foreground" : "text-xs text-destructive"} role={valid ? undefined : "alert"}>
            {tt("admin.range", "From {{min}} to {{max}} days", { min, max })}
          </p>
        </div>
      )}
    </div>
  );
}

function Form({ workspaceId, data }: { workspaceId: string; data: Data }) {
  const { t, tt, i18n } = useText();
  const qc = useQueryClient();
  const { policy, limits } = data;
  const [archived, setArchived] = useState({ on: policy.archived_days !== null, days: String(policy.archived_days ?? 365) });
  const [activity, setActivity] = useState({ on: policy.activity_days !== null, days: String(policy.activity_days ?? 365) });
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const within = (v: { on: boolean; days: string }, [min, max]: [number, number]) => !v.on || (/^\d+$/.test(v.days) && Number(v.days) >= min && Number(v.days) <= max);
  const ok = { archived: within(archived, limits.archived_days), activity: within(activity, limits.activity_days) };
  const valid = ok.archived && ok.activity;
  const choice: RetentionChoice = { archived_days: archived.on ? Number(archived.days) : null, activity_days: activity.on ? Number(activity.days) : null };
  const dirty = choice.archived_days !== policy.archived_days || choice.activity_days !== policy.activity_days;
  const deletes = archived.on || activity.on;
  const count = (n: number) => n.toLocaleString(i18n.language === "en-XA" ? "en" : i18n.language);

  // Counted a moment after typing stops.
  const wanted = valid && deletes ? `${choice.archived_days}/${choice.activity_days}` : "";
  const [asked, setAsked] = useState(wanted);
  useEffect(() => {
    const timer = setTimeout(() => setAsked(wanted), 400);
    return () => clearTimeout(timer);
  }, [wanted]);
  const preview = useQuery({
    queryKey: ["retention", workspaceId, "preview", asked],
    queryFn: () => {
      const [a, b] = asked.split("/").map((x) => (x === "null" ? null : Number(x)));
      return api.preview(workspaceId, { archived_days: a!, activity_days: b! });
    },
    enabled: asked !== "",
    staleTime: 0,
  });
  const current = asked === wanted ? preview.data : undefined;
  const change = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setAgreed(false);
    setError(null);
  };

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const saved = await api.save(workspaceId, choice, deletes && agreed);
      qc.setQueryData<Data>(["retention", workspaceId], (old) => old && { ...old, policy: saved });
      void qc.invalidateQueries({ queryKey: ["retention", workspaceId] });
      toast.success(deletes ? tt("retention.savedOn", "Saved. The first deletion runs in 24 hours at the earliest.") : tt("retention.savedOff", "Saved. Nothing is deleted on its own."));
    } catch (err) {
      setError(errorMessage(t, err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="grid gap-3" onSubmit={save} noValidate>
      <Rule
        name="archived"
        title={tt("retention.archived", "Delete archived items")}
        hint={tt("retention.archivedHint", "Boards, lists and cards that were archived this long ago, with everything in them: comments, checklists and files.")}
        on={archived.on}
        onSwitch={change((on: boolean) => setArchived({ ...archived, on }))}
        days={archived.days}
        onDays={change((days: string) => setArchived({ ...archived, days }))}
        range={limits.archived_days}
        valid={ok.archived}
      />
      <Rule
        name="activity"
        title={tt("retention.activity", "Delete old activity")}
        hint={tt("retention.activityHint", "Entries in the activity history that are this old. Cards and comments stay. Dashboards that look back further then have less to show.")}
        on={activity.on}
        onSwitch={change((on: boolean) => setActivity({ ...activity, on }))}
        days={activity.days}
        onDays={change((days: string) => setActivity({ ...activity, days }))}
        range={limits.activity_days}
        valid={ok.activity}
      />
      {deletes && valid && (
        <div className="grid gap-2 rounded-lg border border-amber-600/50 bg-amber-500/10 p-3 text-sm" data-testid="retention-preview">
          <p className="flex items-start gap-2 font-medium">
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {tt("retention.warning", "What is deleted this way can’t be restored from the archive")}
          </p>
          <div aria-live="polite" aria-busy={!current}>
            {preview.error ? (
              <Failed error={preview.error} onRetry={() => void preview.refetch()} />
            ) : !current ? (
              <Skeleton className="h-16" />
            ) : (
              <>
                <p className="mb-2">{tt("retention.now", "If it ran now, this would be deleted:")}</p>
                <Facts
                  items={[
                    ...(archived.on
                      ? [
                          { name: tt("retention.boards", "Boards"), value: count(current.boards) },
                          { name: tt("retention.lists", "Lists"), value: count(current.lists) },
                          { name: tt("retention.cards", "Cards"), value: count(current.cards), testId: "preview-cards" },
                          { name: tt("retention.files", "Files"), value: count(current.files) },
                        ]
                      : []),
                    ...(activity.on ? [{ name: tt("retention.activities", "Activity entries"), value: count(current.activities), testId: "preview-activities" }] : []),
                  ]}
                />
                {current.active_cards > 0 && (
                  <p className="mt-2">
                    {tt("retention.active", "Cards that were never archived themselves, but sit in an archived list or board: {{n}}. They go too.", { n: count(current.active_cards) })}
                  </p>
                )}
              </>
            )}
          </div>
          {dirty && (
            <Tick checked={agreed} onChange={setAgreed} testId="retention-agree">
              {tt("retention.agree", "I understand that this is deleted for good, now and in the future, and only a backup could bring it back.")}
            </Tick>
          )}
        </div>
      )}
      <Problem text={error} />
      {dirty && (
        <Button type="submit" className="h-10 justify-self-start" disabled={busy || !valid || (deletes && (!agreed || !current))} data-testid="retention-save">
          <Busy on={busy} />
          {deletes ? tt("retention.save", "Turn on these rules") : tt("retention.saveOff", "Turn off automatic deletion")}
        </Button>
      )}
      <Status policy={policy} data={data} count={count} />
    </form>
  );
}

function Status({ policy, data, count }: { policy: RetentionPolicy; data: Data; count: (n: number) => string }) {
  const { tt } = useText();
  const on = policy.archived_days !== null || policy.activity_days !== null;
  const last = data.runs[0];
  if (!on && !last) return <p className="text-xs text-muted-foreground">{tt("retention.off", "Automatic deletion is off. Nothing is deleted on its own.")}</p>;
  return (
    <div className="grid gap-1 text-xs text-muted-foreground" data-testid="retention-status">
      <p className="flex items-center gap-1.5">
        {on && !data.paused && <CircleCheckIcon className="size-3.5 shrink-0" aria-hidden="true" />}
        {!on
          ? tt("retention.off", "Automatic deletion is off. Nothing is deleted on its own.")
          : data.paused
            ? tt("retention.paused", "Paused while this workspace is archived. Nothing is deleted.")
            : tt("retention.next", "On. Next time: {{time}}", { time: policy.next_run_at ? formatDateTime(policy.next_run_at) : "—" })}
      </p>
      {policy.updated_at && (
        <p dir="auto">
          {tt("retention.changed", "Last changed by {{name}}, {{time}}", { name: policy.updated_by_name ?? "—", time: formatDateTime(policy.updated_at) })}
        </p>
      )}
      <p>{policy.last_success_at ? tt("retention.last", "Last finished: {{time}}", { time: formatDateTime(policy.last_success_at) }) : tt("retention.neverRan", "It has not run yet.")}</p>
      {last && last.status !== "failed" && (
        <p>
          {tt("retention.lastDeleted", "Deleted last time: boards {{boards}}, lists {{lists}}, cards {{cards}}, files {{files}}, activity entries {{activities}}", {
            boards: count(last.boards),
            lists: count(last.lists),
            cards: count(last.cards),
            files: count(last.files),
            activities: count(last.activities),
          })}
        </p>
      )}
      {last?.status === "failed" && <p className="text-destructive">{tt("retention.failed", "The last run stopped with an error ({{time}}). It tries again on its own.", { time: formatDateTime(last.started_at) })}</p>}
    </div>
  );
}
