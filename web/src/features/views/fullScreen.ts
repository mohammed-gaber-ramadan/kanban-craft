// Full screen for a view of a board (ADR-0045). The view covers the page, and
// the browser gives it the whole screen where it can. Cards, menus, questions
// and messages still open above it, so the page is made full screen, not only
// the view: the browser would hide everything outside of it.
import { useEffect, useRef, useState, type RefObject } from "react";

/** Escape is meant for what is open above the view. */
const somethingAbove = () => !!document.querySelector('[data-slot$="-content"][data-open]:not([data-slot="tooltip-content"])') || !!document.activeElement?.closest('[data-testid="agent-panel"]');

/** What the view covers can't be reached until it is small again. What opens later comes after it and can. */
function coverRest(view: HTMLElement) {
  const covered: Element[] = [];
  for (let el: Element | null = view; el && el !== document.body; el = el.parentElement)
    for (let s = el.previousElementSibling; s; s = s.previousElementSibling)
      if (!s.hasAttribute("inert")) {
        s.setAttribute("inert", "");
        covered.push(s);
      }
  return () => covered.forEach((s) => s.removeAttribute("inert"));
}

/** `busy` uses Escape itself, while something is dragged. `onStop` ends that when the browser took the key. */
export function useFullScreen(view: RefObject<HTMLElement | null>, busy: () => boolean, onStop: () => void) {
  const [full, setFull] = useState(false);
  const now = useRef({ busy, onStop });
  now.current = { busy, onStop };
  const wanted = useRef(false);

  useEffect(() => {
    if (!full || !view.current) return;
    wanted.current = true;
    // When Escape was last used for something else. The browser's word that it left can come after that.
    let used = -Infinity;
    const uncover = coverRest(view.current);
    const root = document.documentElement;
    const overflow = root.style.overflow;
    root.style.overflow = "hidden";
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (now.current.busy() || somethingAbove()) {
        used = e.timeStamp;
        return;
      }
      e.preventDefault();
      setFull(false);
    };
    // The browser leaves with Escape by itself, and the page never sees the key.
    const change = () => {
      if (document.fullscreenElement) return;
      if (now.current.busy()) now.current.onStop();
      else if (!somethingAbove() && performance.now() - used > 500) setFull(false);
    };
    // Before a window that closes with the same key is gone.
    window.addEventListener("keydown", key, true);
    document.addEventListener("fullscreenchange", change);
    return () => {
      wanted.current = false;
      window.removeEventListener("keydown", key, true);
      document.removeEventListener("fullscreenchange", change);
      uncover();
      root.style.overflow = overflow;
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    };
  }, [full, view]);

  const toggle = () => {
    // Phones and embedded pages may not allow it; the view covers the page all the same.
    if (!full)
      void document.documentElement
        .requestFullscreen?.()
        // Small again before the browser was ready.
        .then(() => (wanted.current ? undefined : document.exitFullscreen()))
        .catch(() => undefined);
    setFull(!full);
  };
  return { full, toggle };
}
