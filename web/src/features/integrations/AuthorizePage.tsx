// Where the browser lands when a client such as ChatGPT asks to sign in: who is
// asking, what it may do, and yes or no. Nothing is granted before "Allow".
import "@/lib/i18n-extra";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { CircleAlertIcon, Loader2Icon, PlugZapIcon, ShieldCheckIcon } from "lucide-react";
import { errorMessage } from "@/app/errors";
import { useMe } from "@/app/queries";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useText } from "@/features/v3/text";
import { ApiError } from "@/lib/api";
import { signIn } from "@/lib/api-integrations";
import { Link, usePath } from "@/lib/router";
import { AccessFields, asRequest, placeChosen, startAccess, type Access } from "./access";

export default function AuthorizePage() {
  const { t, tt } = useText();
  const path = usePath();
  const me = useMe().data;
  const asked = useMemo(() => Object.fromEntries(new URLSearchParams(path.split("?").slice(1).join("?"))), [path]);
  const query = useQuery({ queryKey: ["authorize", asked], queryFn: () => signIn.review(asked), staleTime: Infinity, gcTime: 0, retry: false });
  const [access, setAccess] = useState<Access | null>(null);
  const [busy, setBusy] = useState<"allow" | "deny" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const data = query.data;
  // Never more than it asked for, and deleting only when the person ticks it.
  const now: Access = access ?? { ...startAccess, name: data?.app ?? "", scopes: (data?.wanted ?? []).filter((s) => s !== "delete") };

  useEffect(() => {
    document.title = `${tt("auth.title", "Connect to Kanban Craft")} · Kanban Craft`;
  }, [tt]);

  async function answer(approve: boolean) {
    if (approve && !placeChosen(now)) return setError(tt("dev.pickWorkspace", "Choose at least one workspace."));
    setBusy(approve ? "allow" : "deny");
    setError(null);
    try {
      const { redirect } = await signIn.decide(asked, approve, approve ? asRequest(now) : undefined);
      window.location.assign(redirect);
    } catch (err) {
      setError(errorMessage(t, err));
      setBusy(null);
    }
  }

  if (query.isPending) {
    return (
      <div className="mx-auto w-full max-w-lg p-4 sm:p-6" aria-hidden="true">
        <Skeleton className="h-96" />
      </div>
    );
  }
  if (!data) {
    const known = query.error instanceof ApiError && query.error.code.startsWith("oauth_");
    return (
      <div className="mx-auto grid w-full max-w-lg gap-3 p-4 sm:p-6" data-testid="authorize-bad">
        <h1 className="text-xl font-semibold tracking-tight">{tt("auth.badTitle", "This request can’t be completed")}</h1>
        <p role="alert" className="flex items-start gap-1.5 text-sm">
          <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {known ? tt("auth.bad", "The address is incomplete, or belongs to a connection this server doesn’t know. Nothing was allowed. Start again from the app you want to connect.") : errorMessage(t, query.error)}
        </p>
        <Link to="/integrations" className="w-fit text-sm underline underline-offset-4">
          {tt("auth.toIntegrations", "Go to Developer integrations")}
        </Link>
      </div>
    );
  }
  return (
    <form
      className="mx-auto grid w-full max-w-lg grid-cols-1 gap-4 p-4 sm:p-6"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void answer(true);
      }}
      data-testid="authorize"
    >
      <header className="grid gap-1.5">
        <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
          <PlugZapIcon className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="min-w-0 wrap-anywhere">{tt("auth.asks", "{{app}} wants to use Kanban Craft", { app: data.app })}</span>
        </h1>
        <p className="text-sm text-muted-foreground">
          {tt("auth.as", "It will act as you, {{name}} ({{email}}). It sees what you see, within what you choose here.", { name: me?.display_name ?? "", email: me?.email ?? "" })}
        </p>
      </header>
      <p className="flex items-start gap-1.5 rounded-lg border bg-muted/50 p-3 text-sm" data-testid="authorize-where">
        <ShieldCheckIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0">
          {data.local
            ? tt("auth.whereLocal", "The answer goes to a program on this computer. Continue only if you have just started this yourself.")
            : tt("auth.where", "The answer goes to {{host}}. Continue only if you have just started this there yourself.", { host: data.sends_to })}
        </span>
      </p>
      <AccessFields access={now} onChange={(a) => (setAccess(a), setError(null))} offered={data.scopes} />
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="pointer-coarse:h-11" disabled={!!busy || !now.name.trim()} data-testid="authorize-allow">
          {busy === "allow" && <Loader2Icon className="animate-spin" aria-hidden="true" />}
          {tt("auth.allow", "Allow")}
        </Button>
        <Button type="button" variant="outline" className="pointer-coarse:h-11" disabled={!!busy} onClick={() => void answer(false)} data-testid="authorize-deny">
          {tt("auth.deny", "Don’t allow")}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{tt("auth.later", "You can end this at any time under Developer integrations, with Revoke.")}</p>
    </form>
  );
}
