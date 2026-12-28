// Changing the password, and what that means for devices and integrations.
import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { errorMessage, fieldOf } from "@/app/errors";
import { useMe } from "@/app/queries";
import { NewPasswordFields, PasswordField, passwordReady } from "@/components/PasswordFields";
import { Button } from "@/components/ui/button";
import { HelpLink } from "@/features/help/HelpLink";
import { useText } from "@/features/v3/text";
import { account } from "@/lib/api-account";
import { formatDate } from "@/lib/i18n";
import { realtime } from "@/lib/realtime";
import { Link } from "@/lib/router";
import { Busy, Panel, Problem, Tick, useUnsaved } from "./parts";

const empty = { current: "", next: "", again: "", revoke: false };

export function Security() {
  const { t, tt } = useText();
  const qc = useQueryClient();
  const me = useMe().data;
  const profile = useQuery({ queryKey: ["profile"], queryFn: account.profile });
  const [form, setForm] = useState(empty);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const set = (part: Partial<typeof empty>) => {
    setForm({ ...form, ...part });
    setError(null);
  };
  const dirty = !!(form.current || form.next || form.again);
  useUnsaved(dirty);
  const changed = profile.data?.password_changed_at;

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    // This browser gets a new session, so the live connection starts anew too.
    realtime.stop();
    try {
      await account.changePassword({ current_password: form.current, new_password: form.next, revoke_integrations: form.revoke });
      setForm(empty);
      toast.success(tt("password.changed", "Password changed. Your other devices were signed out."));
      for (const key of [["profile"], ["sessions"], ["security-events"], ["integrations"]]) void qc.invalidateQueries({ queryKey: key });
    } catch (err) {
      setError({ message: errorMessage(t, err), field: fieldOf(err) });
    } finally {
      realtime.start();
      setBusy(false);
    }
  }

  return (
    <Panel title={tt("password.title", "Change password")} action={<HelpLink to="change-password" about={tt("password.title", "Change password")} />} testId="change-password">
      {changed && <p className="text-sm text-muted-foreground">{tt("password.last", "Last changed {{date}}.", { date: formatDate(changed) })}</p>}
      <form className="grid max-w-md gap-4" onSubmit={save} noValidate>
        {/* So that a password manager knows whose password this is. */}
        <input type="text" name="username" autoComplete="username" value={me?.email ?? ""} readOnly hidden />
        <PasswordField
          label={tt("password.current", "Current password")}
          name="current-password"
          autoComplete="current-password"
          required
          value={form.current}
          onChange={(e) => set({ current: e.target.value })}
          error={error?.field === "current_password" ? error.message : null}
          data-testid="current-password"
        />
        <NewPasswordFields value={form.next} again={form.again} onValue={(next) => set({ next })} onAgain={(again) => set({ again })} error={error?.field === "new_password" ? error.message : null} />
        <div className="grid gap-2 rounded-lg border bg-muted/40 p-3 text-sm">
          <p>{tt("password.effect", "All your other devices are signed out, and reset links that were not used stop working. This device stays signed in.")}</p>
          <Tick checked={form.revoke} onChange={(revoke) => set({ revoke })} testId="revoke-integrations">
            {tt("password.revoke", "Also disconnect my AI assistants and revoke my access tokens")}
            <span className="block text-xs text-muted-foreground">
              {tt("password.revokeHint", "They don’t use your password and keep working otherwise. Tick this if somebody else may have used your account.")}
            </span>
          </Tick>
        </div>
        <Problem text={error && !["current_password", "new_password"].includes(error.field ?? "") ? error.message : null} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" className="h-10" disabled={busy || !form.current || !passwordReady(form.next, form.again)} data-testid="save-password">
            <Busy on={busy} />
            {tt("password.save", "Change password")}
          </Button>
          <Button type="button" variant="ghost" className="h-10" disabled={!dirty || busy} onClick={() => (setForm(empty), setError(null))}>
            {t("board.cancel")}
          </Button>
        </div>
      </form>
      <p className="text-sm text-muted-foreground">
        {tt("password.tokens", "Access tokens and connected AI assistants have their own page:")}{" "}
        <Link to="/integrations" className="underline underline-offset-2">
          {tt("dev.title", "Developer integrations")}
        </Link>
      </p>
    </Panel>
  );
}
