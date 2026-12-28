// Short messages at the bottom of the screen. The library that draws them loads
// just after the first screen (components/ui/sonner.tsx); what is said before
// that waits for it.
import type { ExternalToast, toast as Sonner } from "sonner";

type Say = (message: string, options?: ExternalToast) => void;
type Kind = "message" | "success" | "error" | "info";

let sonner: typeof Sonner | null = null;
const waiting: ((s: typeof Sonner) => void)[] = [];

/** Called once the place where messages appear is on screen. */
export function ready(s: typeof Sonner) {
  sonner = s;
  for (const say of waiting.splice(0)) say(s);
}

const say =
  (kind: Kind): Say =>
  (message, options) => {
    const show = (s: typeof Sonner) => void s[kind](message, options);
    if (sonner) show(sonner);
    else waiting.push(show);
  };

export const toast: Say & Record<Exclude<Kind, "message">, Say> = Object.assign(say("message"), {
  success: say("success"),
  error: say("error"),
  info: say("info"),
});
