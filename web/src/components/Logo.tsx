import { cn } from "@/lib/utils";

/** Kanban Craft mark: four stacked tiles of decreasing weight (original artwork). */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" className={cn("size-8 shrink-0", className)}>
      <rect width="32" height="32" rx="8" className="fill-primary" />
      <rect x="7" y="7" width="8" height="11" rx="2" className="fill-primary-foreground" />
      <rect x="17" y="7" width="8" height="7" rx="2" className="fill-primary-foreground" opacity="0.7" />
      <rect x="7" y="20" width="8" height="5" rx="2" className="fill-primary-foreground" opacity="0.55" />
      <rect x="17" y="16" width="8" height="9" rx="2" className="fill-primary-foreground" opacity="0.85" />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2 font-semibold tracking-tight", className)}>
      <LogoMark />
      <span>Kanban Craft</span>
    </span>
  );
}
