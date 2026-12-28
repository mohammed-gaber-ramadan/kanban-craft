// Invitation links (#/invite/<token>). Signed-in users see what they're invited
// to and join with one click; signed-out visitors get the same summary on the
// sign-in page (see AuthPage), where creating an account accepts it at once.
// The token stays in the URL fragment, which browsers never send to servers.
import "@/lib/i18n-extra";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { CircleAlertIcon, Loader2Icon, MailOpenIcon, UsersIcon } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, api, type InvitationPreview } from "@/lib/api";
import { Link, useNavigate, useParams } from "@/lib/router";
import { formatDate } from "@/lib/i18n";
import { keys, useInvitationPreview } from "@/app/queries";
import { errorMessage } from "@/app/errors";
import { cn } from "@/lib/utils";

/** What the invitation offers, or why it can't be used. */
export function InvitationSummary({ token }: { token: string }) {
  const { t } = useTranslation();
  const query = useInvitationPreview(token);
  if (query.isPending) {
    return (
      <div className="grid gap-2" role="status" aria-live="polite">
        <Skeleton className="h-5 w-3/4" />
        <Skeleton className="h-4 w-1/2" />
      </div>
    );
  }
  if (!query.data) {
    return (
      <p role="alert" className="flex items-start gap-2 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="invite-invalid">
        <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        {query.error instanceof ApiError && query.error.status === 404 ? t("invite.invalid") : errorMessage(t, query.error)}
      </p>
    );
  }
  return <InvitationDetails invitation={query.data} />;
}

function InvitationDetails({ invitation: i }: { invitation: InvitationPreview }) {
  const { t } = useTranslation();
  return (
    <div className="grid gap-2 text-sm" data-testid="invite-summary" data-status={i.status}>
      <p className="flex items-start gap-2">
        <UsersIcon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
        <span dir="auto">
          {t("invite.body", { inviter: i.invited_by_name, workspace: i.workspace_name, role: t(`workspace.role_${i.role}`) })}
        </span>
      </p>
      {i.email && <p className="text-muted-foreground">{t("invite.forEmail", { email: i.email })}</p>}
      {i.status === "pending" ? (
        <p className="text-xs text-muted-foreground">{t("invite.expires", { date: formatDate(i.expires_at) })}</p>
      ) : (
        <p role="alert" className="rounded-md bg-amber/10 px-3 py-2 text-foreground">
          {t(`invite.status_${i.status}`)}
        </p>
      )}
    </div>
  );
}

export function InvitePage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { token = "" } = useParams();
  const preview = useInvitationPreview(token);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    document.title = t("page.invite");
  }, [t]);

  async function join() {
    setBusy(true);
    setError(null);
    try {
      const ws = await api.acceptInvitation(token);
      await qc.invalidateQueries({ queryKey: keys.workspaces });
      toast.success(t("invite.joined", { workspace: ws.name }));
      navigate(`/w/${ws.id}`, { replace: true });
    } catch (err) {
      setError(errorMessage(t, err));
      void qc.invalidateQueries({ queryKey: keys.invitation(token) });
    } finally {
      setBusy(false);
    }
  }

  const usable = preview.data?.status === "pending";
  return (
    <div className="board-canvas flex flex-1 items-center justify-center p-4">
      <Card className="w-full max-w-md" data-testid="invite-page">
        <CardHeader>
          <CardTitle>
            <h1 className="flex items-center gap-2 text-lg font-semibold">
              <MailOpenIcon className="size-5 text-primary" aria-hidden="true" />
              {t("invite.title")}
            </h1>
          </CardTitle>
          <CardDescription className="sr-only">{t("invite.title")}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <InvitationSummary token={token} />
          {error && (
            <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="invite-error">
              {error}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Link to="/" className={cn(buttonVariants({ variant: "outline" }), "h-10")}>
              {t("invite.goHome")}
            </Link>
            {usable && (
              <Button className="h-10" onClick={() => void join()} disabled={busy} data-testid="accept-invite">
                {busy && <Loader2Icon className="animate-spin" aria-hidden="true" />}
                {busy ? t("invite.joining") : t("invite.join")}
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

export default InvitePage;
