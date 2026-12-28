// The frame of "My account" and "Instance administration": sections beside the
// content on wide screens and above it on narrow ones.
import "@/lib/i18n-extra";
import { useEffect, useId, type ReactNode } from "react";
import { Loader2Icon } from "lucide-react";
import { errorMessage } from "@/app/errors";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useText } from "@/features/v3/text";
import { Link, setGuard, usePath } from "@/lib/router";
import { cn } from "@/lib/utils";

export interface Section {
  id: string;
  title: string;
  icon: ReactNode;
  page: () => ReactNode;
}

/** The section named in the address (`/account/sessions`), or the first. */
export function SettingsPages({ base, title, intro, sections }: { base: string; title: string; intro: string; sections: Section[] }) {
  const path = usePath().split("?")[0]!;
  const id = path.slice(base.length + 1);
  const current = sections.find((s) => s.id === id) ?? sections[0]!;
  useEffect(() => {
    document.title = `${current.title} · ${title} · Kanban Craft`;
  }, [current.title, title]);
  return (
    <div className="mx-auto grid w-full max-w-5xl grid-cols-1 gap-5 p-4 sm:p-6" data-testid="settings-pages">
      <header className="grid gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="max-w-prose text-sm text-muted-foreground">{intro}</p>
      </header>
      <div className="grid grid-cols-1 items-start gap-5 md:grid-cols-[13rem_minmax(0,1fr)]">
        <nav aria-label={title}>
          <ul className="flex flex-wrap gap-1 md:grid">
            {sections.map((s) => (
              <li key={s.id}>
                <Link
                  to={`${base}/${s.id}`}
                  aria-current={s === current ? "page" : undefined}
                  className={cn(
                    "flex min-h-9 items-center gap-2 rounded-lg px-3 text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11 [&_svg]:size-4 [&_svg]:shrink-0",
                    s === current ? "bg-muted font-medium" : "text-muted-foreground",
                  )}
                  data-testid={`section-${s.id}`}
                >
                  {s.icon}
                  {s.title}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div className="grid min-w-0 grid-cols-1 gap-4" key={current.id}>
          {current.page()}
        </div>
      </div>
    </div>
  );
}

export function Panel({ title, action, children, testId, danger }: { title: string; action?: ReactNode; children: ReactNode; testId?: string; danger?: boolean }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={cn("grid min-w-0 grid-cols-1 gap-3 rounded-xl border bg-card p-4 sm:p-5", danger && "border-destructive/50")} data-testid={testId}>
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
        <h2 id={id} className="font-semibold">
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Names and values, side by side where there is room. */
export function Facts({ items, testId }: { items: { name: string; value: ReactNode; testId?: string }[]; testId?: string }) {
  return (
    <dl className="grid gap-2 text-sm" data-testid={testId}>
      {items.map((x) => (
        <div key={x.name} className="grid gap-0.5 sm:grid-cols-[11rem_minmax(0,1fr)] sm:gap-3">
          <dt className="text-muted-foreground">{x.name}</dt>
          <dd className="min-w-0 wrap-anywhere" data-testid={x.testId}>
            {x.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function Loading() {
  const { t } = useText();
  return (
    <div className="grid gap-3" role="status" aria-label={t("app.loading")}>
      <Skeleton className="h-28" />
      <Skeleton className="h-40" />
    </div>
  );
}

export function Failed({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t, tt } = useText();
  return (
    <div role="alert" className="grid justify-items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm">
      <p>{errorMessage(t, error)}</p>
      <Button variant="outline" size="sm" className="pointer-coarse:h-11" onClick={onRetry}>
        {tt("account.retry", "Try again")}
      </Button>
    </div>
  );
}

export function Problem({ text }: { text: string | null | undefined }) {
  return text ? (
    <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
      {text}
    </p>
  ) : null;
}

export function Tick({ checked, onChange, children, testId, disabled }: { checked: boolean; onChange: (on: boolean) => void; children: ReactNode; testId?: string; disabled?: boolean }) {
  return (
    <label className="flex cursor-pointer items-start gap-2 text-sm pointer-coarse:min-h-11 pointer-coarse:py-2">
      <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-primary" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} data-testid={testId} />
      <span className="min-w-0">{children}</span>
    </label>
  );
}

export const Busy = ({ on }: { on: boolean }) => (on ? <Loader2Icon className="animate-spin" aria-hidden="true" /> : null);

/** Asks before leaving with changes that were not saved. */
export function useUnsaved(dirty: boolean) {
  const { tt } = useText();
  useEffect(() => {
    if (!dirty) return;
    const question = tt("account.unsaved", "Your changes are not saved. Leave without saving them?");
    const stay = (e: BeforeUnloadEvent) => e.preventDefault();
    setGuard(() => window.confirm(question));
    window.addEventListener("beforeunload", stay);
    return () => {
      setGuard(null);
      window.removeEventListener("beforeunload", stay);
    };
  }, [dirty, tt]);
}
