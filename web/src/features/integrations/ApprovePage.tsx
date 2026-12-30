// What an AI client wants to do that its person has to approve: in words the
// server wrote, not the client. Nothing happens before "Approve", and then only
// this one thing, once.
import "@/lib/i18n-extra";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleAlertIcon, CircleCheckIcon, Loader2Icon, ShieldCheckIcon } from "lucide-react";
import { errorMessage } from "@/app/errors";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useText, type TT } from "@/features/v3/text";
import { ApiError } from "@/lib/api";
import { approvals, type Approval } from "@/lib/api-approvals";
import { formatDateTime } from "@/lib/i18n";
import { Link } from "@/lib/router";

function outcome(tt: TT, a: Approval): string | null {
  if (a.status === "approved") return tt("ask.approved", "Approved. Go back to {{client}}: it can do this once, within the next minutes.", { client: a.client });
  if (a.status === "declined") return tt("ask.declined", "Declined. Nothing was changed.");
  if (a.status === "used") return tt("ask.used", "Done. You approved this, and it was carried out.");
  if (a.status === "running") return tt("ask.running", "You approved this, and it is being carried out.");
  if (a.status === "stale") return tt("ask.stale", "This has changed since you were asked, so nothing was done. {{client}} has to ask you again.", { client: a.client });
  if (a.expired) return tt("ask.expired", "This request has expired. Nothing was changed.");
  return null;
}

export default function ApprovePage({ id }: { id: string }) {
  const { t, tt } = useText();
  const qc = useQueryClient();
  const key = ["approval", id];
  const query = useQuery({ queryKey: key, queryFn: () => approvals.get(id), staleTime: 0, gcTime: 0, retry: false });
  const [busy, setBusy] = useState<"yes" | "no" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const data = query.data;

  useEffect(() => {
    document.title = `${tt("ask.pageTitle", "Approve a change")} · Kanban Craft`;
  }, [tt]);

  async function answer(yes: boolean) {
    setBusy(yes ? "yes" : "no");
    setError(null);
    try {
      qc.setQueryData(key, await approvals.answer(id, yes));
    } catch (err) {
      const code = err instanceof ApiError ? err.code : "";
      setError(code === "client_disconnected" ? tt("ask.gone", "This client is no longer connected, so there is nothing to approve.") : errorMessage(t, err));
      await query.refetch();
    } finally {
      setBusy(null);
      void qc.invalidateQueries({ queryKey: ["approvals"] });
    }
  }

  if (query.isPending) {
    return (
      <div className="mx-auto w-full max-w-lg p-4 sm:p-6" aria-hidden="true">
        <Skeleton className="h-72" />
      </div>
    );
  }
  if (!data) {
    return (
      <div className="mx-auto grid w-full max-w-lg gap-3 p-4 sm:p-6" data-testid="approve-bad">
        <h1 className="text-xl font-semibold tracking-tight">{tt("ask.badTitle", "There is nothing to approve here")}</h1>
        <p role="alert" className="text-sm">
          {query.error instanceof ApiError && query.error.status === 404 ? tt("ask.bad", "This request doesn’t exist any more, or belongs to another account.") : errorMessage(t, query.error)}
        </p>
        <Link to="/integrations" className="w-fit text-sm underline underline-offset-4">
          {tt("auth.toIntegrations", "Go to Developer integrations")}
        </Link>
      </div>
    );
  }
  const done = outcome(tt, data);
  return (
    <div className="mx-auto grid w-full max-w-lg grid-cols-1 gap-4 p-4 sm:p-6" data-testid="approve" data-status={data.status}>
      <header className="grid gap-1.5">
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <ShieldCheckIcon className="size-4 shrink-0" aria-hidden="true" />
          <span className="wrap-anywhere">{tt("ask.wants", "{{client}} asks for your approval", { client: data.client })}</span>
        </p>
        <h1 className="text-xl font-semibold tracking-tight wrap-anywhere">{data.summary.title}</h1>
        <p className="text-sm text-muted-foreground wrap-anywhere">{data.summary.where}</p>
      </header>
      {data.summary.effects.length > 0 && (
        <ul className="grid gap-1.5 rounded-lg border bg-card p-3 text-sm" data-testid="approve-effects">
          {data.summary.effects.map((e, i) => (
            <li key={i} className="wrap-anywhere" dir="auto">
              {e}
            </li>
          ))}
        </ul>
      )}
      <div role="status" className="grid gap-3">
        {done && (
          <p className="flex items-start gap-2 text-sm font-medium" data-testid="approve-result">
            {data.status === "approved" || data.status === "used" ? <CircleCheckIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> : <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />}
            <span className="min-w-0 wrap-anywhere">{done}</span>
          </p>
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {!done && (
        <>
          <p className="text-sm text-muted-foreground">{tt("ask.only", "Approve only if you asked for this. It counts once, for exactly this, until {{time}}.", { time: formatDateTime(data.expires_at) })}</p>
          <div className="flex flex-wrap gap-2">
            <Button className="pointer-coarse:h-11" disabled={!!busy} onClick={() => void answer(true)} data-testid="approve-yes">
              {busy === "yes" && <Loader2Icon className="animate-spin" aria-hidden="true" />}
              {tt("ask.approve", "Approve")}
            </Button>
            <Button variant="outline" className="pointer-coarse:h-11" disabled={!!busy} onClick={() => void answer(false)} data-testid="approve-no">
              {tt("ask.decline", "Decline")}
            </Button>
          </div>
        </>
      )}
      <a href={data.summary.url.replace(/^[^#]*/, "")} className="w-fit text-sm underline underline-offset-4" data-testid="approve-open">
        {tt("ask.look", "Look at it first")}
      </a>
    </div>
  );
}
