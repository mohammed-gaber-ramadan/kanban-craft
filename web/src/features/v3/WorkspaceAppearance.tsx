// Workspace branding and extensions (v0.3.0), for owners and admins: logo,
// icon, brand and accent colours, navigation and header style, the default
// look of new boards, a live preview, save and reset; and which extensions the
// workspace allows.
import { HelpLink } from "@/features/help/HelpLink";
import "@/lib/i18n-extra";
import { useEffect, useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select";
import type { Workspace, WorkspaceTheme } from "@/lib/api";
import { v3 } from "@/lib/api-v3";
import { BACKGROUNDS } from "@/lib/backgrounds";
import { brandStyle } from "@/lib/brand";
import { onColor } from "@/lib/logo";
import { keys } from "@/app/queries";
import { errorMessage } from "@/app/errors";
import { cn } from "@/lib/utils";
import { useText } from "./text";
import { logoUrl, WorkspaceLogo } from "./WorkspaceLogo";

export default function WorkspaceAppearance({ workspace }: { workspace: Workspace }) {
  const { t, tt } = useText();
  const ids = useId();
  const qc = useQueryClient();
  const saved = workspace.theme ?? {};
  const [theme, setTheme] = useState<WorkspaceTheme>(saved);
  const [busy, setBusy] = useState(false);
  useEffect(() => setTheme(workspace.theme ?? {}), [workspace.theme]);
  const preview = {
    ...theme,
    brand_on: theme.brand ? onColor(theme.brand) : undefined,
    accent_on: theme.accent ? onColor(theme.accent) : undefined,
  };
  const b = brandStyle(preview);
  const mark = theme.icon || workspace.name.slice(0, 2);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: keys.workspaces });
    void qc.invalidateQueries({ queryKey: keys.boardsAll(workspace.id) });
  };

  async function save(next: WorkspaceTheme) {
    setBusy(true);
    try {
      await v3.setTheme(workspace.id, next);
      toast.success(tt("brand.saved", "Workspace appearance saved."));
      refresh();
    } catch (err) {
      toast.error(errorMessage(t, err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="grid gap-3" aria-labelledby="brand-h" data-testid="workspace-appearance">
      <h3 id="brand-h" className="text-sm font-semibold">
        {tt("brand.title", "Appearance")}
      </h3>
      <p className="text-xs text-muted-foreground">
        {tt("brand.intro", "Brand the navigation, header and workspace marks. People keep their own theme and light or dark mode; board backgrounds stay as they are.")}
      </p>
      <HelpLink to="branding" about={tt("brand.title", "Appearance")} className="-ms-2.5 w-fit" />
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1 text-sm">
          {tt("brand.brand", "Brand colour")}
          <span className="flex items-center gap-2">
            <input type="color" className="h-9 w-12 rounded border" value={theme.brand ?? "#4453c7"} onChange={(e) => setTheme({ ...theme, brand: e.target.value })} data-testid="brand-color" />
            <Input value={theme.brand ?? ""} placeholder="#4453c7" maxLength={7} onChange={(e) => setTheme({ ...theme, brand: e.target.value || undefined })} aria-label={tt("brand.brandHex", "Brand colour as hex")} />
          </span>
        </label>
        <label className="grid gap-1 text-sm">
          {tt("brand.accent", "Accent colour")}
          <span className="flex items-center gap-2">
            <input type="color" className="h-9 w-12 rounded border" value={theme.accent ?? "#2e8b6e"} onChange={(e) => setTheme({ ...theme, accent: e.target.value })} data-testid="accent-color" />
            <Input value={theme.accent ?? ""} placeholder="#2e8b6e" maxLength={7} onChange={(e) => setTheme({ ...theme, accent: e.target.value || undefined })} aria-label={tt("brand.accentHex", "Accent colour as hex")} />
          </span>
        </label>
        <div className="grid gap-1 text-sm">
          <label htmlFor={`${ids}-nav`}>{tt("brand.nav", "Navigation")}</label>
          <SelectField
            id={`${ids}-nav`}
            value={theme.nav ?? "default"}
            onValueChange={(v) => setTheme({ ...theme, nav: v as WorkspaceTheme["nav"] })}
            options={[
              { value: "default", label: tt("brand.navDefault", "Standard") },
              { value: "tinted", label: tt("brand.navTinted", "Tinted with the brand colour") },
              { value: "brand", label: tt("brand.navBrand", "Brand colour") },
            ]}
            data-testid="brand-nav"
          />
        </div>
        <div className="grid gap-1 text-sm">
          <label htmlFor={`${ids}-header`}>{tt("brand.header", "Header")}</label>
          <SelectField
            id={`${ids}-header`}
            value={theme.header ?? "default"}
            onValueChange={(v) => setTheme({ ...theme, header: v as WorkspaceTheme["header"] })}
            options={[
              { value: "default", label: tt("brand.navDefault", "Standard") },
              { value: "brand", label: tt("brand.navBrand", "Brand colour") },
            ]}
            data-testid="brand-header"
          />
        </div>
        <label className="grid gap-1 text-sm">
          {tt("brand.icon", "Icon (1–2 characters, used without a logo)")}
          <Input value={theme.icon ?? ""} maxLength={2} onChange={(e) => setTheme({ ...theme, icon: e.target.value || undefined })} data-testid="brand-icon" />
        </label>
        <div className="grid gap-1 text-sm">
          <label htmlFor={`${ids}-bg`}>{tt("brand.defaultBackground", "Background for new boards")}</label>
          <SelectField
            id={`${ids}-bg`}
            value={theme.default_background ?? ""}
            onValueChange={(v) => setTheme({ ...theme, default_background: v || undefined })}
            options={[
              { value: "", label: tt("brand.noDefault", "Kanban Craft’s default") },
              ...BACKGROUNDS.map((bg) => ({ value: bg.id, label: t(`backgrounds.${bg.id}`, { defaultValue: bg.id }) })),
            ]}
            data-testid="brand-background"
          />
        </div>
      </div>
      <WorkspaceLogo workspace={workspace} theme={theme} mark={mark} brand={b} />
      <div className="grid gap-1">
        <span className="text-sm">{tt("brand.preview", "Preview")}</span>
        <div className="overflow-hidden rounded-lg border" style={b.style} {...b.attrs} data-ws-nav={theme.nav} data-ws-header={theme.header} data-testid="brand-preview">
          <div className="app-header flex h-8 items-center gap-2 border-b bg-background px-2 text-xs">{workspace.name}</div>
          <div className="flex h-16">
            <div className="app-sidebar grid w-28 content-start gap-1 bg-rail p-1.5 text-xs">
              <span className="app-nav-item flex items-center gap-1.5 rounded px-1 py-0.5" aria-current="page">
                <span {...b.attrs} className="app-ws-mark grid size-5 shrink-0 place-items-center overflow-hidden rounded bg-primary/12 text-[10px] font-semibold text-primary">
                  {logoUrl(workspace) ? <img src={logoUrl(workspace)} alt="" className="size-full object-cover" /> : mark}
                </span>
                <span className="truncate">{workspace.name}</span>
              </span>
            </div>
            <div className="flex-1 bg-background" />
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          className="transition-transform hover:bg-primary hover:underline"
          disabled={busy}
          onClick={() => void save(theme)}
          data-testid="brand-save"
        >
          {tt("brand.apply", "Apply appearance")}
        </Button>
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => {
            setTheme({});
            void save({});
          }}
          data-testid="brand-reset"
        >
          {tt("brand.reset", "Reset")}
        </Button>
      </div>
      <WorkspaceExtensions workspaceId={workspace.id} />
    </section>
  );
}

function WorkspaceExtensions({ workspaceId }: { workspaceId: string }) {
  const { t, tt } = useText();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["workspace-extensions", workspaceId], queryFn: () => v3.workspaceExtensions(workspaceId) });
  return (
    <div className="grid gap-2 border-t pt-3" data-testid="workspace-extensions">
      <h3 className="text-sm font-semibold">{tt("brand.extensions", "Extensions allowed in this workspace")}</h3>
      <p className="text-xs text-muted-foreground">{tt("brand.extensionsIntro", "Board admins turn allowed extensions on for their boards. Blocking one turns it off everywhere in this workspace.")}</p>
      <ul className="grid gap-1">
        {q.data?.map((e) => (
          <li key={e.id} className="flex items-center gap-2 text-sm">
            <label className={cn("flex flex-1 items-center gap-2", !e.allowed && "text-muted-foreground")}>
              <input
                type="checkbox"
                checked={!!e.allowed}
                onChange={async (ev) => {
                  try {
                    await v3.setWorkspaceExtension(workspaceId, e.id, ev.target.checked);
                    void qc.invalidateQueries({ queryKey: ["workspace-extensions", workspaceId] });
                  } catch (err) {
                    toast.error(errorMessage(t, err));
                  }
                }}
                data-testid="workspace-extension"
                data-extension={e.id}
              />
              {e.name}
            </label>
            <span className="text-xs text-muted-foreground">{tt("brand.onBoards", "on {{n}} board(s)", { n: e.boards ?? 0 })}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
