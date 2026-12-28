// Small pieces shared by the on-demand views (table, calendar, panels).
import "@/lib/i18n-extra";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Native select styled like the design system (reliable on every device and reader). */
export const selectClass =
  "h-8 rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60";

export function Toggle({ pressed, onClick, children, testId }: { pressed: boolean; onClick: () => void; children: ReactNode; testId?: string }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      data-testid={testId}
      className={cn(
        "inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 py-1 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
        pressed ? "border-primary bg-primary/10 font-medium text-foreground" : "border-border text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

/** Text with search highlights (U+E000 … U+E001 markers), rendered safely. */
export function Marked({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\uE000[^\uE001]*\uE001)/).map((p, i) =>
        p.startsWith("\uE000") ? (
          <mark key={i} className="rounded-sm bg-amber/30 px-0.5 text-foreground">
            {p.slice(1, -1)}
          </mark>
        ) : (
          p
        ),
      )}
    </>
  );
}

/** The same for a part of a description, without its Markdown marks. */
export const Highlighted = ({ text }: { text: string }) => <Marked text={text.replace(/[*_`#>]+/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")} />;

export function Section({ title, children, id }: { title: string; children: ReactNode; id: string }) {
  return (
    <section className="grid gap-2" aria-labelledby={id}>
      <h3 id={id} className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        {title}
      </h3>
      {children}
    </section>
  );
}
