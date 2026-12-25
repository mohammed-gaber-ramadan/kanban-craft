// Filters on custom field values (v0.3.0), part of the filter panel: per field,
// "has a value", "is empty", "is …" (option, tick or text) and number or date
// ranges. They live in the address with the other filters.
import "@/lib/i18n-extra";
import { SelectField } from "@/components/ui/select";
import { DateField } from "@/components/DateField";
import type { BoardDetail } from "@/lib/api";
import type { FieldFilter, FieldOp } from "@/lib/view-state";
import { selectClass } from "@/features/views/shared";
import { cn } from "@/lib/utils";
import { inFieldOrder } from "./fieldFormat";
import { useText } from "./text";

export function FieldFilters({ board, value, onChange }: { board: BoardDetail; value: FieldFilter[]; onChange: (v: FieldFilter[]) => void }) {
  const { tt } = useText();
  const fields = inFieldOrder(board.fields);
  return (
    <div className="grid gap-2" data-testid="filter-fields">
      {fields.map((f) => {
        const current = value.find((x) => x.id === f.id);
        const set = (next: FieldFilter | null) => onChange([...value.filter((x) => x.id !== f.id), ...(next ? [next] : [])]);
        const ops: [FieldOp | "", string][] = [
          ["", tt("filters.any", "any")],
          ["has", tt("filters.has", "has a value")],
          ["none", tt("filters.empty", "is empty")],
          ["is", f.kind === "text" || f.kind === "long_text" || f.kind === "link" ? tt("filters.contains", "contains") : tt("filters.is", "is")],
          ...(f.kind === "number" || f.kind === "date"
            ? ([
                ["gt", tt("filters.gt", "is more than")],
                ["lt", tt("filters.lt", "is less than")],
              ] as [FieldOp, string][])
            : []),
        ];
        return (
          <div key={f.id} className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 text-sm" data-testid="filter-field" data-field-name={f.name}>
            <span className="truncate" dir="auto">
              {f.name}
            </span>
            <SelectField
              size="sm"
              className="w-32"
              aria-label={tt("filters.fieldTest", "Filter on {{field}}", { field: f.name })}
              value={current?.op ?? ""}
              onValueChange={(v) => {
                const op = v as FieldOp | "";
                set(op ? { id: f.id, op, value: op === "is" && f.kind === "checkbox" ? "true" : current?.value } : null);
              }}
              options={ops.map(([v, l]) => ({ value: v, label: l }))}
              data-testid="filter-field-op"
            />
            {current && ["is", "gt", "lt"].includes(current.op) ? (
              f.kind === "dropdown" ? (
                <SelectField
                  size="sm"
                  aria-label={tt("filters.fieldValue", "Value of {{field}}", { field: f.name })}
                  value={current.value ?? ""}
                  onValueChange={(v) => set({ ...current, value: v })}
                  options={[{ value: "", label: "—" }, ...f.options.map((o) => ({ value: o.id, label: o.label }))]}
                  data-testid="filter-field-value"
                />
              ) : f.kind === "checkbox" ? (
                <SelectField
                  size="sm"
                  aria-label={tt("filters.fieldValue", "Value of {{field}}", { field: f.name })}
                  value={current.value ?? "true"}
                  onValueChange={(v) => set({ ...current, value: v })}
                  options={[
                    { value: "true", label: "✓" },
                    { value: "false", label: "—" },
                  ]}
                />
              ) : f.kind === "date" ? (
                <DateField
                  label={tt("filters.fieldValue", "Value of {{field}}", { field: f.name })}
                  value={current.value || null}
                  onSave={(v) => set({ ...current, value: v ?? "" })}
                  data-testid="filter-field-value"
                />
              ) : (
                <input
                  aria-label={tt("filters.fieldValue", "Value of {{field}}", { field: f.name })}
                  className={cn(selectClass, "min-w-0")}
                  type={f.kind === "number" ? "number" : "text"}
                  value={current.value ?? ""}
                  onChange={(e) => set({ ...current, value: e.target.value })}
                  data-testid="filter-field-value"
                />
              )
            ) : (
              <span />
            )}
          </div>
        );
      })}
    </div>
  );
}