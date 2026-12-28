// "Forgot password?" and the page a reset link opens (ADR-0034). The answer to
// a request never says whether an account exists.
import "@/lib/i18n-extra";
import { useState, type FormEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleCheckIcon, LinkIcon, MailCheckIcon } from "lucide-react";
import { errorMessage, fieldOf } from "@/app/errors";
import { forget, useInstance } from "@/app/queries";
import { FormField } from "@/components/FormField";
import { Logo } from "@/components/Logo";
import { NewPasswordFields, passwordReady } from "@/components/PasswordFields";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Busy, Failed, Loading, Problem, Tick } from "@/features/account/parts";
import { useText } from "@/features/v3/text";
import { ApiError } from "@/lib/api";
import { account, type ResetState } from "@/lib/api-account";
import { Link, matchPath, navigate, usePath } from "@/lib/router";
import { cn } from "@/lib/utils";

export default function RecoveryPage() {
  const token = matchPath("/reset-password/:token", usePath())?.token;
  const [done, setDone] = useState(false);
  if (token) return <Reset key={token} token={token} onDone={() => setDone(true)} />;
  return done ? <Done /> : <Forgot />;
}

function Frame({ title, intro, children, testId }: { title: string; intro?: string; children: ReactNode; testId: string }) {
  const { t } = useText();
  return (
    <main id="main" className="board-canvas grid min-h-dvh place-items-center px-4 py-10">
      <div className="w-full max-w-sm" data-testid={testId}>
        <div className="mb-6 flex flex-col items-center gap-2 text-center">
          <Logo className="text-xl" />
          <p className="text-sm text-muted-foreground">{t("app.tagline")}</p>
        </div>
        <Card>
          <CardHeader>
            <CardTitle>
              <h1 className="text-lg font-semibold">{title}</h1>
            </CardTitle>
            {intro && <CardDescription>{intro}</CardDescription>}
          </CardHeader>
          <CardContent className="grid gap-4">{children}</CardContent>
        </Card>
        <p className="mt-4 text-center text-sm">
          <Link to="/help/forgot-password" className="inline-flex min-h-11 items-center rounded-sm text-muted-foreground underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
            {t("shell.help")}
          </Link>
        </p>
      </div>
    </main>
  );
}

function BackToSignIn({ primary }: { primary?: boolean }) {
  const { tt } = useText();
  return (
    <Link to="/" className={cn(buttonVariants({ variant: primary ? "default" : "ghost" }), "h-10 w-full")} data-testid="back-to-sign-in">
      {tt("recovery.back", "Back to sign in")}
    </Link>
  );
}

function Forgot() {
  const { t, tt } = useText();
  const instance = useInstance().data;
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const byEmail = instance?.password_reset === "email";

  async function ask(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await account.askReset(email);
      setSent(true);
    } catch (err) {
      setError(errorMessage(t, err));
    } finally {
      setBusy(false);
    }
  }

  if (sent)
    return (
      <Frame title={tt("recovery.asked", "Request received")} testId="recovery-sent">
        <div className="grid gap-3 text-sm" role="status">
          <MailCheckIcon className="size-8 text-primary" aria-hidden="true" />
          <p>{tt("recovery.neutral", "If an account exists for this email address, reset instructions will be available through the configured recovery method.")}</p>
          <p className="text-muted-foreground">
            {byEmail
              ? tt("recovery.lookInMail", "Look in your inbox, and in the folder for unwanted mail. The link works once, for 30 minutes. Asking again makes earlier links stop working.")
              : tt("recovery.askAdmin", "This installation doesn’t send email. Ask the person who runs Kanban Craft for you: they can make a reset link and give it to you directly.")}
          </p>
        </div>
        <BackToSignIn primary />
      </Frame>
    );
  return (
    <Frame
      title={tt("recovery.title", "Set a new password")}
      intro={
        byEmail
          ? tt("recovery.introMail", "Enter the email address you sign in with. If it has an account here, we send a link to choose a new password.")
          : tt("recovery.introAdmin", "Enter the email address you sign in with. This installation doesn’t send email, so its administrator is told that you need a link and gives it to you.")
      }
      testId="recovery-ask"
    >
      <form className="grid gap-4" onSubmit={ask} noValidate>
        <FormField label={t("auth.email")} name="email" type="email" autoComplete="email" inputMode="email" dir="ltr" required value={email} onChange={(e) => setEmail(e.target.value)} error={error} />
        <Button type="submit" className="h-10 w-full" disabled={busy || email.trim() === ""} data-testid="ask-reset">
          <Busy on={busy} />
          {byEmail ? tt("recovery.send", "Send a reset link") : tt("recovery.ask", "Ask for a reset link")}
        </Button>
      </form>
      <BackToSignIn />
    </Frame>
  );
}

