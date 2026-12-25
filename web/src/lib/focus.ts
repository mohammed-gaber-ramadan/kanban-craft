// Where the keyboard goes when a floating panel closes.
import type { Popover } from "@base-ui/react/popover";

type FinalFocus = Popover.Popup.Props["finalFocus"];

const PANEL = '[data-slot="popover-content"], [data-slot="dropdown-menu-content"], [data-slot="sheet-content"][data-side="bottom"]';
const CONTROL = 'a[href], button, input, select, textarea, [contenteditable="true"], [tabindex="0"]';

/**
 * A panel closes a moment after its work is saved. If the person has started on
 * another control by then (a comment, say), the keyboard stays there; otherwise
 * it goes where the panel wants it. Anything but a function already works that way.
 */
export function unlessMoved(finalFocus: FinalFocus): FinalFocus {
  if (typeof finalFocus !== "function") return finalFocus;
  return (closeType) => {
    const el = document.activeElement;
    return el?.matches(CONTROL) && !el.closest(PANEL) ? false : finalFocus(closeType);
  };
}
