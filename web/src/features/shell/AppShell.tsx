import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, usePath } from "@/lib/router";
import { MenuIcon, SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Logo, LogoMark } from "@/components/Logo";
import { setDoor, type Opening } from "@/features/ai/door";
import type { User } from "@/lib/api";
import { brandStyle } from "@/lib/brand";
import { useWorkspaces } from "@/app/queries";
import { AccountMenu } from "./AccountButton";
import { NotificationBell } from "./NotificationBell";
import { WorkspaceNav } from "./WorkspaceNav";

// The phone navigation sheet (Base UI Dialog) loads when first opened.
const MobileNav = lazy(() => import("./MobileNav"));
// Search and commands (Ctrl+K / ⌘K) load when first opened.
const CommandPalette = lazy(() => import("./CommandPalette"));

// Crafty across boards: from Home and My work, when somebody first asks.
const AcrossPanel = lazy(() => import("@/features/ai/AcrossPanel"));

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * Responsive shell: a slim workspace rail on the start edge from `lg` up; on
 * smaller screens the same navigation opens in a sheet from the start edge.
 */
export function AppShell({ user, children }: { user: User; children: ReactNode }) {
  const { t } = useTranslation();
  const [navOpen, setNavOpen] = useState(false);
  const [navLoaded, setNavLoaded] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [crafty, setCrafty] = useState<Opening | null>(null);
  useEffect(() => setDoor(setCrafty), []);
  // The open workspace's branding applies to the navigation and header only.
  const path = usePath();
  const wsId = /^\/w\/([^/?]+)/.exec(path)?.[1];
  const theme = useWorkspaces().data?.find((w) => w.id === wsId)?.theme;
  const brand = brandStyle(theme);

  // Ctrl+K (⌘K on a Mac) opens search and commands from anywhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div
      className="flex min-h-dvh"
      style={brand.style}
      {...brand.attrs}
      data-ws-nav={brand.style ? theme?.nav : undefined}
      data-ws-header={brand.style ? theme?.header : undefined}
    >
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-primary px-3 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:start-3 focus:top-3"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("main")?.focus();
        }}
      >
        {t("app.skipToContent")}
      </a>
      <aside className="app-sidebar sticky top-0 hidden h-dvh w-64 shrink-0 flex-col gap-6 overflow-y-auto border-e bg-rail px-3 py-4 lg:flex">
        <Link to="/" className="px-2">
          <Logo />
        </Link>
        <WorkspaceNav />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="app-header sticky top-0 z-30 flex h-14 items-center gap-2 border-b bg-background/90 px-3 backdrop-blur supports-[backdrop-filter]:bg-background/75 sm:px-4">
          <Button
            variant="ghost"
            size="icon-lg"
            className="lg:hidden"
            aria-label={t("shell.openMenu")}
            aria-expanded={navOpen}
            onClick={() => {
              setNavLoaded(true);
              setNavOpen(true);
            }}
          >
            <MenuIcon aria-hidden="true" />
          </Button>
          <Link to="/" className="lg:hidden" aria-label="Kanban Craft">
            <LogoMark className="size-7" />
          </Link>
          <div className="min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="inline-flex h-9 w-full max-w-md items-center gap-2 rounded-lg border bg-muted/40 px-3 text-sm text-muted-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
              aria-keyshortcuts={isMac ? "Meta+K" : "Control+K"}
              data-testid="open-search"
            >
              <SearchIcon className="size-4 shrink-0" aria-hidden="true" />
              <span className="truncate">{t("shell.search")}</span>
              <kbd className="ms-auto hidden rounded border bg-background px-1.5 font-sans text-[11px] sm:inline">{isMac ? "⌘K" : "Ctrl K"}</kbd>
            </button>
          </div>
          <NotificationBell />
          <AccountMenu user={user} />
        </header>
        <main id="main" tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
          {children}
        </main>
      </div>
      {crafty && (
        // Another person gets another one: nothing of a conversation stays.
        <Suspense fallback={null}>
          <AcrossPanel key={user.id} opening={crafty} />
        </Suspense>
      )}
      {navLoaded && (
        <Suspense fallback={null}>
          <MobileNav open={navOpen} onOpenChange={setNavOpen} />
        </Suspense>
      )}
      {paletteOpen && (
        <Suspense fallback={null}>
          <CommandPalette onClose={() => setPaletteOpen(false)} />
        </Suspense>
      )}
    </div>
  );
}
