/** "1.4 MB", in the person's language. */
export function fileSize(bytes: number, lang: string) {
  const units = ["byte", "kilobyte", "megabyte", "gigabyte"];
  let [n, i] = [bytes, 0];
  while (n >= 1024 && i < units.length - 1) [n, i] = [n / 1024, i + 1];
  return new Intl.NumberFormat(lang, { style: "unit", unit: units[i], unitDisplay: "short", maximumFractionDigits: 1 }).format(n);
}
