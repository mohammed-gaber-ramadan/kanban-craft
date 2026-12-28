// Kanban Craft Extensions for a board (v0.3.0): the built-in catalogue with
// what each extension may read or change, an on/off switch per board (board
// managers), and its settings. Blocked extensions say so (workspace setting).
import { HelpLink } from "@/features/help/HelpLink";
import "@/lib/i18n-extra";
import { useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { DownloadIcon, PuzzleIcon, ShieldCheckIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { BoardDetail } from "@/lib/api";
import { v3, type ExtensionSetting } from "@/lib/api-v3";
import { errorMessage } from "@/app/errors";
import { cn } from "@/lib/utils";
import { useText } from "./text";

interface Props {
  workspaceId: string;
  board: BoardDetail;
  onChanged: () => void;
  onClose: () => void;
}

export default function ExtensionsSheet({ workspaceId, board, onChanged, onClose }: Props) {
  const { t, tt } = useText();
  const qc = useQueryClient();
  const rtl = document.documentElement.dir === "rtl";
  const key = ["extensions", workspaceId, board.id];
  const q = useQuery({ queryKey: key, queryFn: () => v3.boardExtensions(workspaceId, board.id) });
  const canManage = board.can_manage;
  // Switches move at once; the server confirms (or the change is undone).
  const [pending, setPending] = useState<Record<string, boolean>>({});

  async function update(id: string, body: { enabled?: boolean; settings?: Record<string, unknown> }) {
    const enabled = body.enabled;
    if (enabled !== undefined) setPending((p) => ({ ...p, [id]: enabled }));
    try {
      await v3.setBoardExtension(workspaceId, board.id, id, body);
      await qc.invalidateQueries({ queryKey: key });
      onChanged();
      if (body.enabled !== undefined) toast.success(body.enabled ? tt("ext.on", "Turned on.") : tt("ext.off", "Turned off."));
    } catch (err) {
      toast.error(errorMessage(t, err));
    } finally {
      setPending((p) => {
        const next = { ...p };
        delete next[id];
        return next;
      });
    }
  }

  const permissionText = (p: string) =>
    ({
      "cards:read": tt("ext.perm.cardsRead", "See the board’s cards"),
      "cards:write": tt("ext.perm.cardsWrite", "Create and change cards"),
      "cards:write:time": tt("ext.perm.time", "Record estimates and time"),
      "cards:write:dependencies": tt("ext.perm.deps", "Record which cards block others"),
      "cards:write:votes": tt("ext.perm.votes", "Record votes"),
      "lists:read": tt("ext.perm.listsRead", "See the board’s lists"),
      "lists:write:limits": tt("ext.perm.limits", "Set list limits"),
      "board:settings": tt("ext.perm.settings", "Keep its own board settings"),
      "activity:read": tt("ext.perm.activity", "Read the board’s history"),
    })[p] ?? p;

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        side={rtl ? "left" : "right"}
        className="w-full gap-0 overflow-y-auto data-[side=left]:w-full data-[side=right]:w-full sm:max-w-xl data-[side=left]:sm:max-w-xl data-[side=right]:sm:max-w-xl"
        data-testid="extensions-sheet"
      >
        <SheetHeader className="border-b">
          <SheetTitle className="flex items-center gap-2">
            <PuzzleIcon className="size-5" aria-hidden="true" />
            {tt("ext.title", "Extensions")}
          </SheetTitle>
          <SheetDescription>
            {tt("ext.intro", "Optional features built into Kanban Craft. They run inside the app: nothing is downloaded and no outside code runs.")}
          </SheetDescription>
          <HelpLink to="extensions" about={tt("ext.title", "Extensions")} className="-ms-2.5 w-fit" />
        </SheetHeader>
        <ul className="grid gap-3 p-4">
          {q.isPending && <li className="text-sm text-muted-foreground">{t("app.loading")}</li>}
          {q.data?.extensions.map((e) => (
            <li key={e.id} className={cn("grid gap-2 rounded-xl border p-3", e.enabled && "border-primary/40 bg-primary/5")} data-testid="extension" data-extension={e.id}>
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    {e.name} <span className="text-xs font-normal text-muted-foreground">v{e.version}</span>
                  </p>
                  <p className="text-sm text-muted-foreground">{e.description}</p>
                </div>
                <label className="flex shrink-0 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={pending[e.id] ?? !!e.enabled}
                    disabled={!canManage || !e.allowed}
                    onChange={(ev) => void update(e.id, { enabled: ev.target.checked })}
                    data-testid="extension-toggle"
                  />
                  {e.enabled ? tt("ext.enabled", "On") : tt("ext.disabled", "Off")}
                </label>
              </div>
              {!e.allowed && <p className="text-xs font-medium text-destructive">{tt("ext.blocked", "Blocked for this workspace by its owners or admins.")}</p>}
              <details className="text-xs text-muted-foreground">
                <summary className="flex cursor-pointer items-center gap-1">
                  <ShieldCheckIcon className="size-3.5" aria-hidden="true" />
                  {tt("ext.permissions", "What it can do")}
                </summary>
                <ul className="mt-1 list-disc ps-5">
                  {e.permissions.map((p) => (
                    <li key={p}>{permissionText(p)}</li>
                  ))}
                </ul>
              </details>
              {e.enabled && e.settings.length > 0 && (
                <fieldset className="grid gap-2 border-t pt-2 sm:grid-cols-2" disabled={!canManage}>
                  <legend className="sr-only">{tt("ext.settings", "Settings")}</legend>
                  {e.settings.map((s) => (
                    <SettingInput key={s.key} s={s} disabled={!canManage} value={e.values?.[s.key]} onChange={(v) => void update(e.id, { settings: { ...e.values, [s.key]: v } })} />
                  ))}
                </fieldset>
              )}
              {e.enabled && e.id === "calendar-export" && (
                <a href={v3.calendarUrl(workspaceId, board.id)} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "justify-self-start")} download data-testid="calendar-export">
                  <DownloadIcon aria-hidden="true" />
                  {tt("ext.downloadIcs", "Download calendar (.ics)")}
                </a>
              )}
            </li>
          ))}
        </ul>
        {!canManage && <p className="px-4 pb-4 text-xs text-muted-foreground">{tt("ext.managersOnly", "Board admins turn extensions on and off.")}</p>}
      </SheetContent>
    </Sheet>
  );
}

function SettingInput({ s, value, disabled, onChange }: { s: ExtensionSetting; value: unknown; disabled: boolean; onChange: (v: unknown) => void }) {
  const { tt } = useText();
  const id = useId();
  const label = tt(`ext.setting.${s.key}`, s.key.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()));
  if (s.kind === "boolean")
    return (
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />
        {label}
      </label>
    );
  return (
    <div className="grid gap-1 text-sm">
      <label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </label>
      <SelectField
        id={id}
        size="sm"
        disabled={disabled}
        value={String(value ?? s.default)}
        onValueChange={onChange}
        options={(s.choices ?? []).map((c) => ({ value: c, label: tt(`ext.choice.${c}`, c.replace(/_/g, " ")) }))}
      />
    </div>
  );
}
