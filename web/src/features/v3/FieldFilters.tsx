// Filters on custom field values (v0.3.0), part of the filter panel: per field,
// "has a value", "is empty", "is …" (option, tick or text) and number or date
// ranges. They live in the address with the other filters.
import "@/lib/i18n-extra";
import type { BoardDetail } from "@/lib/api";
import type { FieldFilter, FieldOp } from "@/lib/view-state";
import { selectClass } from "@/features/views/shared";
import { cn } from "@/lib/utils";
import { useText } from "./text";

export function FieldFilters({ board, value, onChange }: { board: BoardDetail; value: FieldFilter[]; onChange: (v: FieldFilter[]) => void }) {
  const { tt } = useText();
  const fields = [...(board.fields ?? [])].sort((a, b) => (a.position < b.position ? -1 : 1));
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
            <select
              aria-label={tt("filters.fieldTest", "Filter on {{field}}", { field: f.name })}
              className={selectClass}
              value={current?.op ?? ""}
              onChange={(e) => {
                const op = e.target.value as FieldOp | "";
                set(op ? { id: f.id, op, value: op === "is" && f.kind === "checkbox" ? "true" : current?.value } : null);
              }}
              data-testid="filter-field-op"
            >
              {ops.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
            {current && ["is", "gt", "lt"].includes(current.op) ? (
              f.kind === "dropdown" ? (
                <select
                  aria-label={tt("filters.fieldValue", "Value of {{field}}", { field: f.name })}
                  className={selectClass}
                  value={current.value ?? ""}
                  onChange={(e) => set({ ...current, value: e.target.value })}
                  data-testid="filter-field-value"
                >
                  <option value="" />
                  {f.options.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </select>
              ) : f.kind === "checkbox" ? (
                <select aria-label={tt("filters.fieldValue", "Value of {{field}}", { field: f.name })} className={selectClass} value={current.value ?? "true"} onChange={(e) => set({ ...current, value: e.target.value })}>
                  <option value="true">✓</option>
                  <option value="false">—</option>
                </select>
              ) : (
                <input
                  aria-label={tt("filters.fieldValue", "Value of {{field}}", { field: f.name })}
                  className={cn(selectClass, "min-w-0")}
                  type={f.kind === "number" ? "number" : f.kind === "date" ? "date" : "text"}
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