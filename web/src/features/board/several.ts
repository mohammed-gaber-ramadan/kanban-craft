export const MAX_CARDS = 50;
export const MAX_TITLE = 512;

/** Card titles in a pasted text: one per line, without the bullet, number or box in front. */
export const titles = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) =>
      l
        .trim()
        .replace(/^(?:[-*•–]|\d{1,3}[.)])\s+/, "")
        .replace(/^\[[ xX]?\]\s+/, "")
        .trim(),
    )
    .filter(Boolean);
