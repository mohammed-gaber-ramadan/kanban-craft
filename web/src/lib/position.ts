// Fractional position keys — the same algorithm as tc-core (ADR-0008). The server
// stays authoritative; the browser uses this only to show optimistic order.

const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE = 62;

function value(c: string | undefined): number {
  return c === undefined ? 0 : DIGITS.indexOf(c);
}

function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    let n = 0;
    while (n < b.length && (a[n] ?? "0") === b[n]) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const da = a.length > 0 ? value(a[0]) : 0;
  const db = b !== null ? value(b[0]) : BASE;
  if (db - da > 1) return DIGITS[Math.floor((da + db) / 2)]!;
  if (b !== null && b.length > 1) return b[0]!;
  return DIGITS[da]! + midpoint(a.slice(1), null);
}

/** A key strictly between `before` and `after` (null = start / end of list). */
export function keyBetween(before: string | null, after: string | null): string {
  if (before !== null && after !== null && before >= after) {
    throw new Error("keys not ascending");
  }
  return midpoint(before ?? "", after);
}
