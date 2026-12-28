// Name, avatar, and how dates and times are written. Formats and the time zone
// change only how things are shown; nothing that is stored moves.
import { useId, useMemo, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { CheckIcon } from "lucide-react";
import { errorMessage, fieldOf } from "@/app/errors";
import { keys } from "@/app/queries";
import { Avatar, initials } from "@/components/Avatar";
import { FormField } from "@/components/FormField";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { HelpLink } from "@/features/help/HelpLink";
import { useText, type TT } from "@/features/v3/text";
import type { User } from "@/lib/api";
import { account, type ProfileData } from "@/lib/api-account";
import { formatDate } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { AVATAR_COLORS, localeChoices, zoneLabel } from "./formats";
import { Busy, Facts, Failed, Loading, Panel, Problem, useUnsaved } from "./parts";
import { ZonePicker } from "./ZonePicker";

const colorName = (tt: TT, color: string) =>
  ({
    "": tt("profile.colorAuto", "The app’s colour"),
    blue: tt("profile.blue", "Blue"),
    teal: tt("profile.teal", "Teal"),
    green: tt("profile.green", "Green"),
    olive: tt("profile.olive", "Olive"),
    amber: tt("profile.amber", "Amber"),
    orange: tt("profile.orange", "Orange"),
    red: tt("profile.red", "Red"),
    pink: tt("profile.pink", "Pink"),
    purple: tt("profile.purple", "Purple"),
    slate: tt("profile.slate", "Slate"),
  })[color] ?? color;

export function Profile() {
  const query = useQuery({ queryKey: ["profile"], queryFn: account.profile });
  if (query.isPending) return <Loading />;
  if (query.error) return <Failed error={query.error} onRetry={() => void query.refetch()} />;
  // A new form only when somebody else is signed in, so typing is never lost to a reload.
  return <ProfileForm key={query.data.user.id} data={query.data} />;
}

const formOf = (u: User) => ({
  name: u.display_name,
  color: u.avatar_color ?? "",
  letters: u.avatar_initials ?? "",
  locale: u.format_locale ?? "",
  zone: u.time_zone ?? "",
});

function ProfileForm({ data }: { data: ProfileData }) {
  const { t, tt, i18n } = useText();
  const qc = useQueryClient();
  const ids = useId();
  const saved = formOf(data.user);
  const [form, setForm] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const set = (part: Partial<typeof saved>) => {
    setForm({ ...form, ...part });
    setError(null);
  };
  const dirty = (Object.keys(saved) as (keyof typeof saved)[]).some((k) => form[k] !== saved[k]);
  useUnsaved(dirty);

  const language = i18n.language === "en-XA" ? "en" : i18n.language;
  const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const locales = useMemo(() => [{ value: "device", label: tt("profile.localeAuto", "Automatic") }, ...localeChoices(language)], [language, tt]);
  const example = new Intl.DateTimeFormat(form.locale || language, { dateStyle: "full", timeStyle: "short", timeZone: form.zone || undefined }).format(new Date());
  const numbers = new Intl.NumberFormat(form.locale || language).format(12345.67);
  const fieldError = (f: string) => (error?.field === f ? error.message : undefined);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const user = await account.saveProfile({
        display_name: form.name,
        avatar_color: form.color || null,
        avatar_initials: form.letters.trim() || null,
        format_locale: form.locale || null,
        time_zone: form.zone || null,
      });
      qc.setQueryData(keys.me, user);
      qc.setQueryData<ProfileData>(["profile"], (old) => old && { ...old, user });
      setForm(formOf(user));
      // The name and avatar are part of boards, members and lists already loaded.
      void qc.invalidateQueries({ predicate: (q) => !["me", "instance", "profile"].includes(String(q.queryKey[0])) });
      toast.success(tt("profile.saved", "Profile saved."));
    } catch (err) {
      setError({ message: errorMessage(t, err), field: fieldOf(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <form className="grid min-w-0 grid-cols-1 gap-4" onSubmit={save} noValidate>
        <Panel title={tt("profile.who", "Name and avatar")} action={<HelpLink to="profile" about={tt("account.profile", "Profile")} />} testId="profile-who">
          <div className="flex min-w-0 items-center gap-3 rounded-lg border bg-muted/40 p-3" data-testid="avatar-preview">
            <Avatar name={form.name} avatar={`${form.color}/${form.letters.trim()}`} className="size-12 text-base" />
            <div className="min-w-0">
              <p className="truncate font-medium" dir="auto">
                {form.name || "—"}
              </p>
              <p className="text-xs text-muted-foreground">{tt("profile.preview", "How others in your workspaces see you")}</p>
            </div>
          </div>
          <div className="grid max-w-md gap-4">
            <FormField
              label={tt("profile.name", "Display name")}
              name="display_name"
              autoComplete="name"
              required
              maxLength={80}
              dir="auto"
              value={form.name}
              onChange={(e) => set({ name: e.target.value })}
              error={fieldError("display_name")}
            />
            <FormField
              label={tt("profile.initials", "Avatar initials")}
              name="avatar_initials"
              autoComplete="off"
              maxLength={6}
              dir="auto"
              className="w-24"
              placeholder={initials(form.name)}
              value={form.letters}
              onChange={(e) => set({ letters: [...e.target.value].slice(0, 3).join("") })}
              hint={tt("profile.initialsHint", "One to three letters or digits. Leave this empty to use the first letters of your name.")}
              error={fieldError("avatar_initials")}
            />
          </div>
          <fieldset className="grid gap-2">
            <legend className="mb-2 text-sm font-medium">{tt("profile.color", "Avatar colour")}</legend>
            <div className="flex flex-wrap gap-2">
              {["", ...AVATAR_COLORS].map((color) => (
                <label key={color} className="relative cursor-pointer" title={colorName(tt, color)}>
                  <input
                    type="radio"
                    name={`${ids}-color`}
                    className="peer absolute inset-0 size-full cursor-pointer opacity-0"
                    checked={form.color === color}
                    onChange={() => set({ color })}
                    aria-label={colorName(tt, color)}
                    data-testid={`color-${color || "auto"}`}
                  />
                  <span
                    data-avatar={color || undefined}
                    aria-hidden="true"
                    className={cn(
                      "grid size-9 place-items-center rounded-full bg-primary text-primary-foreground ring-offset-2 ring-offset-card peer-focus-visible:ring-3 peer-focus-visible:ring-ring pointer-coarse:size-11",
                      form.color === color && "ring-2 ring-foreground",
                    )}
                  >
                    {form.color === color && <CheckIcon className="size-4" />}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        </Panel>

        <Panel title={tt("profile.formats", "Dates, times and numbers")} testId="profile-formats">
          <p className="text-sm text-muted-foreground">
            {tt("profile.formatsIntro", "Only for you, and only how things are written. The app itself stays in English, and no saved date or time changes.")}
          </p>
          <div className="grid max-w-md gap-4">
            <div className="grid gap-1.5">
              <Label htmlFor={`${ids}-locale`}>{tt("profile.locale", "Regional format")}</Label>
              <SelectField id={`${ids}-locale`} className="h-10 w-full" value={form.locale || "device"} options={locales} onValueChange={(v) => set({ locale: v === "device" ? "" : v })} data-testid="format-locale" />
              {fieldError("format_locale") && <Problem text={fieldError("format_locale")} />}
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${ids}-zone`}>{tt("profile.zone", "Time zone")}</Label>
              <ZonePicker
                id={`${ids}-zone`}
                value={form.zone}
                onChange={(zone) => set({ zone })}
                automatic={tt("profile.zoneAuto", "Same as this device: {{zone}}", { zone: zoneLabel(device) })}
                describedBy={`${ids}-zone-hint`}
                invalid={!!fieldError("time_zone")}
              />
              <p id={`${ids}-zone-hint`} className="text-xs text-muted-foreground">
                {tt("profile.zoneHint", "Type part of a name, such as a city. Due dates are shown and set in this time zone, on every device.")}
              </p>
              {fieldError("time_zone") && <Problem text={fieldError("time_zone")} />}
            </div>
          </div>
          <p className="rounded-lg border bg-muted/40 p-3 text-sm" aria-live="polite" data-testid="format-example">
            <span className="text-muted-foreground">{tt("profile.example", "Right now it is:")}</span> <bdi>{example}</bdi>
            <span className="text-muted-foreground"> · {tt("profile.number", "A number:")}</span> <bdi>{numbers}</bdi>
          </p>
        </Panel>

        <Problem text={error && !["display_name", "avatar_initials", "format_locale", "time_zone"].includes(error.field ?? "") ? error.message : null} />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" className="h-10" disabled={busy || !dirty || form.name.trim() === ""} data-testid="save-profile">
            <Busy on={busy} />
            {tt("profile.save", "Save profile")}
          </Button>
          <Button type="button" variant="ghost" className="h-10" disabled={busy || !dirty} onClick={() => (setForm(saved), setError(null))}>
            {t("board.cancel")}
          </Button>
          {dirty && <p className="text-sm text-muted-foreground">{tt("profile.dirty", "Not saved yet")}</p>}
        </div>
      </form>

      <Panel title={tt("profile.account", "Your account")} testId="profile-account">
        <Facts
          items={[
            { name: t("auth.email"), value: <span dir="ltr">{data.user.email}</span>, testId: "profile-email" },
            { name: tt("profile.since", "Created"), value: formatDate(data.created_at) },
            {
              name: tt("profile.role", "Role on this installation"),
              value: data.user.is_instance_admin ? tt("profile.admin", "Administrator") : tt("profile.person", "Member"),
            },
          ]}
        />
        <p className="text-xs text-muted-foreground">{tt("profile.emailHint", "You sign in with this email address. It can’t be changed yet.")}</p>
      </Panel>
    </>
  );
}
