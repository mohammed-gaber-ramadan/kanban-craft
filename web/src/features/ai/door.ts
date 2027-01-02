// Home and My work ask for Crafty here; the window itself belongs to the page's
// shell, so that it stays when something in an answer is opened.
import type { Scope } from "@/lib/api-ai";
import type { What } from "./talk";

export interface Opening {
  scope: Scope;
  /** Asked at once by those who have seen what a question sends; otherwise it waits in the box. */
  ask?: { what: What; text: string };
  /** Choose what it is about first. */
  choose?: boolean;
}

let door: ((o: Opening) => void) | null = null;

export const openAcross = (o: Opening) => door?.(o);
export function setDoor(to: typeof door) {
  door = to;
  return () => {
    if (door === to) door = null;
  };
}
