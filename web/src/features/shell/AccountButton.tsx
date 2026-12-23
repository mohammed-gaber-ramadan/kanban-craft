// Account control in the top bar. The menu itself (Base UI Menu + floating-ui)
// is loaded the first time it is opened, keeping it out of the initial bundle.
import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { User } from "@/lib/api";

const AccountMenuContent = lazy(() => import("./AccountMenu"));

export function AccountTriggerContent({ user }: { user: User }) {
  const { t } = useTranslation();
  return (
    <>
      <span
        aria-hidden="true"
        className="grid size-8 place-items-center rounded-full bg-primary text-xs font-semibold text-primary-foreground"
      >
        {user.display_name.slice(0, 1).toUpperCase()}
      </span>
      {/* Accessible name "Account: <name>" contains the visible text (WCAG 2.5.3). */}
      <span className="sr-only">{t("shell.account")}: </span>
      <span className="sr-only max-w-40 truncate text-sm sm:not-sr-only" dir="auto">
        {user.display_name}
      </span>
    </>
  );
}

export function AccountMenu({ user }: { user: User }) {
  const [loaded, setLoaded] = useState(false);
  const placeholder = (
    <Button variant="ghost" className="h-10 gap-2 px-1.5" aria-haspopup="menu" aria-expanded={false} onClick={() => setLoaded(true)}>
      <AccountTriggerContent user={user} />
    </Button>
  );
  if (!loaded) return placeholder;
  return (
    <Suspense fallback={placeholder}>
      <AccountMenuContent user={user} defaultOpen />
    </Suspense>
  );
}
