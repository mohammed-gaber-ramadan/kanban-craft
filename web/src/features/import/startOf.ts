/** A new step in a window: keyboard and screen reader go on there, and it is read from the top. */
export function startOf(step: HTMLElement | null) {
  step?.focus({ preventScroll: true });
  step?.closest('[role="dialog"]')?.scrollTo(0, 0);
}
