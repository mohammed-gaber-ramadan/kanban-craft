// Appearance (v0.3.0): five original application themes, each with light,
// dark and system modes. Choosing applies at once and is remembered in this
// browser. Workspace branding only adds its accent marks on top.
import { HelpLink } from "@/features/help/HelpLink";
import "@/lib/i18n-extra";
import { CheckIcon } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { APP_THEMES, useTheme, type AppTheme, type ThemePreference } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { useText } from "./text";

function Preview({ theme, dark }: { theme: AppTheme; dark: boolean }) {
  return (
    <div
      data-theme={theme === "classic" ? undefined : theme}
      className={cn("pointer-events-none grid h-24 grid-cols-[2.25rem_1fr] overflow-hidden rounded-md border border-border", dark && "dark")}
      aria-hidden="true"
    >
      <div className="bg-rail" />
      <div className="grid grid-rows-[0.75rem_1fr] gap-1.5 bg-background p-1.5">
        <div className="flex gap-1">
          <span className="w-10 rounded-sm bg-primary" />
          <span className="w-6 rounded-sm bg-muted" />
        </div>
        <div className="grid grid-cols-3 gap-1">
          {[0, 1, 2].map((i) => (
            <div key={i} className="grid content-start gap-1 rounded-sm bg-lane p-1">
              <span className="h-3 rounded-sm bg-card shadow-sm" />
              {i !== 1 && <span className="h-3 rounded-sm bg-card shadow-sm" />}
              <span className="h-1 w-4 rounded-full" style={{ background: `var(--chart-${i + 1})` }} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export default function ThemeDialog({ onClose }: { onClose: () => void }) {
  const { t, tt } = useText();
  const { appTheme, setAppTheme, preference, setPreference, resolved } = useTheme();
  const names: Record<AppTheme, [string, string]> = {
    classic: [tt("theme.classic", "Kanban Classic"), tt("theme.classicNote", "Clean and neutral")],
    ocean: [tt("theme.ocean", "Ocean"), tt("theme.oceanNote", "Blue and teal")],
    forest: [tt("theme.forest", "Forest"), tt("theme.forestNote", "Green, natural tones")],
    slate: [tt("theme.slate", "Slate"), tt("theme.slateNote", "Refined and corporate")],
    aurora: [tt("theme.aurora", "Aurora"), tt("theme.auroraNote", "Modern violet accents")],
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-3xl" data-testid="theme-dialog">
        <DialogHeader>
          <DialogTitle>{tt("theme.title", "Appearance")}</DialogTitle>
          <DialogDescription>{tt("theme.intro", "Pick a theme and how light or dark it is. Changes apply straight away.")}</DialogDescription>
          <HelpLink to="themes" about={tt("theme.title", "Appearance")} className="-ms-2.5 w-fit" />
        </DialogHeader>
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-sm font-semibold">{tt("theme.mode", "Mode")}</legend>
          <div className="flex flex-wrap gap-2" role="radiogroup">
            {(["system", "light", "dark"] as ThemePreference[]).map((p) => (
              <label key={p} className={cn("flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-sm", preference === p && "border-primary bg-primary/10 font-medium")}>
                <input type="radio" name="mode" className="sr-only" checked={preference === p} onChange={() => setPreference(p)} data-testid={`mode-${p}`} />
                {p === "system" ? t("shell.themeSystem") : p === "light" ? t("shell.themeLight") : t("shell.themeDark")}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend className="mb-2 text-sm font-semibold">{tt("theme.themes", "Theme")}</legend>
          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5" role="radiogroup">
            {APP_THEMES.map((th) => (
              <label
                key={th}
                className={cn(
                  "relative grid cursor-pointer gap-2 rounded-xl border p-2 outline-none focus-within:ring-2 focus-within:ring-ring",
                  appTheme === th && "border-primary ring-1 ring-primary",
                )}
                data-testid={`theme-${th}`}
              >
                <input type="radio" name="app-theme" className="sr-only" checked={appTheme === th} onChange={() => setAppTheme(th)} />
                <Preview theme={th} dark={resolved === "dark"} />
                <span className="text-sm font-medium">{names[th][0]}</span>
                <span className="text-xs text-muted-foreground">{names[th][1]}</span>
                {appTheme === th && (
                  <span className="absolute end-2 top-2 grid size-5 place-items-center rounded-full bg-primary text-primary-foreground">
                    <CheckIcon className="size-3" aria-hidden="true" />
                  </span>
                )}
              </label>
            ))}
          </div>
        </fieldset>
      </DialogContent>
    </Dialog>
  );
}
