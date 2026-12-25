// One custom field value in a table cell: shown as text, edited in place by
// people who may edit (dropdown, tick box, or a small input saved on blur).
import "@/lib/i18n-extra";
import { useState } from "react";
import { SelectField } from "@/components/ui/select";
import { DateField } from "@/components/DateField";
import type { CustomField, FieldValue } from "@/lib/api";
import { selectClass } from "@/features/views/shared";
import { fieldText, optionColors, optionOf } from "./fieldFormat";

interface Props {
  field: CustomField;
  value: FieldValue | undefined;
  editable: boolean;
  /** A change to this card is being saved: the cell keeps its focus but takes no other change. */
  saving?: boolean;
  cardTitle: string;
  onSave: (v: FieldValue | null) => unknown;
}

export function FieldCell({ field, value, editable, saving, cardTitle, onSave }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const label = `${field.name}: ${cardTitle}`;
  if (!editable) {
    const opt = optionOf(field, value);
    const text = fieldText(field, value);
    return text ? (
      <span className="inline-block max-w-48 truncate rounded px-1.5 py-0.5" style={opt ? optionColors(opt.color) : undefined}>
        {text}
      </span>
    ) : (
      <span className="text-muted-foreground">—</span>
    );
  }
  if (field.kind === "checkbox")
    return <input type="checkbox" aria-label={label} checked={value === true} disabled={saving} onChange={(e) => void onSave(e.target.checked)} data-testid="table-field" />;
  if (field.kind === "dropdown") {
    const opt = optionOf(field, value);
    return (
      <SelectField
        size="sm"
        className="w-36"
        readOnly={saving}
        aria-label={label}
        value={typeof value === "string" ? value : ""}
        style={opt ? optionColors(opt.color) : undefined}
        onValueChange={(v) => void onSave(v || null)}
        options={[{ value: "", label: "—" }, ...field.options.map((o) => ({ value: o.id, label: o.label }))]}
        data-testid="table-field"
      />
    );
  }
  if (field.kind === "date")
    return <DateField label={label} value={typeof value === "string" ? value : null} disabled={saving} placeholder="—" onSave={(v) => void onSave(v)} data-testid="table-field" />;
  const current = value === undefined || value === null ? "" : String(value);
  const shown = draft ?? current;
  return (
    <input
      aria-label={label}
      type={field.kind === "number" ? "number" : field.kind === "link" ? "url" : "text"}
      className={`${selectClass} w-36`}
      value={shown}
      readOnly={saving}
      dir="auto"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft !== null && draft !== current) void onSave(draft.trim() === "" ? null : field.kind === "number" ? Number(draft) : draft.trim());
        setDraft(null);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") setDraft(null);
      }}
      data-testid="table-field"
    />
  );
}