// The window Crafty lives in, docked at the end of the page: its head, the part
// that scrolls, and the box below. It doesn't block the page behind it.
import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { Maximize2Icon, Minimize2Icon, Settings2Icon, SquarePenIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useText } from "@/features/v3/text";
import { cn } from "@/lib/utils";
import { Face, NAME } from "./Face";
import type { Turn } from "./Said";

interface Props {
  /** Under the name. */
  about: string;
  busy: boolean;
  talking: boolean;
  options: boolean;
  /** There are settings to show. */
  ready: boolean;
  wide: boolean;
  box: RefObject<HTMLTextAreaElement | null>;
  onNew: () => void;
  onOptions: () => void;
  onWide: () => void;
  onClose: () => void;
  footer: ReactNode;
  children: ReactNode;
}

export function Frame({ about, busy, talking, options, ready, wide, box, onNew, onOptions, onWide, onClose, footer, children }: Props) {
  const { tt } = useText();
  const panel = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  // It takes the focus when it appears. Escape closes it, unless something on
  // top of it or a part of the page is using the key.
  useEffect(() => {
    const timer = setTimeout(() => (box.current ?? panel.current)?.focus({ preventScroll: true }));
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const at = document.activeElement;
      if (at === document.body || panel.current?.contains(at)) close.current();
    };
    document.addEventListener("keydown", key);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("keydown", key);
    };
  }, [box]);

  const icon = "size-9 pointer-coarse:size-11";
  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label={NAME}
      className={cn(
        "fixed inset-0 z-40 flex animate-in flex-col overflow-clip bg-background text-foreground shadow-2xl shadow-violet-950/20 outline-none fade-in slide-in-from-bottom-4 motion-reduce:animate-none sm:inset-y-3 sm:start-auto sm:end-3 sm:rounded-2xl sm:border print:hidden",
        wide ? "sm:w-[min(46rem,calc(100vw-1.5rem))]" : "sm:w-[26.5rem]",
      )}
      data-testid="agent-panel"
    >
      <header className="flex items-center gap-2.5 border-b bg-linear-to-r from-[#4453c7]/12 via-[#7c3aed]/12 to-[#a21caf]/12 py-2 ps-3 pe-1.5">
        <Face busy={busy} />
        <div className="min-w-0 flex-1">
          <h2 className="leading-tight font-semibold">{NAME}</h2>
          <p className="truncate text-xs text-muted-foreground">{about}</p>
        </div>
        {talking && (
          <Button variant="ghost" size="icon" className={icon} onClick={onNew} aria-label={tt("agent.new", "New conversation")} title={tt("agent.new", "New conversation")} data-testid="agent-new">
            <SquarePenIcon aria-hidden="true" />
          </Button>
        )}
        <Button variant="ghost" size="icon" className={icon} aria-pressed={options} disabled={!ready} onClick={onOptions} aria-label={tt("agent.options", "Crafty’s settings")} title={tt("agent.options", "Crafty’s settings")} data-testid="agent-settings">
          <Settings2Icon aria-hidden="true" />
        </Button>
        <Button variant="ghost" size="icon" className={cn(icon, "max-sm:hidden")} aria-pressed={wide} onClick={onWide} aria-label={tt("agent.wide", "Wide window")} title={tt("agent.wide", "Wide window")} data-testid="agent-wide">
          {wide ? <Minimize2Icon aria-hidden="true" /> : <Maximize2Icon aria-hidden="true" />}
        </Button>
        <Button variant="ghost" size="icon" className={icon} onClick={onClose} aria-label={tt("agent.close", "Close Crafty")} data-testid="agent-close">
          <XIcon aria-hidden="true" />
        </Button>
      </header>
      <div className="@container grid min-h-0 flex-1 [container-type:size] content-start gap-4 overflow-y-auto p-4" data-testid="agent-body">
        {children}
      </div>
      {footer}
    </aside>
  );
}

export function Loading() {
  const { t } = useText();
  return (
    <div role="status" aria-label={t("app.loading")} className="grid gap-3">
      <Skeleton className="mx-auto size-16 rounded-2xl" />
      <Skeleton className="h-16" />
      <Skeleton className="h-28" />
    </div>
  );
}

/** What is going on, for those who don't see it. */
export function StatusLine({ state, reading }: { state: Turn["state"] | undefined; reading: string }) {
  const { tt } = useText();
  return (
    <p role="status" className="sr-only" data-testid="agent-status">
      {state === "waiting" && reading}
      {state === "answering" && tt("agent.answering", "The answer is coming in.")}
      {state === "done" && tt("agent.complete", "The answer is complete.")}
    </p>
  );
}
