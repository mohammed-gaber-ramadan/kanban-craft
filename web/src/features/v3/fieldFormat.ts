// Shared formatting and comparison of custom field values (tiles, table,
// filters, sorting, dashboard). Small and dependency-free.
import type { CustomField, FieldValue } from "@/lib/api";
import { formatLocale } from "@/lib/dates";
import { labelColor } from "@/lib/labels";

/** A board's fields in the server's order: position key (bytewise), then id when two share a key. */
export function inFieldOrder<T extends Pick<CustomField, "id" | "position">>(fields: readonly T[] | undefined): T[] {
  return [...(fields ?? [])].sort((a, b) => {
    if (a.position !== b.position) return a.position < b.position ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export function optionOf(field: CustomField, value: FieldValue | undefined) {
  return field.kind === "dropdown" ? field.options.find((o) => o.id === value) : undefined;
}

/** A value as short text ("" when empty). */
export function fieldText(field: CustomField, value: FieldValue | undefined | null): string {
  if (value === undefined || value === null || value === "") return "";
  switch (field.kind) {
    case "dropdown":
      return optionOf(field, value)?.label ?? "";
    case "checkbox":
      return value === true ? "✓" : "";
    case "number":
      return typeof value === "number" ? value.toLocaleString(formatLocale()) : String(value);
    case "date": {
      const d = new Date(String(value).length === 10 ? `${value}T00:00:00` : String(value));
      return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleDateString(formatLocale(), { month: "short", day: "numeric", year: "numeric" });
    }
    case "link":
      try {
        return new URL(String(value)).hostname;
      } catch {
        return String(value);
      }
    default:
      return String(value);
  }
}

/** Background and text colour of a dropdown option chip. */
export function optionColors(color: string) {
  const c = labelColor(color);
  return { background: c.bg, color: c.fg };
}

/** Sort order of two values of a field (empty values last). */
export function compareValues(field: CustomField, a: FieldValue | undefined, b: FieldValue | undefined): number {
  const empty = (v: FieldValue | undefined) => v === undefined || v === null || v === "";
  if (empty(a) || empty(b)) return empty(a) === empty(b) ? 0 : empty(a) ? 1 : -1;
  switch (field.kind) {
    case "number":
      return Number(a) - Number(b);
    case "checkbox":
      return (b === true ? 1 : 0) - (a === true ? 1 : 0);
    case "dropdown":
      return field.options.findIndex((o) => o.id === a) - field.options.findIndex((o) => o.id === b);
    default:
      return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
  }
}
