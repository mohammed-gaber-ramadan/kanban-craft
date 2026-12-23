import { lazy, Suspense, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "@/lib/router";
import { MenuIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Logo, LogoMark } from "@/components/Logo";
import type { User } from "@/lib/api";
import { AccountMenu } from "./AccountButton";
import { NotificationBell } from "./NotificationBell";
import { WorkspaceNav } from "./WorkspaceNav";

// The phone navigation sheet (Base UI Dialog) loads when first opened.
const MobileNav = lazy(() => import("./MobileNav"));

/**
 * Responsive shell: a slim workspace rail on the start edge from `lg` up; on
 * smaller screens the same navigation opens in a sheet from the start edge.
 */
export function AppShell({ user, children }: { user: User; children: ReactNode }) {
  const { t } = useTranslation();
  const [navOpen, setNavOpen] = useState(false);
  const [navLoaded, setNavLoaded] = useState(false);

  return (
    <div className="flex min-h-dvh">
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
      <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col gap-6 overflow-y-auto border-e bg-rail px-3 py-4 lg:flex">
        <Link to="/" className="px-2">
          <Logo />
        </Link>
        <WorkspaceNav />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b bg-background/90 px-3 backdrop-blur supports-[backdrop-filter]:bg-background/75 sm:px-4">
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
          <div className="min-w-0 flex-1" />
          <NotificationBell />
          <AccountMenu user={user} />
        </header>
        <main id="main" tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
          {children}
        </main>
      </div>
      {navLoaded && (
        <Suspense fallback={null}>
          <MobileNav open={navOpen} onOpenChange={setNavOpen} />
        </Suspense>
      )}
    </div>
  );
}
