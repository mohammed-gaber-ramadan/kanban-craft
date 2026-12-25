import { useSyncExternalStore } from "react";

const list = (query: string) => (typeof window === "undefined" ? undefined : window.matchMedia?.(query));

/** Whether a CSS media query applies now; follows resizing, rotation and zoom. */
export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (changed) => {
      const mq = list(query);
      mq?.addEventListener("change", changed);
      return () => mq?.removeEventListener("change", changed);
    },
    () => list(query)?.matches ?? false,
    () => false,
  );
}
