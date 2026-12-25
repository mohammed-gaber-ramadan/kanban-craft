import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { NavLink } from "@/lib/router";
import { PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspaces } from "@/app/queries";
import { cn } from "@/lib/utils";
import { brandStyle } from "@/lib/brand";

// The create-workspace dialog loads when first opened.
const CreateWorkspaceDialog = lazy(() => import("@/features/workspaces/CreateWorkspaceDialog"));

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
}

/** Workspace list for the start-side rail (desktop) and the navigation sheet (phone). */
export function WorkspaceNav({ onNavigate }: { onNavigate?: () => void }) {
  const { t } = useTranslation();
  const { data, isPending } = useWorkspaces();
  const [open, setOpen] = useState(false);

  return (
    <nav aria-label={t("shell.mainNav")} className="flex flex-col gap-1">
      <ul className="mb-3 flex flex-col gap-0.5">
        {[
          { to: "/", label: t("shell.home") },
          { to: "/my-work", label: t("shell.myWork") },
          { to: "/help", label: t("shell.help") },
        ].map(({ to, label }) => (
          <li key={to}>
            <NavLink
              to={to}
              onClick={onNavigate}
              className={({ isActive }) =>
                cn(
                  "app-nav-item flex min-h-10 items-center gap-2.5 rounded-md px-2 text-sm text-foreground/80 transition-colors hover:bg-muted hover:text-foreground",
                  isActive && "bg-card font-medium text-foreground shadow-tile",
                )
              }
            >
              {label}
            </NavLink>
          </li>
        ))}
      </ul>
      <h2 className="px-2 pb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{t("shell.workspaces")}</h2>
      {isPending && (
        <div className="grid gap-2 px-2">
          <Skeleton className="h-8" />
          <Skeleton className="h-8" />
        </div>
      )}
      {[false, true].map((archived) => {
        const items = data?.filter((ws) => ws.archived === archived) ?? [];
        if (archived && items.length === 0) return null;
        return (
          <div key={String(archived)} className="grid gap-0.5">
            {archived && (
              <h3 className="mt-3 px-2 pb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                {t("workspace.archivedGroup")}
              </h3>
            )}
            <ul className="flex flex-col gap-0.5" data-testid={archived ? "archived-workspaces" : "active-workspaces"}>
              {items.map((ws) => (
                <li key={ws.id}>
                  <NavLink
                    to={`/w/${ws.id}`}
                    onClick={onNavigate}
                    className={({ isActive }) =>
                      cn(
                        "app-nav-item flex min-h-10 items-center gap-2.5 rounded-md px-2 text-sm text-foreground/80 transition-colors hover:bg-muted hover:text-foreground",
                        isActive && "bg-card font-medium text-foreground shadow-tile",
                        archived && "text-muted-foreground",
                      )
                    }
                  >
                    <span
                      aria-hidden="true"
                      style={brandStyle(ws.theme).style}
                      {...brandStyle(ws.theme).attrs}
                      className={cn(
                        "app-ws-mark grid size-7 shrink-0 place-items-center overflow-hidden rounded-md text-xs font-semibold",
                        archived ? "bg-muted text-muted-foreground" : "bg-primary/12 text-primary",
                      )}
                    >
                      {ws.logo_version ? (
                        <img src={`/api/workspaces/${ws.id}/logo?v=${ws.logo_version}`} alt="" className="size-full object-cover" />
                      ) : (
                        ws.theme?.icon || initials(ws.name)
                      )}
                    </span>
                    <span className="truncate" dir="auto">
                      {ws.name}
                    </span>
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      <Button variant="ghost" className="mt-1 h-10 justify-start gap-2.5 px-2 text-muted-foreground" onClick={() => setOpen(true)}>
        <PlusIcon aria-hidden="true" />
        {t("shell.newWorkspace")}
      </Button>
      {open && (
        <Suspense fallback={null}>
          <CreateWorkspaceDialog
            onClose={() => setOpen(false)}
            onDone={() => {
              setOpen(false);
              onNavigate?.();
            }}
          />
        </Suspense>
      )}
    </nav>
  );
}