const stateOf = (code: string): ResetState | null => (/^reset_(expired|used|superseded|unknown)$/.test(code) ? (code.slice(6) as ResetState) : null);

function Done() {
  const { tt } = useText();
  return (
    <Frame title={tt("recovery.done", "Password changed")} testId="recovery-done">
      <div className="grid gap-3 text-sm" role="status">
        <CircleCheckIcon className="size-8 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
        <p>{tt("recovery.doneText", "Your new password works from now on. For safety, you were signed out on every device.")}</p>
      </div>
      <BackToSignIn primary />
    </Frame>
  );
}

function Reset({ token, onDone }: { token: string; onDone: () => void }) {
  const { t, tt } = useText();
  const qc = useQueryClient();
  const check = useQuery({ queryKey: ["reset", token], queryFn: () => account.checkReset(token), retry: 1, staleTime: Infinity, gcTime: 0 });
  // What trying to use it said, which counts for more than the first look.
  const [told, setTold] = useState<ResetState | null>(null);
  const [value, setValue] = useState("");
  const [again, setAgain] = useState("");
  const [revoke, setRevoke] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const state = told ?? check.data;

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await account.completeReset({ token, new_password: value, revoke_integrations: revoke });
      // Every device was signed out, also this one if it was signed in. The
      // used link doesn't stay in the address bar.
      onDone();
      forget(qc);
      navigate("/reset-password", { replace: true });
    } catch (err) {
      const now = err instanceof ApiError ? stateOf(err.code) : null;
      if (now) setTold(now);
      else setError({ message: errorMessage(t, err), field: fieldOf(err) });
    } finally {
      setBusy(false);
    }
  }

  const title = tt("recovery.title", "Set a new password");
  if (check.isPending)
    return (
      <Frame title={title} testId="recovery-checking">
        <Loading />
      </Frame>
    );
  if (check.error && !told)
    return (
      <Frame title={title} testId="recovery-error">
        <Failed error={check.error} onRetry={() => void check.refetch()} />
        <BackToSignIn />
      </Frame>
    );
  if (state !== "valid") {
    const why = {
      expired: tt("recovery.expired", "This link has expired. Reset links work for a short time only."),
      used: tt("recovery.used", "This link was used already. Each link sets a password once."),
      superseded: tt("recovery.superseded", "A newer link was made after this one. Use the newest one you received."),
      unknown: tt("recovery.unknown", "This link doesn’t work. Make sure you opened all of it, without a missing piece at the end."),
    }[state ?? "unknown"];
    return (
      <Frame title={tt("recovery.invalid", "This link can’t be used")} testId={`recovery-${state ?? "unknown"}`}>
        <div className="grid gap-3 text-sm" role="alert">
          <LinkIcon className="size-8 text-muted-foreground" aria-hidden="true" />
          <p>{why}</p>
        </div>
        <Link to="/forgot-password" className={cn(buttonVariants(), "h-10 w-full")}>
          {tt("recovery.another", "Ask for a new link")}
        </Link>
        <BackToSignIn />
      </Frame>
    );
  }
  return (
    <Frame title={title} intro={tt("recovery.chooseIntro", "Choose a password you don’t use anywhere else.")} testId="recovery-valid">
      <form className="grid gap-4" onSubmit={save} noValidate>
        <NewPasswordFields
          value={value}
          again={again}
          onValue={(v) => (setValue(v), setError(null))}
          onAgain={(v) => (setAgain(v), setError(null))}
          error={error?.field === "new_password" ? error.message : null}
        />
        <Tick checked={revoke} onChange={setRevoke} testId="revoke-integrations">
          {tt("password.revoke", "Also disconnect my AI assistants and revoke my access tokens")}
          <span className="block text-xs text-muted-foreground">
            {tt("recovery.revokeHint", "Safer when somebody else may have known your password. You can connect them again later.")}
          </span>
        </Tick>
        <Problem text={error && error.field !== "new_password" ? error.message : null} />
        <Button type="submit" className="h-10 w-full" disabled={busy || !passwordReady(value, again)} data-testid="save-reset">
          <Busy on={busy} />
          {tt("recovery.save", "Save new password")}
        </Button>
      </form>
      <BackToSignIn />
    </Frame>
  );
}
