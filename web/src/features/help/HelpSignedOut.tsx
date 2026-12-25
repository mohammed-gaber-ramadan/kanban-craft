// The Help Center before signing in: how to create an account or what to do
// about a lost password has to be readable without one.
import { buttonVariants } from "@/components/ui/button";
import { Logo } from "@/components/Logo";
import { useText } from "@/features/v3/text";
import { Link } from "@/lib/router";
import HelpPage from "./HelpPage";

export default function HelpSignedOut() {
  const { t } = useText();
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b bg-background/95 px-4 backdrop-blur">
        <Link to="/" aria-label="Kanban Craft">
          <Logo />
        </Link>
        <Link to="/" className={buttonVariants({ variant: "outline" })} data-testid="help-sign-in">
          {t("auth.signIn")}
        </Link>
      </header>
      <main id="main" tabIndex={-1} className="flex-1 outline-none">
        <HelpPage />
      </main>
    </div>
  );
}
