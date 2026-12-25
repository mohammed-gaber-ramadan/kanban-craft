/** Copies text. Works over plain http on a home network too, where browsers hide the clipboard from pages. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Inside an open window, so that its focus trap doesn't take the selection away.
    const host = document.activeElement?.closest("[role=dialog]") ?? document.body;
    const back = document.activeElement as HTMLElement | null;
    const box = document.createElement("textarea");
    box.value = text;
    box.readOnly = true;
    box.style.cssText = "position:fixed;top:0;opacity:0";
    host.append(box);
    box.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      // Not allowed: the caller says so.
    }
    box.remove();
    back?.focus({ preventScroll: true });
    return ok;
  }
}
