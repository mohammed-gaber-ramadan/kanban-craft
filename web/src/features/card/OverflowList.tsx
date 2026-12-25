// A wrapping row (labels, members) that shows what fits and says how many more
// there are. Everything is measured, so the number is right at any width; the
// rest opens in place and folds away again.
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { fitCount } from "@/lib/overflow";
import { cn } from "@/lib/utils";
import { useText } from "@/features/v3/text";

interface Props<T> {
  items: T[];
  id: (item: T) => string;
  render: (item: T) => ReactNode;
  /** Changes whenever an item may have a new width (such as a new name). */
  sizeKey: string;
  rows: number;
  /** Space between items in pixels; negative when they overlap. */
  gap: number;
  /** Room for the "+N more" button. */
  moreWidth: number;
  /** The button that adds an item, kept after the last one. */
  end?: ReactNode;
  /** Shorter "+N" text, for narrow places. */
  brief?: boolean;
  /** What is listed, for screen readers ("Labels"). */
  label: string;
  className?: string;
  itemClassName?: string;
  itemProps?: (item: T) => Record<string, string | undefined>;
  testId: string;
}

export function OverflowList<T>({ items, id, render, sizeKey, rows, gap, moreWidth, end, brief, label, className, itemClassName, itemProps, testId }: Props<T>) {
  const { tt } = useText();
  const list = useRef<HTMLUListElement>(null);
  const widths = useRef<{ key: string; list: number[] }>({ key: "", list: [] });
  // A new object each time, so coming back into view measures again.
  const [room, setRoom] = useState({ width: 0 });
  const [fits, setFits] = useState<{ key: string; count: number }>({ key: "", count: items.length });
  const [open, setOpen] = useState(false);
  // While measuring, everything is laid out; this happens before the screen is painted.
  const measuring = fits.key !== sizeKey;
  const count = measuring ? items.length : Math.min(fits.count, items.length);
  const shown = open ? items : items.slice(0, count);
  const hidden = items.length - count;

  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    // Hidden (another tab is open): keep what was measured, so nothing jumps on return.
    const read = () => el.clientWidth > 0 && setRoom({ width: el.clientWidth });
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useLayoutEffect(() => {
    const el = list.current;
    if (!el || el.clientWidth === 0) return;
    if (widths.current.key !== sizeKey)
      widths.current = { key: sizeKey, list: [...el.querySelectorAll<HTMLElement>(":scope > [data-item]")].map((x) => x.offsetWidth) };
    const last = el.querySelector<HTMLElement>(":scope > [data-end]");
    const count = fitCount(widths.current.list, room.width || el.clientWidth, { rows, gap, more: moreWidth, end: last?.offsetWidth ?? 0 });
    setFits((old) => (old.key === sizeKey && old.count === count ? old : { key: sizeKey, count }));
  }, [sizeKey, room, rows, gap, moreWidth]);

  return (
    <ul ref={list} className={cn("flex w-full min-w-0 flex-wrap items-center", className)} aria-label={label} data-testid={testId}>
      {shown.map((item) => (
        <li key={id(item)} data-item="" className={cn("max-w-full min-w-0", itemClassName)} {...itemProps?.(item)}>
          {render(item)}
        </li>
      ))}
      {hidden > 0 && (
        <li key="more" className={itemClassName}>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 rounded-full px-2.5 text-xs text-foreground pointer-coarse:h-9"
            aria-expanded={open}
            aria-label={open ? tt("card.showLessOf", "{{what}}: show less", { what: label }) : tt("card.showMoreOf", "{{what}}: show {{n}} more", { what: label, n: hidden })}
            onClick={() => setOpen((v) => !v)}
            data-testid={`${testId}-more`}
          >
            {open ? tt("card.showLess", "Show less") : brief ? `+${hidden}` : tt("card.more", "+{{n}} more", { n: hidden })}
          </Button>
        </li>
      )}
      {end && (
        <li key="end" data-end="" className={itemClassName}>
          {end}
        </li>
      )}
    </ul>
  );
}
