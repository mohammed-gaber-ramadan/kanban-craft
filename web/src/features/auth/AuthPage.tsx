import "@/lib/i18n-extra";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField } from "@/components/FormField";
import { Logo } from "@/components/Logo";
import { api, type InstanceState } from "@/lib/api";
import { Link, matchPath, navigate, usePath } from "@/lib/router";
import { keys } from "@/app/queries";
import { errorMessage, fieldOf } from "@/app/errors";
import { InvitationSummary } from "@/features/members/InvitePage";

type Mode = "setup" | "sign-in" | "register";

export function AuthPage({ instance }: { instance: InstanceState }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  // An invitation link opened while signed out: show what it offers and let the
  // visitor create an account with it (even on invite-only installations).
  const inviteToken = matchPath("/invite/:token", usePath())?.token;
  const [mode, setMode] = useState<Mode>(instance.initialized ? (inviteToken ? "register" : "sign-in") : "setup");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);

  const creating = mode !== "sign-in";
  const invited = !!inviteToken && instance.initialized;
  const title =
    mode === "setup"
      ? t("auth.setupTitle")
      : mode === "register"
        ? invited
          ? t("invite.registerToJoin")
          : t("auth.registerTitle")
        : t("auth.signInTitle");
  const intro =
    mode === "setup"
      ? t("auth.setupIntro")
      : mode === "register"
        ? t("auth.registerIntro")
        : invited
          ? t("invite.signInToJoin")
          : t("auth.signInIntro");

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      let user;
      if (creating) {
        const r = await api.register({ email, display_name: name, password, invite_token: invited ? inviteToken : undefined });
        user = r.user;
        // Registered through an invitation: already a member, go straight there.
        if (r.workspace) navigate(`/w/${r.workspace.id}`, { replace: true });
      } else {
        user = await api.signIn({ email, password });
      }
      qc.setQueryData(keys.me, user);
      void qc.invalidateQueries({ queryKey: keys.instance });
    } catch (err) {
      setError({ message: errorMessage(t, err), field: fieldOf(err) });
      void qc.invalidateQueries({ queryKey: keys.instance });
    } finally {
      setBusy(false);
    }
  }

  const fieldError = (f: string) => (error?.field === f ? error.message : undefined);
  const generalError = error && !error.field ? error.message : null;

  return (
    <main id="main" className="board-canvas grid min-h-dvh place-items-center px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center gap-2 text-center">
          <Logo className="text-xl" />
          <p className="text-sm text-muted-foreground">{t("app.tagline")}</p>
        </div>
        <Card>
          <CardHeader>
            <CardTitle>
              <h1 className="text-lg font-semibold">{title}</h1>
            </CardTitle>
            <CardDescription>{intro}</CardDescription>
          </CardHeader>
          <CardContent>
            {invited && (
              <div className="mb-4 rounded-lg border bg-muted/40 p-3">
                <InvitationSummary token={inviteToken} />
              </div>
            )}
            <form className="grid gap-4" onSubmit={submit} noValidate>
              {creating && (
                <FormField
                  label={t("auth.displayName")}
                  name="display_name"
                  autoComplete="name"
                  required
                  maxLength={80}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  error={fieldError("display_name")}
                />
              )}
              <FormField
                label={t("auth.email")}
                name="email"
                type="email"
                autoComplete="email"
                inputMode="email"
                dir="ltr"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                error={fieldError("email")}
              />
              <FormField
                label={t("auth.password")}
                name="password"
                type="password"
                autoComplete={creating ? "new-password" : "current-password"}
                required
                minLength={creating ? 10 : undefined}
                maxLength={128}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                hint={creating ? t("auth.passwordHint") : undefined}
                error={fieldError("password")}
              />
              {!creating && (
                <Link
                  to="/forgot-password"
                  className="-mt-2 inline-flex min-h-6 items-center justify-self-start rounded-sm text-sm text-muted-foreground underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
                  data-testid="forgot-password"
                >
                  {t("v3.recovery.forgot", { defaultValue: "Forgot password?" })}
                </Link>
              )}
              {generalError && (
                <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
                  {generalError}
                </p>
              )}
              <Button type="submit" size="lg" className="h-10 w-full" disabled={busy}>
                {busy ? t("auth.working") : mode === "setup" ? t("auth.createAdmin") : mode === "register" ? t("auth.register") : t("auth.signIn")}
              </Button>
            </form>
            {instance.initialized && (
              <p className="mt-4 text-center text-sm text-muted-foreground">
                {mode === "sign-in" ? (
                  instance.open_registration || invited ? (
                    <>
                      {t("auth.needAccount")}{" "}
                      <Button variant="link" className="h-auto p-0" onClick={() => setMode("register")}>
                        {t("auth.register")}
                      </Button>
                    </>
                  ) : (
                    t("auth.inviteOnly")
                  )
                ) : (
                  <>
                    {t("auth.haveAccount")}{" "}
                    <Button variant="link" className="h-auto p-0" onClick={() => setMode("sign-in")}>
                      {t("auth.signIn")}
                    </Button>
                  </>
                )}
              </p>
            )}
          </CardContent>
        </Card>
        <p className="mt-4 text-center text-sm">
          <Link to="/help" className="inline-flex min-h-11 items-center rounded-sm text-muted-foreground underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" data-testid="auth-help">
            {t("shell.help")}
          </Link>
        </p>
      </div>
    </main>
  );
}
