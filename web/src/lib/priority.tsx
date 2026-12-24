// Card priorities (0 none … 4 urgent). Each level has its own shape, colour and
// name, so it never relies on colour alone.
import { cn } from "./utils";

export type Priority = 0 | 1 | 2 | 3 | 4;

/** Highest first, as offered in menus. */
export const PRIORITY_LEVELS: Priority[] = [4, 3, 2, 1, 0];

export const PRIORITY_KEY = ["none", "low", "medium", "high", "urgent"] as const;

const TONE = ["text-muted-foreground", "text-sky-700 dark:text-sky-300", "text-amber-700 dark:text-amber-300", "text-orange-700 dark:text-orange-300", "text-destructive"];

export const priorityOf = (n: number | undefined | null): Priority => (n && n >= 1 && n <= 4 ? (n as Priority) : 0);

/** Original mark: one to three rising bars (low…high), or a filled badge with "!" (urgent). */
export function PriorityIcon({ priority, className }: { priority: number; className?: string }) {
  const p = priorityOf(priority);
  return (
    <svg viewBox="0 0 16 16" className={cn("size-3.5 shrink-0", TONE[p], className)} aria-hidden="true" data-priority={PRIORITY_KEY[p]}>
      {p === 4 ? (
        <>
          <rect x="1" y="1" width="14" height="14" rx="3.5" fill="currentColor" />
          <path d="M8 4v5" stroke="var(--color-background, #fff)" strokeWidth="2" strokeLinecap="round" />
          <circle cx="8" cy="12" r="1.1" fill="var(--color-background, #fff)" />
        </>
      ) : p === 0 ? (
        <path d="M3 8h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeDasharray="2 2.2" />
      ) : (
        [0, 1, 2].map((i) => (
          <rect key={i} x={2 + i * 4.5} y={10 - i * 3.5} width="3" height={4 + i * 3.5} rx="1" fill="currentColor" opacity={i < p ? 1 : 0.22} />
        ))
      )}
    </svg>
  );
}
