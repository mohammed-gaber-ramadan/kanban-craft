// The workspace's logo: what it looks like now, ten templates to start from,
// and uploading one's own with what it takes to look good. A choice is saved
// at once and shows in the navigation straight away.
import { useId, useRef, useState, type DragEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import {
  BriefcaseIcon,
  Building2Icon,
  CheckIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CodeIcon,
  GraduationCapIcon,
  ImageUpIcon,
  LeafIcon,
  LightbulbIcon,
  Loader2Icon,
  MegaphoneIcon,
  PaletteIcon,
  RocketIcon,
  ShoppingBagIcon,
  Trash2Icon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Workspace, WorkspaceTheme } from "@/lib/api";
import { v3 } from "@/lib/api-v3";
import type { brandStyle } from "@/lib/brand";
import { LOGO_MIN_SIZE, LOGO_TYPES, onColor, prepareUpload, templatePng, type Prepared } from "@/lib/logo";
import { keys } from "@/app/queries";
import { errorMessage } from "@/app/errors";
import { cn } from "@/lib/utils";
import { useText, type TT } from "./text";

const templates = (tt: TT) => [
  { id: "launch", Icon: RocketIcon, colour: "#4453c7", name: tt("logo.launch", "Launch") },
  { id: "business", Icon: BriefcaseIcon, colour: "#334155", name: tt("logo.business", "Business") },
  { id: "software", Icon: CodeIcon, colour: "#0f766e", name: tt("logo.software", "Software") },
  { id: "design", Icon: PaletteIcon, colour: "#a21caf", name: tt("logo.design", "Design") },
  { id: "marketing", Icon: MegaphoneIcon, colour: "#c2410c", name: tt("logo.marketing", "Marketing") },
  { id: "learning", Icon: GraduationCapIcon, colour: "#1d4ed8", name: tt("logo.learning", "Learning") },
  { id: "property", Icon: Building2Icon, colour: "#7c2d12", name: tt("logo.property", "Property") },
  { id: "shop", Icon: ShoppingBagIcon, colour: "#be123c", name: tt("logo.shop", "Shop") },
  { id: "nature", Icon: LeafIcon, colour: "#15803d", name: tt("logo.nature", "Nature") },
  { id: "ideas", Icon: LightbulbIcon, colour: "#facc15", name: tt("logo.ideas", "Ideas") },
];

const size = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** The address of a workspace's logo, or nothing while it has none. */
export const logoUrl = (w: Workspace) => (w.logo_version ? `/api/workspaces/${w.id}/logo?v=${w.logo_version}` : undefined);

type Outcome = ({ ok: true; name: string } & Prepared) | { ok: false; text: string };

export function WorkspaceLogo({ workspace, theme, mark, brand }: { workspace: Workspace; theme: WorkspaceTheme; /** What stands in while there is no logo. */ mark: string; brand: ReturnType<typeof brandStyle> }) {
  const { t, tt } = useText();
  const qc = useQueryClient();
  const ids = useId();
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [over, setOver] = useState(false);
  const src = logoUrl(workspace);
  const own = [theme.accent, theme.brand].find((c) => c && /^#[0-9a-f]{6}$/i.test(c));

  async function change(what: string, work: () => Promise<void>) {
    setBusy(what);
    try {
      await work();
      // The navigation reads the list of workspaces; the open workspace comes with its boards.
      await Promise.all([keys.workspaces, keys.boardsAll(workspace.id)].map((queryKey) => qc.invalidateQueries({ queryKey })));
      return true;
    } catch (err) {
      toast.error(errorMessage(t, err));
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function template(id: string, colour: string, icon: SVGSVGElement) {
    if (busy) return;
    setOutcome(null);
    if (await change(id, async () => v3.setLogo(workspace.id, await templatePng(icon, colour)))) {
      setPicked(id);
      toast.success(tt("brand.logoSaved", "Logo saved."));
    }
  }

  async function upload(f: File | undefined) {
    if (!f || busy) return;
    setOutcome(null);
    let ready: Prepared;
    try {
      ready = await prepareUpload(f);
    } catch (err) {
      const why = err instanceof Error ? err.message : "";
      setOutcome({
        ok: false,
        text:
          why === "type"
            ? tt("logo.wrongType", "“{{name}}” isn’t a PNG, JPEG, WebP or GIF picture.", { name: f.name })
            : why === "big"
              ? tt("logo.tooBig", "“{{name}}” is over 20 MB. Choose a smaller picture.", { name: f.name })
              : tt("logo.unreadable", "“{{name}}” can’t be opened as a picture. It may be damaged.", { name: f.name }),
      });
      return;
    }
    if (await change("upload", () => v3.setLogo(workspace.id, ready.logo))) {
      setPicked(null);
      setOutcome({ ok: true, name: f.name, ...ready });
      toast.success(tt("brand.logoSaved", "Logo saved."));
    }
  }

  async function remove() {
    if (busy) return;
    if (await change("remove", () => v3.deleteLogo(workspace.id))) {
      setPicked(null);
      setOutcome(null);
      // The button that was pressed is gone.
      file.current?.focus();
    }
  }

  const drop = {
    onDragOver: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      setOver(true);
    },
    onDragLeave: () => setOver(false),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      setOver(false);
      void upload(e.dataTransfer.files[0]);
    },
  };
  const small = outcome?.ok && Math.min(outcome.picture.width, outcome.picture.height) < LOGO_MIN_SIZE;

  return (
    <div className="grid min-w-0 gap-3 rounded-lg border p-3" role="group" aria-labelledby={`${ids}-h`} data-testid="workspace-logo">
      <h4 id={`${ids}-h`} className="text-sm font-medium">
        {tt("logo.title", "Logo")}
      </h4>

      <div className={cn("flex min-w-0 flex-col gap-3 rounded-lg border border-dashed p-3 sm:flex-row sm:items-center", over && "border-primary bg-primary/5")} {...drop} data-testid="logo-drop">
        <span {...brand.attrs} style={brand.style} className="app-ws-mark grid size-20 shrink-0 place-items-center overflow-hidden rounded-xl border bg-primary/12 text-2xl font-semibold text-primary" data-testid="logo-current" data-has-logo={!!src}>
          {src ? <img src={src} alt={tt("logo.current", "Current logo")} className="size-full object-cover" /> : <span aria-hidden="true">{mark}</span>}
        </span>
        <div className="grid min-w-0 flex-1 gap-2">
          <ul id={`${ids}-needs`} className="list-disc ps-4 text-xs text-muted-foreground">
            <li>{tt("logo.needShape", "Square, best at 256 × 256 pixels (at least 64 × 64)")}</li>
            <li>{tt("logo.needType", "PNG, JPEG, WebP or GIF; PNG or WebP for a see-through background")}</li>
            <li>{tt("logo.needSize", "Up to 256 KB. Larger or wide pictures are made to fit for you.")}</li>
          </ul>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={file}
              id={`${ids}-file`}
              type="file"
              accept={LOGO_TYPES.join()}
              className="peer sr-only"
              aria-label={src ? tt("logo.uploadOther", "Upload another picture") : tt("logo.upload", "Upload a picture")}
              aria-describedby={`${ids}-needs`}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                void upload(f);
              }}
              data-testid="brand-logo-file"
            />
            <label
              htmlFor={`${ids}-file`}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border bg-background px-2.5 text-sm font-medium peer-focus-visible:ring-2 peer-focus-visible:ring-ring hover:bg-muted pointer-coarse:h-11 [&_svg]:size-4"
            >
              {busy === "upload" ? <Loader2Icon className="animate-spin" aria-hidden="true" /> : <ImageUpIcon aria-hidden="true" />}
              {src ? tt("logo.uploadOther", "Upload another picture") : tt("logo.upload", "Upload a picture")}
            </label>
            {src && (
              <Button type="button" variant="ghost" className="pointer-coarse:h-11" onClick={() => void remove()} data-testid="logo-remove">
                <Trash2Icon aria-hidden="true" />
                {tt("brand.removeLogo", "Remove logo")}
              </Button>
            )}
            <span className="text-xs text-muted-foreground max-sm:hidden pointer-coarse:hidden">{tt("logo.orDrop", "or drop it here")}</span>
          </div>
          <div role="status" className="text-xs" data-testid="logo-outcome">
            {outcome && (
              <p className={cn("flex items-start gap-1.5 [&_svg]:mt-px [&_svg]:size-3.5 [&_svg]:shrink-0", !outcome.ok && "text-destructive")}>
                {outcome.ok && !small ? <CircleCheckIcon className="text-emerald-700 dark:text-emerald-300" aria-hidden="true" /> : <CircleAlertIcon aria-hidden="true" />}
                <span className="min-w-0 wrap-anywhere">
                  {outcome.ok
                    ? [
                        tt("logo.details", "{{name}}: {{width}} × {{height}} pixels, {{size}}.", { name: outcome.name, width: outcome.picture.width, height: outcome.picture.height, size: size(outcome.picture.bytes) }),
                        outcome.fitted && tt("logo.fitted", "Made to fit: 256 × 256 pixels, {{size}}.", { size: size(outcome.logo.size) }),
                        small && tt("logo.small", "It is small and may look blurred; 256 × 256 looks best."),
                      ]
                        .filter(Boolean)
                        .join(" ")
                    : outcome.text}
                </span>
              </p>
            )}
          </div>
        </div>
      </div>

      <div className="grid gap-2">
        <p id={`${ids}-t`} className="text-sm">
          {tt("logo.templates", "Or choose a template")}
          <span className="block text-xs text-muted-foreground">{own ? tt("logo.ownColour", "Drawn in this workspace’s colour.") : tt("logo.ownColourHint", "Set a brand or accent colour above to get them in your own colour.")}</span>
        </p>
        <ul className="grid grid-cols-5 gap-1.5" aria-labelledby={`${ids}-t`} data-testid="logo-templates">
          {templates(tt).map(({ id, Icon, colour, name }) => {
            const c = own ?? colour;
            const on = picked === id && !!src;
            return (
              <li key={id}>
                <button
                  type="button"
                  aria-pressed={on}
                  aria-disabled={!!busy}
                  onClick={(e) => void template(id, c, e.currentTarget.querySelector<SVGSVGElement>("svg")!)}
                  className={cn("grid w-full justify-items-center gap-1 rounded-lg border border-transparent px-0.5 py-1.5 text-[11px] sm:text-xs outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring", on && "border-primary bg-primary/5")}
                  data-testid={`logo-template-${id}`}
                >
                  <span className="relative grid size-11 place-items-center rounded-lg" style={{ background: c, color: onColor(c) }}>
                    <Icon className="size-7" aria-hidden="true" />
                    {busy === id && (
                      <span className="absolute inset-0 grid place-items-center rounded-lg bg-black/50 text-white">
                        <Loader2Icon className="size-5 animate-spin" aria-hidden="true" />
                      </span>
                    )}
                    {on && (
                      <span className="absolute -end-1.5 -top-1.5 grid size-5 place-items-center rounded-full border-2 border-popover bg-primary text-primary-foreground">
                        <CheckIcon className="size-3" aria-hidden="true" />
                      </span>
                    )}
                  </span>
                  {name}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
