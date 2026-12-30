// What a person allows a client: name, permissions, workspaces and how long.
// Asked for when making an access token, and when approving a sign-in.
import { useId } from "react";
import { useWorkspaces } from "@/app/queries";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { useText, type TT } from "@/features/v3/text";
import type { NewAccessToken, Scope } from "@/lib/api-integrations";

const LIFETIMES = [7, 30, 90, 180, 365] as const;

export interface Access {
  name: string;
  scopes: Scope[];
  /** Only the chosen workspaces, instead of all. */
  some: boolean;
  chosen: string[];
  days: string;
}

export const startAccess: Access = { name: "", scopes: ["write", "automation"], some: false, chosen: [], days: "90" };
export const placeChosen = (a: Access) => !a.some || a.chosen.length > 0;
export const asRequest = (a: Access): NewAccessToken => ({
  name: a.name.trim(),
  scopes: a.scopes,
  workspace_ids: a.some ? a.chosen : null,
  expires_in_days: a.days === "never" ? null : Number(a.days),
});

export const scopeText = (tt: TT): Record<Scope, { title: string; hint: string }> => ({
  write: {
    title: tt("dev.scopeWrite", "Change cards"),
    hint: tt("dev.scopeWriteHint", "Edit cards and lists, including Related and Duplicate links, checklist reminders, saved filters, templates and CSV import previews."),
  },
  boards: { title: tt("dev.scopeBoards", "Manage workspaces and boards"), hint: tt("dev.scopeBoardsHint", "Manage workspaces and boards, copy boards, configure custom fields and prepare workspace imports.") },
  automation: { title: tt("dev.scopeAutomation", "Run and prepare automations"), hint: tt("dev.scopeAutomationHint", "Run buttons and prepare rules. Turning rules on or off requires approval.") },
  delete: { title: tt("dev.scopeDelete", "Delete for good"), hint: tt("dev.scopeDeleteHint", "Permanently delete items such as labels, checklists, saved filters, templates and automations. Requires approval.") },
});

const option = "flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 text-sm has-checked:border-primary/60 has-checked:bg-primary/5";
const toggle = <T,>(list: T[], x: T, on: boolean) => (on ? [...list, x] : list.filter((y) => y !== x));

export function AccessFields({ access, onChange, offered }: { access: Access; onChange: (a: Access) => void; offered: Scope[] }) {
  const { tt } = useText();
  const workspaces = (useWorkspaces().data ?? []).filter((w) => !w.archived);
  const ids = useId();
  const text = scopeText(tt);
  const set = (part: Partial<Access>) => onChange({ ...access, ...part });
  return (
    <>
      <div className="grid gap-1.5">
        <Label htmlFor={`${ids}-name`}>{tt("dev.name", "Name")}</Label>
        <Input id={`${ids}-name`} value={access.name} maxLength={80} required dir="auto" className="h-9 pointer-coarse:h-11" onChange={(e) => set({ name: e.target.value })} aria-describedby={`${ids}-name-hint`} data-testid="token-name" />
        <p id={`${ids}-name-hint`} className="text-xs text-muted-foreground">
          {tt("dev.nameHint", "Which client on which computer, so that you know later what to revoke.")}
        </p>
      </div>
      <fieldset className="grid grid-cols-1 gap-2">
        <legend className="mb-1.5 text-sm font-medium">{tt("dev.permissions", "Permissions")}</legend>
        <p className="text-xs text-muted-foreground">{tt("dev.readAlways", "Reading is always included.")}</p>
        {offered.map((s) => (
          <label key={s} className={option}>
            <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-primary" checked={access.scopes.includes(s)} onChange={(e) => set({ scopes: toggle(access.scopes, s, e.target.checked) })} data-testid={`scope-${s}`} />
            <span className="min-w-0">
              <span className="block font-medium">{text[s]?.title ?? s}</span>
              <span className="block text-xs text-muted-foreground">{text[s]?.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <fieldset className="grid grid-cols-1 gap-2">
        <legend className="mb-1.5 text-sm font-medium">{tt("dev.workspaces", "Workspaces")}</legend>
        <label className={option}>
          <input type="radio" name={`${ids}-where`} className="mt-0.5 size-4 shrink-0 accent-primary" checked={!access.some} onChange={() => set({ some: false })} />
          {tt("dev.allNowLater", "All my workspaces, also later ones")}
        </label>
        <label className={option}>
          <input type="radio" name={`${ids}-where`} className="mt-0.5 size-4 shrink-0 accent-primary" checked={access.some} onChange={() => set({ some: true })} data-testid="token-some" />
          {tt("dev.onlyThese", "Only these")}
        </label>
        {access.some && (
          <div className="grid max-h-40 gap-1 overflow-y-auto ps-3" role="group" aria-label={tt("dev.onlyThese", "Only these")}>
            {workspaces.map((w) => (
              <label key={w.id} className="flex min-h-8 items-center gap-2 text-sm pointer-coarse:min-h-11">
                <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={access.chosen.includes(w.id)} onChange={(e) => set({ chosen: toggle(access.chosen, w.id, e.target.checked) })} data-testid="token-workspace" />
                <span className="min-w-0 truncate" dir="auto">
                  {w.name}
                </span>
              </label>
            ))}
          </div>
        )}
      </fieldset>
      <div className="grid gap-1.5">
        <Label htmlFor={`${ids}-days`}>{tt("dev.expires", "Expires")}</Label>
        <SelectField
          id={`${ids}-days`}
          className="pointer-coarse:data-[size=default]:h-11"
          value={access.days}
          onValueChange={(days) => set({ days })}
          options={[...LIFETIMES.map((d) => ({ value: String(d), label: tt("dev.inDays", "After {{count}} days", { count: d }) })), { value: "never", label: tt("dev.neverExpire", "Never (less safe)") }]}
          data-testid="token-days"
        />
      </div>
    </>
  );
}
