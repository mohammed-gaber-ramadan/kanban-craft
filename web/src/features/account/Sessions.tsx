// Where the person is signed in, and signing out from here. A device that is
// signed out loses access at once, also in pages it has open.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { LogOutIcon, MonitorIcon, RefreshCwIcon, SmartphoneIcon } from "lucide-react";
import { errorMessage } from "@/app/errors";
import { forget } from "@/app/queries";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HelpLink } from "@/features/help/HelpLink";
import { useText, type TT } from "@/features/v3/text";
import { account, type SignedInDevice } from "@/lib/api-account";
import { formatDateTime } from "@/lib/i18n";
import { Link } from "@/lib/router";
import { Busy, Failed, Loading, Panel } from "./parts";

const KEY = ["sessions"];

function deviceName(tt: TT, s: SignedInDevice) {
  if (s.browser && s.system) return tt("sessions.device", "{{browser}} on {{system}}", { browser: s.browser, system: s.system });
  return s.browser ?? s.system ?? tt("sessions.unknown", "Unknown browser");
}

export function Sessions() {
  const { t, tt } = useText();
  const qc = useQueryClient();
  const query = useQuery({ queryKey: KEY, queryFn: account.sessions, refetchOnWindowFocus: true });
  const [busy, setBusy] = useState<string | null>(null);
  const list = query.data;
  const others = list?.filter((s) => !s.current).length ?? 0;

  async function run(what: string, work: () => Promise<string | null>) {
    setBusy(what);
    try {
      const said = await work();
      if (said) toast.success(said);
    } catch (err) {
      toast.error(errorMessage(t, err));
    } finally {
      setBusy(null);
      void qc.invalidateQueries({ queryKey: KEY });
      void qc.invalidateQueries({ queryKey: ["security-events"] });
    }
  }
  const end = (s: SignedInDevice) =>
    run(s.id, async () => {
      await account.endSession(s.id);
      return tt("sessions.ended", "{{device}} was signed out.", { device: deviceName(tt, s) });
    });
  const endOthers = () => {
    if (!window.confirm(tt("sessions.confirmOthers", "Sign out all your other devices? Whoever uses them has to sign in again."))) return;
    void run("others", async () => {
      await account.endSessions(false);
      return tt("sessions.othersEnded", "All other devices were signed out.");
    });
  };
  const endAll = () => {
    if (!window.confirm(tt("sessions.confirmAll", "Sign out everywhere, including here? You have to sign in again on this device too."))) return;
    void run("all", async () => {
      await account.endSessions(true);
      forget(qc);
      return null;
    });
  };

  return (
    <Panel
      title={tt("account.sessions", "Active sessions")}
      testId="sessions"
      action={
        <div className="flex items-center gap-1">
          <HelpLink to="sessions" about={tt("account.sessions", "Active sessions")} />
          <Button variant="outline" size="sm" className="pointer-coarse:h-11" onClick={() => void query.refetch()} disabled={query.isFetching} data-testid="sessions-refresh">
            <RefreshCwIcon className={query.isFetching ? "animate-spin motion-reduce:animate-none" : undefined} aria-hidden="true" />
            {tt("sessions.refresh", "Refresh")}
          </Button>
        </div>
      }
    >
      <p className="text-sm text-muted-foreground">
        {tt("sessions.intro", "Every browser that is signed in to your account. The description is what the browser says about itself; Kanban Craft doesn’t look up places.")}
      </p>
      {query.isPending && <Loading />}
      {query.error && <Failed error={query.error} onRetry={() => void query.refetch()} />}
      {list && (
        <>
          <ul className="grid gap-2" data-testid="session-list">
            {list.map((s) => {
              const phone = /iPhone|iPad|Android/.test(s.system ?? "");
              const Icon = phone ? SmartphoneIcon : MonitorIcon;
              return (
                <li key={s.id} className="flex min-w-0 flex-wrap items-start gap-3 rounded-lg border p-3" data-testid="session" data-current={s.current}>
                  <Icon className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <div className="grid min-w-0 flex-1 basis-52 gap-1 text-sm">
                    <p className="flex flex-wrap items-center gap-2 font-medium">
                      {deviceName(tt, s)}
                      {s.current && <Badge variant="secondary">{tt("sessions.current", "This device")}</Badge>}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {tt("sessions.times", "Signed in {{since}} · last active {{seen}} · ends {{until}}", {
                        since: formatDateTime(s.created_at),
                        seen: formatDateTime(s.last_seen_at),
                        until: formatDateTime(s.expires_at),
                      })}
                    </p>
                  </div>
                  {!s.current && (
                    <Button variant="outline" size="sm" className="pointer-coarse:h-11" disabled={busy !== null} onClick={() => void end(s)} data-testid="session-end">
                      <Busy on={busy === s.id} />
                      {t("auth.signOut")}
                      <span className="sr-only"> {deviceName(tt, s)}</span>
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
          {others === 0 && <p className="text-sm text-muted-foreground">{tt("sessions.onlyThis", "You are not signed in anywhere else.")}</p>}
          <div className="flex flex-wrap gap-2 border-t pt-3">
            <Button variant="outline" className="h-10" disabled={busy !== null || others === 0} onClick={endOthers} data-testid="end-others">
              <Busy on={busy === "others"} />
              {tt("sessions.endOthers", "Sign out all other devices")}
            </Button>
            <Button variant="outline" className="h-10 text-red-700 dark:text-red-300" disabled={busy !== null} onClick={endAll} data-testid="end-all">
              {busy === "all" ? <Busy on /> : <LogOutIcon aria-hidden="true" />}
              {tt("sessions.endAll", "Sign out everywhere")}
            </Button>
          </div>
        </>
      )}
      <p className="text-sm text-muted-foreground">
        {tt("sessions.tokens", "AI assistants and access tokens are not listed here and are not signed out by these buttons. Revoke them under")}{" "}
        <Link to="/integrations" className="underline underline-offset-2">
          {tt("dev.title", "Developer integrations")}
        </Link>
        .
      </p>
    </Panel>
  );
}
