// Password fields for changing and recovering a password: each can be shown
// while typing, and a new one is typed twice with the rules beside it.
import "@/lib/i18n-extra";
import { useId, useState, type ComponentProps } from "react";
import { EyeIcon, EyeOffIcon } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useText } from "@/features/v3/text";

/** The same limits as the server's (tc-core PASSWORD_MIN and PASSWORD_MAX). */
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

interface Props extends Omit<ComponentProps<typeof Input>, "type"> {
  label: string;
  hint?: string;
  error?: string | null;
}

export function PasswordField({ label, hint, error, ...props }: Props) {
  const { tt } = useText();
  const id = useId();
  const [shown, setShown] = useState(false);
  const note = error || hint;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <Input
          id={id}
          type={shown ? "text" : "password"}
          dir="ltr"
          spellCheck={false}
          autoCapitalize="off"
          className="h-10 pe-12"
          maxLength={PASSWORD_MAX}
          aria-invalid={error ? true : undefined}
          aria-describedby={note ? `${id}-note` : undefined}
          {...props}
        />
        <button
          type="button"
          className="absolute inset-y-0 end-0 grid w-11 place-items-center rounded-e-lg text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          aria-pressed={shown}
          aria-label={tt("password.show", "Show what is typed in “{{field}}”", { field: label })}
          title={shown ? tt("password.hideTip", "Hide") : tt("password.showTip", "Show")}
          onClick={() => setShown(!shown)}
        >
          {shown ? <EyeOffIcon className="size-4" aria-hidden="true" /> : <EyeIcon className="size-4" aria-hidden="true" />}
        </button>
      </div>
      {note && (
        <p id={`${id}-note`} className={error ? "text-xs text-destructive" : "text-xs text-muted-foreground"} role={error ? "alert" : undefined}>
          {note}
        </p>
      )}
    </div>
  );
}

interface NewProps {
  value: string;
  again: string;
  onValue: (v: string) => void;
  onAgain: (v: string) => void;
  /** What the server said about the new password. */
  error?: string | null;
}

/** The new password can be sent: long enough and typed the same twice. */
export const passwordReady = (value: string, again: string) => value.length >= PASSWORD_MIN && value === again;

export function NewPasswordFields({ value, again, onValue, onAgain, error }: NewProps) {
  const { t, tt } = useText();
  // Said while typing as soon as the two can no longer be the same.
  const different = again !== "" && !value.startsWith(again);
  const [left, setLeft] = useState(false);
  const mismatch = different || (left && again !== "" && again !== value);
  return (
    <>
      <PasswordField
        label={tt("password.new", "New password")}
        name="new-password"
        autoComplete="new-password"
        required
        value={value}
        onChange={(e) => onValue(e.target.value)}
        hint={t("auth.passwordHint")}
        error={error}
        data-testid="new-password"
      />
      <PasswordField
        label={tt("password.again", "New password again")}
        name="new-password-again"
        autoComplete="new-password"
        required
        value={again}
        onChange={(e) => {
          setLeft(false);
          onAgain(e.target.value);
        }}
        onBlur={() => setLeft(true)}
        error={mismatch ? tt("password.different", "The two new passwords are not the same.") : null}
        data-testid="new-password-again"
      />
    </>
  );
}
